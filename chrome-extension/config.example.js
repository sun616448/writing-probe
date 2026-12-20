// ── Thinking Probe personal config ──────────────────────────────────────────
// Copy this file to config.js (same folder) and fill in your values.
// config.js is gitignored — never commit it, and never commit a zip that contains it.
//
// Note: anything in this file ships inside the extension and can be read by anyone who
// installs it. The Worker's model allowlist, token cap and rate limits are what actually
// protect your Anthropic key — PROBE_SECRET only keeps out casual scanners.

// Your Cloudflare Worker URL — e.g. 'https://writing-probe.<your-subdomain>.workers.dev'
const WORKER_URL = 'https://REPLACE-ME.workers.dev';

// Must match the PROBE_SECRET secret set on the Worker in the Cloudflare dashboard.
// Generate one with:  openssl rand -hex 24
const PROBE_SECRET = 'REPLACE-ME';

// Max API calls per calendar month, counted in this browser only.
// Each probe scan = 1 call; each "Submit" for an edit suggestion = 1 call.
const MONTHLY_CALL_LIMIT = 200;
