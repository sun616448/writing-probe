// Thinking Probe — Cloudflare Worker proxy
// Keeps the Anthropic API key server-side so it never ships inside the extension.
//
// The shared secret ships inside the extension, so anyone who unpacks it can read it.
// It is a speed bump, not a lock. The real protection is what this Worker enforces:
//   - only the models the extension uses, with a capped max_tokens
//   - only the request fields the extension sends (no tools, no huge prompts)
//   - optional Origin lock to your extension's ID
//   - per-install and per-IP rate limits (Cloudflare Rate Limiting bindings)
//
// Secrets (Cloudflare dashboard → Worker → Settings → Variables and Secrets, type "Secret"):
//   ANTHROPIC_API_KEY  — your sk-ant-... key
//   PROBE_SECRET       — random string; must match PROBE_SECRET in chrome-extension/config.js
// Optional plain variables:
//   ALLOWED_ORIGIN     — e.g. chrome-extension://abcdefghijklmnopabcdefghijklmnop
//                        (comma-separate several IDs, e.g. your unpacked dev ID and the store ID)

const ALLOWED_MODELS = new Set([
  'claude-haiku-4-5-20251001',
  'claude-sonnet-4-6',
]);
const MAX_TOKENS_CAP = 1024;
const MAX_BODY_BYTES = 32 * 1024; // ~6 paragraphs + prompt fits easily

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, x-probe-secret, x-install-id',
};

function jsonError(status, message) {
  return new Response(JSON.stringify({ error: { message } }), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS_HEADERS },
  });
}

// Constant-time string compare so the secret can't be guessed byte by byte from timing.
function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function overLimit(limiter, key) {
  if (!limiter) return false; // binding not configured — skip
  const { success } = await limiter.limit({ key });
  return !success;
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }
    if (request.method !== 'POST') {
      return jsonError(405, 'Method not allowed');
    }

    if (!safeEqual(request.headers.get('x-probe-secret') || '', env.PROBE_SECRET || '')) {
      return jsonError(401, 'Unauthorized');
    }

    if (env.ALLOWED_ORIGIN) {
      const allowed = env.ALLOWED_ORIGIN.split(',').map(s => s.trim()).filter(Boolean);
      if (!allowed.includes(request.headers.get('Origin') || '')) {
        return jsonError(403, 'Forbidden origin');
      }
    }

    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    const installId = (request.headers.get('x-install-id') || '').slice(0, 64) || `ip:${ip}`;
    if (await overLimit(env.INSTALL_LIMITER, installId) || await overLimit(env.IP_LIMITER, ip)) {
      return jsonError(429, 'Too many requests — slow down and try again in a minute.');
    }

    const raw = await request.text();
    if (raw.length > MAX_BODY_BYTES) return jsonError(413, 'Request too large');

    let incoming;
    try {
      incoming = JSON.parse(raw);
    } catch {
      return jsonError(400, 'Invalid JSON');
    }

    if (!ALLOWED_MODELS.has(incoming.model)) return jsonError(400, 'Model not allowed');
    if (!Array.isArray(incoming.messages) || incoming.messages.length === 0 || incoming.messages.length > 4) {
      return jsonError(400, 'Invalid messages');
    }

    // Rebuild the body from known fields only — drops tools, stream, metadata, etc.
    const body = {
      model: incoming.model,
      max_tokens: Math.min(Number(incoming.max_tokens) || MAX_TOKENS_CAP, MAX_TOKENS_CAP),
      messages: incoming.messages,
    };
    if (typeof incoming.system === 'string') body.system = incoming.system;

    const upstream = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': env.ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify(body),
    });

    const data = await upstream.text();
    return new Response(data, {
      status: upstream.status,
      headers: { 'Content-Type': 'application/json', ...CORS_HEADERS },
    });
  },
};
