# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

**Thinking Probe** is a Chrome extension (Manifest V3) that acts as a Socratic co-writer for Google Docs. It monitors writing in real-time, surfaces targeted questions that probe the quality of the user's thinking, and suggests concrete edits based on the user's responses.

The full specification lives in `PRD.MD`.

## File Structure

```
chrome-extension/
├── manifest.json          # MV3 manifest
├── background.js          # Service worker — handles all Claude API calls
├── content.js             # Injected into Google Docs — DOM observer, sidebar injection
├── sidebar/
│   ├── sidebar.css         # sidebar DOM is built in content.js (Trusted Types)
│   └── sidebar.js         # Sidebar logic and message passing
├── config.example.js      # copy to config.js (gitignored)
├── onboarding/            # screen-reader-support setup page
├── icons/
│   └── icon-*.png
└── utils/
    └── debounce.js
worker/                    # Cloudflare Worker proxy (wrangler.toml has rate limits)
```

## Architecture

### Message Passing Flow
All Claude API calls go through `background.js` (service worker) — never directly from content scripts.

1. `content.js` detects text changes → `{ type: "TEXT_CHANGED", text }` → `background.js`
2. `background.js` calls Claude → `{ type: "PROBE_READY", passage, question }` → `content.js` / `sidebar.js`
3. User submits response → `sidebar.js` sends `{ type: "RESPONSE_SUBMITTED", ... }` → `background.js` → Claude → `{ type: "EDIT_READY", suggestion }`

### Two Claude API Calls (different models)
- **Probe generation** (`claude-haiku-*`): fast, cheap — identifies the weakest passage and returns `{ passage, question }` as JSON
- **Edit suggestion** (`claude-sonnet-*`): higher quality — returns only the revised passage text, no preamble

### Google Docs Text Extraction
Google Docs uses a canvas/DOM hybrid — not a standard `<textarea>`. Extract text via:
```js
document.querySelectorAll('.kix-paragraphrenderer')
```
Watch `.kix-appview-editor` with `MutationObserver`. These class names are brittle and may change — this is the highest-risk part of the implementation.

### Triggering Logic
- Debounce: **2500ms** after last keystroke (plus a 600ms new-paragraph check and one scan 3s after load)
- Minimum change: **≥ 25 words** (added or removed) since last scan
- Minimum document size: **≥ 50 words** total
- Sends up to **6 not-yet-probed paragraphs** (≥ 10 words each) per scan, in one Haiku call
- Per-tab state lives in `chrome.storage.session` (the MV3 worker is killed when idle), one scan per tab at a time

### API Key / Worker proxy
- Calls go through a Cloudflare Worker (`worker/`) that holds `ANTHROPIC_API_KEY`; the extension never sees the key
- `chrome-extension/config.js` (gitignored; copy `config.example.js`) holds `WORKER_URL`, `PROBE_SECRET`, `MONTHLY_CALL_LIMIT`
- `PROBE_SECRET` ships inside the extension, so treat it as public. The Worker enforces the real limits: model allowlist, `max_tokens` cap, field allowlist, optional `ALLOWED_ORIGIN`, per-install/per-IP rate limits
- Never commit `config.js` or a built zip (both gitignored)

## Key Constraints

- **Highlight style:** subtle light amber underline, not alarming red
- **Sidebar:** 320px fixed right panel; must not interfere with Google Docs toolbar or native sidebar
- **MV3:** API calls must route through the background service worker due to MV3 CSP restrictions

## Manifest Permissions

```json
{
  "permissions": ["storage", "scripting"],
  "host_permissions": [
    "https://docs.google.com/*",
    "https://*.workers.dev/*"
  ]
}
```

## Loading the Extension for Development

1. Go to `chrome://extensions`
2. Enable **Developer mode**
3. Click **Load unpacked** → select the `chrome-extension/` directory
4. Open a Google Doc to test

After any code change, click the refresh icon on the extension card in `chrome://extensions`, then reload the Google Doc tab.
