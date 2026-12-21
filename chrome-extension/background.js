// Background service worker — handles text extraction and all Claude API calls.
// Text extraction runs in the page's main world via chrome.scripting.executeScript
// because Google Docs renders text on canvas; document.execCommand('selectAll') only
// works correctly when called from the main world (not the content script isolated world).

// config.js is gitignored (copy config.example.js). If it's missing, importScripts throws and
// the whole service worker would fail to register — catch it and report a clear error instead.
let CONFIG_OK = true;
try {
  importScripts('config.js'); // defines WORKER_URL, PROBE_SECRET, MONTHLY_CALL_LIMIT
} catch (err) {
  CONFIG_OK = false;
  console.error('[TP bg] config.js missing — copy config.example.js to config.js and fill it in.', err);
}

const PROBE_MODEL = 'claude-haiku-4-5-20251001';
const EDIT_MODEL = 'claude-sonnet-4-6';
const MIN_TOTAL_WORDS = 50;
const MIN_DELTA_WORDS = 25;
const MAX_PARA_PROBES = 6;
const MAX_PROBED_KEYS = 200;
// A paragraph that was already probed becomes eligible again once it grows by this many words
// (e.g. you were mid-sentence when it was first scanned and have since finished the thought).
const REPROBE_GROWTH_WORDS = 15;

// --- Per-document state ---
// Kept in chrome.storage.local, keyed by Google Doc ID, so it survives page reloads, new tabs
// and the MV3 service worker being killed when idle. Includes the last questions shown, so a
// reload re-displays them for free instead of paying for a fresh scan.

const MAX_CACHED_PROBES = 12;
const stateKey = (docId) => `doc:${docId}`;

function docIdFromUrl(url) {
  const m = /\/document\/(?:u\/\d+\/)?d\/([^/?#]+)/.exec(url || '');
  return m ? m[1] : null;
}

async function getDocState(docId) {
  const key = stateKey(docId);
  const { [key]: s } = await chrome.storage.local.get(key);
  return {
    lastProbes: s?.lastProbes || [],
    lastWordCount: s?.lastWordCount || 0,
    // paraKey → word count of the paragraph when it was last probed.
    // (Older saved state was a plain array of keys; treat those as 0 words.)
    probedParas: new Map((s?.probedParas || []).map(e => Array.isArray(e) ? e : [e, 0])),
  };
}

async function saveDocState(docId, state) {
  const probedParas = [...state.probedParas.entries()].slice(-MAX_PROBED_KEYS);
  await chrome.storage.local.set({
    [stateKey(docId)]: {
      lastWordCount: state.lastWordCount,
      probedParas,
      lastProbes: state.lastProbes.slice(-MAX_CACHED_PROBES),
    },
  });
}

chrome.tabs.onRemoved.addListener((tabId) => inFlight.delete(tabId));

// First 80 chars of a paragraph — stable enough to detect "same paragraph" across triggers
function paraKey(p) {
  return p.slice(0, 80);
}

// Stable random ID per install, used by the Worker for per-install rate limiting.
async function getInstallId() {
  const { installId } = await chrome.storage.local.get('installId');
  if (installId) return installId;
  const id = crypto.randomUUID();
  await chrome.storage.local.set({ installId: id });
  return id;
}

chrome.runtime.onInstalled.addListener(async (details) => {
  if (details.reason === 'install') await maybeOpenOnboarding();
});

// Open the onboarding tab at most once per browser session, and never after the user finished it.
// (Previously every typing pause opened another tab while screen reader support was off.)
async function maybeOpenOnboarding() {
  const { onboardingDone } = await chrome.storage.local.get('onboardingDone');
  if (onboardingDone) return;
  const { onboardingShown } = await chrome.storage.session.get('onboardingShown');
  if (onboardingShown) return;
  await chrome.storage.session.set({ onboardingShown: true });
  chrome.tabs.create({ url: chrome.runtime.getURL('onboarding/onboarding.html') });
}

// --- Usage limit helpers ---

async function getRemainingCalls() {
  const { usage } = await chrome.storage.local.get('usage');
  const month = new Date().toISOString().slice(0, 7);
  if (!usage || usage.month !== month) return MONTHLY_CALL_LIMIT;
  return Math.max(0, MONTHLY_CALL_LIMIT - usage.count);
}

async function recordCall() {
  const { usage } = await chrome.storage.local.get('usage');
  const month = new Date().toISOString().slice(0, 7);
  const prev = (usage?.month === month) ? usage : { month, count: 0 };
  await chrome.storage.local.set({ usage: { month, count: prev.count + 1 } });
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const tabId = sender.tab?.id;
  const docId = docIdFromUrl(sender.tab?.url);

  // Page load: show cached questions (free), then scan only if the doc changed enough since.
  if (message.type === 'PROBE_LOAD') {
    if (tabId && docId) handleLoad(tabId, docId);
    return false;
  }

  // Typing pause: needs 25+ words of change since the last scan.
  if (message.type === 'PROBE_TRIGGER') {
    if (tabId && docId) triggerMultiProbe(tabId, docId, { skipDelta: false, replace: true });
    return false;
  }

  // New paragraph appeared: scan new/grown paragraphs only.
  if (message.type === 'PROBE_TRIGGER_PARA') {
    if (tabId && docId) setTimeout(() => triggerMultiProbe(tabId, docId, { skipDelta: true, replace: false }), 300);
    return false;
  }

  // Refresh button — the only trigger allowed to re-ask about paragraphs already probed.
  if (message.type === 'PROBE_REFRESH') {
    if (tabId && docId) triggerMultiProbe(tabId, docId, { skipDelta: true, replace: true, allowReset: true });
    return false;
  }

  if (message.type === 'RESPONSE_SUBMITTED') {
    // Don't touch the word-count baseline here: resetting it to 0 used to force a
    // full (paid) re-scan on the next doc change even when nothing new was written.
    handleEditSuggestion(message.passage, message.question, message.userResponse, sendResponse);
    return true;
  }
});

// --- Multi-probe trigger ---

// One scan per tab at a time — overlapping triggers (load + debounce + paragraph) are dropped.
const inFlight = new Set();

async function handleLoad(tabId, docId) {
  const state = await getDocState(docId);
  if (state.lastProbes.length > 0) {
    push(tabId, { type: 'PROBES_READY', probes: state.lastProbes, replace: true, cached: true });
    // Already seen this doc: only pay for a scan if it changed by 25+ words
    return triggerMultiProbe(tabId, docId, { skipDelta: false, replace: false });
  }
  // First time opening this doc
  return triggerMultiProbe(tabId, docId, { skipDelta: true, replace: true });
}

async function triggerMultiProbe(tabId, docId, { skipDelta, replace, allowReset = false }) {
  if (inFlight.has(tabId)) return;
  inFlight.add(tabId);
  try {
    if (!CONFIG_OK) {
      push(tabId, { type: 'PROBE_ERROR', error: 'not_configured' });
      return;
    }

    const raw = await extractDocText(tabId);

    // Google Docs body is canvas-rendered; text is only DOM-accessible with screen reader support on.
    if (raw.includes('Turn on screen reader support')) {
      push(tabId, { type: 'PROBE_ERROR', error: 'need_screen_reader' });
      await maybeOpenOnboarding();
      return;
    }

    const text = cleanDocText(raw);
    const totalWords = countWords(text);

    const state = await getDocState(docId);
    if (totalWords < MIN_TOTAL_WORDS) return;
    // Absolute change, so heavy deleting/rewriting also counts as "new" material
    if (!skipDelta && Math.abs(totalWords - state.lastWordCount) < MIN_DELTA_WORDS) return;

    const remaining = await getRemainingCalls();
    if (remaining <= 0) {
      push(tabId, { type: 'PROBE_ERROR', error: 'limit_reached' });
      return;
    }

    // Fetch a larger pool so we have unprobed candidates after filtering
    const allParas = extractLastParagraphs(text, MAX_PARA_PROBES * 3);
    const isEligible = (p) => {
      const seenAt = state.probedParas.get(paraKey(p));
      return seenAt === undefined || countWords(p) - seenAt >= REPROBE_GROWTH_WORDS;
    };
    let newParas = allParas.filter(isEligible);

    // All paragraphs exhausted — reset cycle so refresh keeps rotating through new questions
    if (newParas.length === 0 && allParas.length > 0 && allowReset) {
      state.probedParas.clear();
      newParas = allParas;
    }

    const paragraphs = newParas.slice(-MAX_PARA_PROBES);
    console.log('[TP bg] sending paragraphs:', paragraphs.map(p => p.slice(0, 40) + ' … ' + p.slice(-40)));
    state.lastWordCount = totalWords;

    if (paragraphs.length === 0) {
      await saveDocState(docId, state);
      return;
    }

    for (const p of paragraphs) {
      state.probedParas.delete(paraKey(p)); // re-insert so it moves to the "newest" end
      state.probedParas.set(paraKey(p), countWords(p));
    }
    await saveDocState(docId, state);

    push(tabId, { type: 'PROBE_STARTED' });
    const probes = await callClaudeForMultiProbe(paragraphs);

    const fresh = await getDocState(docId);
    const newKeys = new Set(probes.map(p => p.paraKey).filter(Boolean));
    fresh.lastProbes = replace
      ? probes
      : [...fresh.lastProbes.filter(p => !newKeys.has(p.paraKey)), ...probes];
    await saveDocState(docId, fresh);

    push(tabId, { type: 'PROBES_READY', probes, replace });
  } catch (err) {
    console.error('[TP bg] error:', err);
    push(tabId, { type: 'PROBE_ERROR', error: err.message });
  } finally {
    inFlight.delete(tabId);
  }
}

function extractLastParagraphs(text, maxN) {
  return text
    .split(/\n+/)
    .map(p => completeSentencesOnly(p.trim()))
    .filter(p => countWords(p) >= 10)
    .slice(-maxN);
}

// Drop a trailing half-written sentence ("…how different it was from my") so the model
// never probes a thought the writer hasn't finished typing yet.
const SENTENCE_END = /[.!?…]["'”’)\]]*$/;
function completeSentencesOnly(p) {
  if (!p || SENTENCE_END.test(p)) return p;
  let cut = -1;
  for (const m of p.matchAll(/[.!?…]["'”’)\]]*(?=\s)/g)) cut = m.index + m[0].length;
  return cut === -1 ? '' : p.slice(0, cut).trim();
}

// Runs in the page's main world. Google Docs body text is DOM-accessible only when
// screen reader support is enabled (Tools → Accessibility → Turn on screen reader support).
// Without it, selectAll captures only the document title from the title <div>.
async function extractDocText(tabId) {
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    world: 'MAIN',
    func: () => {
      if (!document.querySelector('.kix-appview-editor')) return '';

      // Preferred source: Docs' SVG renderer draws each visible line as a <rect aria-label="…">,
      // grouped per paragraph in <g role="paragraph">, one <svg> per page. Reading these gives
      // real paragraphs, doesn't touch the user's selection, and doesn't pick up our sidebar.
      // Docs only renders pages near the viewport, so this covers what the writer is looking at.
      const END = /[.!?…:]["'”’)\]]*$/;
      const wc = (s) => s.split(/\s+/).filter(Boolean).length;
      const items = [];
      document.querySelectorAll('.kix-appview-editor svg').forEach((svg, page) => {
        svg.querySelectorAll('g[role="paragraph"]').forEach((g) => {
          const t = [...g.querySelectorAll('rect[aria-label]')]
            .map((r) => r.getAttribute('aria-label'))
            .join(' ').replace(/\s+/g, ' ').trim();
          if (t) items.push({ t, page });
        });
      });
      if (items.length > 0) {
        // Re-join a paragraph split by a page break (skipping short header/footer lines between).
        const out = [];
        let lastLong = -1;
        for (const it of items) {
          const prev = out[lastLong];
          if (wc(it.t) >= 4 && prev && it.page > prev.page && !END.test(prev.t) &&
              out.slice(lastLong + 1).every((x) => wc(x.t) < 4)) {
            prev.t += ' ' + it.t;
            prev.page = it.page;
            continue;
          }
          out.push({ ...it });
          if (wc(it.t) >= 4) lastLong = out.length - 1;
        }
        return out.map((x) => x.t).join('\n');
      }

      // Fallback for older renderers: select-all (needs screen reader support on).
      // Hide our sidebar during the (synchronous, no-repaint) selection so its questions
      // never get read back in as document text.
      const sidebar = document.getElementById('tp-sidebar-container');
      const prevDisplay = sidebar ? sidebar.style.display : '';
      if (sidebar) sidebar.style.display = 'none';
      try {
        document.execCommand('selectAll');
        const text = window.getSelection().toString();
        window.getSelection().removeAllRanges();
        return text;
      } finally {
        if (sidebar) sidebar.style.display = prevDisplay;
      }
    },
  });
  return results?.[0]?.result || '';
}

function cleanDocText(raw) {
  return raw
    .replace(/Turn on screen reader support[\s\S]*?⌘slash\n?/g, '')
    .replace(/Banner hidden\s*/g, '')
    // Belt-and-braces in case the sidebar still gets captured (title is uppercased via CSS)
    .replace(/(THINKING|WRITING|Thinking|Writing) PROBE[\s\S]*$/i, '')
    .trim();
}

function countWords(text) {
  if (!text) return 0;
  return text.trim().split(/\s+/).filter(Boolean).length;
}

function push(tabId, message) {
  chrome.tabs.sendMessage(tabId, message).catch(() => {});
}

// --- Multi-probe generation (Claude Haiku) ---

const PROBE_SYSTEM =
  'You are a Socratic writing coach. Given paragraphs from a writer\'s draft, generate one focused probe question per paragraph — the question a sharp colleague would ask: "wait, have you actually thought about...?" Questions must be specific to the text (never generic), under 25 words each. The "passage" must be copied verbatim from the paragraph — never shortened or ended with an ellipsis.';

async function callClaudeForMultiProbe(paragraphs) {
  const paragraphsText = paragraphs
    .map((p, i) => `<paragraph index="${i + 1}">\n${p}\n</paragraph>`)
    .join('\n\n');

  const userPrompt =
    `Here are ${paragraphs.length} paragraph(s) from the writer's draft. Generate one probe question per paragraph.\n\n${paragraphsText}\n\nRespond ONLY as a JSON array:\n[\n  { "index": 1, "passage": "key phrase or sentence to highlight, copied exactly (max 2 sentences)", "question": "your probe question" },\n  ...\n]`;

  const result = await callClaude(PROBE_MODEL, PROBE_SYSTEM, userPrompt);

  const jsonMatch = result.match(/\[[\s\S]*\]/);
  let parsed;
  try {
    parsed = jsonMatch && JSON.parse(jsonMatch[0]);
  } catch {
    parsed = null;
  }
  if (!Array.isArray(parsed)) {
    console.error('[TP bg] unparseable probe response:', result);
    throw new Error('Got an unreadable answer from the model. Click refresh to try again.');
  }

  return parsed
    .filter(p => p && typeof p.passage === 'string' && typeof p.question === 'string')
    .map((p, i) => {
      // Tag each probe with its paragraph so the sidebar can swap out an outdated card
      const para = paragraphs[(Number(p.index) || i + 1) - 1];
      const passage = p.passage.replace(/\s*(\.\.\.|…)\s*$/, '').trim();
      return { passage, question: p.question, paraKey: para ? paraKey(para) : null };
    });
}

// --- Edit suggestion generation (Claude Sonnet) ---

async function handleEditSuggestion(passage, question, userResponse, sendResponse) {
  if (!CONFIG_OK) {
    sendResponse({ type: 'EDIT_ERROR', error: 'not_configured' });
    return;
  }
  const remaining = await getRemainingCalls();
  if (remaining <= 0) {
    sendResponse({ type: 'EDIT_ERROR', error: 'limit_reached' });
    return;
  }

  const userPrompt =
    `A writer was asked to examine the following passage from their work:\n\n<passage>\n${passage}\n</passage>\n\nThe probe question was:\n<question>\n${question}\n</question>\n\nThe writer's response was:\n<response>\n${userResponse}\n</response>\n\nBased on the writer's response, suggest a concrete revision to the passage that incorporates their refined thinking. Return ONLY the revised passage text — no preamble, no explanation. Match the writer's existing tone and style.`;

  try {
    const result = await callClaude(EDIT_MODEL, null, userPrompt);
    sendResponse({ type: 'EDIT_READY', suggestion: result.trim() });
  } catch (err) {
    sendResponse({ type: 'EDIT_ERROR', error: err.message });
  }
}

// --- Shared Claude API fetch (via the Cloudflare Worker) ---

async function callClaude(model, systemPrompt, userPrompt) {
  const body = {
    model,
    max_tokens: 1024,
    messages: [{ role: 'user', content: userPrompt }],
  };
  if (systemPrompt) body.system = systemPrompt;

  const res = await fetch(WORKER_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-probe-secret': PROBE_SECRET,
      'x-install-id': await getInstallId(),
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err?.error?.message || `API error ${res.status}`);
  }

  const data = await res.json();
  await recordCall();
  const text = data?.content?.find?.(b => b.type === 'text')?.text;
  if (!text) throw new Error('Empty response from the model');
  return text;
}
