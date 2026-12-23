// Content script — injected into Google Docs.
// Responsibilities:
//   1. Inject the sidebar HTML into the page
//   2. Watch for text changes via MutationObserver
//   3. Detect paragraph completions and send PROBE_TRIGGER_PARA (immediate)
//   4. Send PROBE_TRIGGER on debounce for full multi-paragraph scan
//   5. Receive PROBES_STARTED / PROBES_READY / PROBE_ERROR push messages from background
//   6. Apply and clear inline highlights for each probe passage
//   7. Handle accept-edit by copying suggestion to clipboard

(function () {
  'use strict';

  const DEBOUNCE_MS = 2500;
  const PARA_DEBOUNCE_MS = 600;
  const EDITOR_SELECTOR = '.kix-appview-editor';
  const MAX_INIT_WAIT_MS = 15000;
  const POLL_INTERVAL_MS = 500;

  let observer = null;
  let lastParaCount = -1; // -1 = not yet initialized

  // --- Init: wait for Google Docs to finish loading ---
  console.log('[TP] content.js loaded');
  let elapsed = 0;
  const initPoll = setInterval(() => {
    elapsed += POLL_INTERVAL_MS;
    const editor = document.querySelector(EDITOR_SELECTOR);
    if (editor) {
      clearInterval(initPoll);
      console.log('[TP] editor found, initialising');
      init(editor);
    } else if (elapsed >= MAX_INIT_WAIT_MS) {
      clearInterval(initPoll);
      console.warn('[TP] editor not found after', MAX_INIT_WAIT_MS, 'ms');
    }
  }, POLL_INTERVAL_MS);

  function init(editor) {
    injectSidebar();
    startObserver(editor);
    document.addEventListener('tp:accept-edit', handleAcceptEdit);
    document.addEventListener('tp:focus-probe', handleFocusProbe);
    watchForRedraws(editor);
    console.log('[TP] init complete');
    // On load, give the doc 3s to render, then show cached questions / scan if the doc changed
    setTimeout(() => {
      chrome.runtime.sendMessage({ type: 'PROBE_LOAD' }, () => void chrome.runtime.lastError);
    }, 3000);
  }

  // --- Push messages from background ---

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    // Background asks for the doc text (read from Docs' SVG renderer; '' if unavailable)
    if (message.type === 'GET_DOC_TEXT') {
      let text = '';
      try { text = window.tpDocs ? window.tpDocs.text() : ''; } catch (err) { console.warn('[TP] text read failed', err); }
      sendResponse({ text });
      return false;
    }
    console.log('[TP] message from background:', message.type, message);
    if (message.type === 'PROBE_STARTED') {
      document.dispatchEvent(new CustomEvent('tp:probe-loading'));
    } else if (message.type === 'PROBES_READY') {
      document.dispatchEvent(new CustomEvent('tp:probes-ready', {
        detail: { probes: message.probes, replace: message.replace },
      }));
    } else if (message.type === 'PROBE_ERROR') {
      console.error('[TP] probe error:', message.error);
      document.dispatchEvent(new CustomEvent('tp:error', {
        detail: { message: message.error, code: message.error },
      }));
    }
  });

  // --- Sidebar injection ---

  // Google Docs enforces Trusted Types — DOMParser.parseFromString('…', 'text/html')
  // is a restricted sink and throws. Build the sidebar DOM programmatically instead.
  function injectSidebar() {
    try {
      const container = document.createElement('div');
      container.id = 'tp-sidebar-container';
      container.appendChild(buildSidebarDOM());
      (document.body || document.documentElement).appendChild(container);
    } catch (err) {
      console.error('[ThinkingProbe] Failed to inject sidebar:', err?.message || err, err);
    }
  }

  function buildSidebarDOM() {
    const SVG_NS = 'http://www.w3.org/2000/svg';

    function el(tag, attrs, ...children) {
      const node = document.createElement(tag);
      if (attrs) {
        for (const [k, v] of Object.entries(attrs)) {
          node.setAttribute(k, v);
        }
      }
      for (const child of children) {
        if (typeof child === 'string') node.appendChild(document.createTextNode(child));
        else if (child) node.appendChild(child);
      }
      return node;
    }

    function svg(tag, attrs, ...children) {
      const node = document.createElementNS(SVG_NS, tag);
      for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
      for (const child of children) node.appendChild(child);
      return node;
    }

    const spinnerSvg = svg('svg', { width: '12', height: '12', viewBox: '0 0 14 14', fill: 'none', class: 'tp-spin' },
      svg('circle', { cx: '7', cy: '7', r: '5.5', stroke: '#ccc', 'stroke-width': '1.5' }),
      svg('path', { d: 'M7 1.5A5.5 5.5 0 0 1 12.5 7', stroke: '#888', 'stroke-width': '1.5', 'stroke-linecap': 'round' })
    );

    const spinner = el('span', { id: 'tp-spinner', hidden: '' }, spinnerSvg);

    const refreshSvg = svg('svg', { width: '11', height: '11', viewBox: '0 0 14 14', fill: 'none', id: 'tp-refresh-icon' },
      svg('path', {
        d: 'M2.5 7A4.5 4.5 0 1 0 4.2 3.2M2.5 7V3.8M2.5 7H5.8',
        stroke: 'currentColor', 'stroke-width': '1.6', 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
      })
    );
    const refreshBtn = el('button', { id: 'tp-refresh-btn', title: 'Generate new insights' }, refreshSvg);

    return el('div', { id: 'tp-sidebar' },
      el('div', { id: 'tp-panel' },
        el('div', { id: 'tp-header' },
          el('span', { id: 'tp-title' }, 'Thinking Probe'),
          spinner,
          refreshBtn,
          el('span', { id: 'tp-header-sep' }, '·'),
          el('button', { id: 'tp-toggle-btn' }, 'hide')
        ),
        el('div', { id: 'tp-content' },
          el('div', { id: 'tp-status' }),
          el('div', { id: 'tp-probes-list' }),
          el('div', { id: 'tp-toast', hidden: '' })
        )
      )
    );
  }

  // --- MutationObserver ---

  function startObserver(editor) {
    const debouncedFullScan = window.debounce(checkForChanges, DEBOUNCE_MS);
    const debouncedParaCheck = window.debounce(checkForNewParagraph, PARA_DEBOUNCE_MS);

    observer = new MutationObserver(() => {
      debouncedFullScan();
      debouncedParaCheck();
    });
    // No `attributes: true` — cursor blinks and our own highlight styling fire attribute
    // mutations constantly, which kept resetting the debounce and re-reading the doc.
    observer.observe(editor, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  }

  function checkForChanges() {
    console.log('[TP] debounce fired → sending PROBE_TRIGGER');
    chrome.runtime.sendMessage({ type: 'PROBE_TRIGGER' }, () => void chrome.runtime.lastError);
  }

  function checkForNewParagraph() {
    const paras = document.querySelectorAll('.kix-paragraphrenderer');
    const count = paras.length;
    console.log('[TP] para check: count=', count, 'last=', lastParaCount);

    if (lastParaCount === -1) {
      lastParaCount = count;
      return;
    }

    if (count > lastParaCount) {
      lastParaCount = count;
      console.log('[TP] new paragraph detected → sending PROBE_TRIGGER_PARA');
      chrome.runtime.sendMessage({ type: 'PROBE_TRIGGER_PARA' }, () => void chrome.runtime.lastError);
    } else {
      lastParaCount = count;
    }
  }

  // --- Inline highlights ---
  // A fixed overlay, clipped to the editor, draws an amber underline under each open card's passage.
  // Positions come from Docs' SVG line rects (utils/docsLines.js). Nothing is written to the doc.
  // Which passages to draw is read straight from the sidebar's cards, so dismissing/applying a
  // card removes its highlight automatically.

  let overlay = null;
  let redrawQueued = false;
  const FRESH_MS = 4000;

  // An edit was just applied: Docs takes a moment to show it (the mutation observer redraws
  // when it does); redraw again once the bright "fresh" period ends so it settles to light green.
  document.addEventListener('tp:edit-applied', () => {
    scheduleRedraw();
    setTimeout(scheduleRedraw, FRESH_MS + 50);
  });

  function ensureOverlay() {
    if (overlay && overlay.isConnected) return overlay;
    overlay = document.createElement('div');
    overlay.id = 'tp-highlight-layer';
    document.body.appendChild(overlay);
    return overlay;
  }

  function scheduleRedraw() {
    if (redrawQueued) return;
    redrawQueued = true;
    requestAnimationFrame(() => {
      redrawQueued = false;
      redrawHighlights();
    });
  }

  function redrawHighlights() {
    const editor = document.querySelector(EDITOR_SELECTOR);
    const layer = ensureOverlay();
    layer.replaceChildren();
    if (!editor || !window.tpDocs) return;

    const clip = editor.getBoundingClientRect();
    layer.style.left = `${clip.left}px`;
    layer.style.top = `${clip.top}px`;
    layer.style.width = `${clip.width}px`;
    layer.style.height = `${clip.height}px`;

    const cards = document.querySelectorAll('#tp-probes-list .tp-probe-card');
    for (const card of cards) {
      // Applied cards highlight the NEW wording in green (bright for the first few seconds),
      // so it's obvious what changed. Others highlight the passage being questioned.
      const applied = card.classList.contains('tp-card-applied') && card.dataset.appliedText;
      const target = applied
        ? card.dataset.appliedText.split('\n').map(s => s.trim()).find(Boolean)
        : card.dataset.passage;
      if (!target) continue;
      const { boxes } = window.tpDocs.boxes(target);
      card.classList.toggle('tp-card-offscreen', boxes.length === 0);
      // Remember where in the doc this passage sits, so clicking the card later can jump
      // straight there even after Docs has unloaded that page
      if (boxes.length) card.dataset.docY = String(editor.scrollTop + boxes[0].top - clip.top);
      const fresh = applied && Date.now() - Number(card.dataset.appliedAt || 0) < FRESH_MS;
      for (const b of boxes) {
        const mark = document.createElement('div');
        mark.className = 'tp-mark'
          + (applied ? ' tp-mark-applied' : '')
          + (fresh ? ' tp-mark-fresh' : '')
          + (card.classList.contains('tp-card-active') ? ' tp-mark-active' : '');
        mark.style.left = `${b.left - clip.left}px`;
        mark.style.top = `${b.top - clip.top}px`;
        mark.style.width = `${b.width}px`;
        mark.style.height = `${b.height}px`;
        layer.appendChild(mark);
      }
    }
  }

  function watchForRedraws(editor) {
    editor.addEventListener('scroll', scheduleRedraw, { passive: true, capture: true });
    window.addEventListener('resize', scheduleRedraw, { passive: true });
    // Docs re-renders tiles on edit/zoom; the sidebar adds/removes cards
    new MutationObserver(scheduleRedraw).observe(editor, { childList: true, subtree: true, attributes: true, attributeFilter: ['transform', 'aria-label'] });
    const list = document.getElementById('tp-probes-list');
    if (list) new MutationObserver(scheduleRedraw).observe(list, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
  }

  // Card clicked → scroll the doc to its passage
  // Docs only renders pages near the viewport, so a passage on another page has no on-screen
  // element yet. Try, in order: (1) it's already rendered, (2) jump to where we last saw it
  // (card.dataset.docY, recorded by redrawHighlights), (3) sweep the doc two screens at a time
  // until Docs renders it. Each step waits briefly for Docs to draw the new pages.
  let focusRun = 0;

  function cardTarget(card, passage) {
    if (card?.classList.contains('tp-card-applied') && card.dataset.appliedText) {
      return card.dataset.appliedText.split('\n').map(s => s.trim()).find(Boolean);
    }
    return passage;
  }

  async function handleFocusProbe(e) {
    const { passage, card } = e.detail || {};
    const scroller = document.querySelector(EDITOR_SELECTOR);
    const target = cardTarget(card, passage);
    if (!scroller || !window.tpDocs || !target) return;
    const run = ++focusRun; // a newer click cancels an older search

    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    const tryFocus = () => {
      const { anchor } = window.tpDocs.boxes(target);
      if (!anchor) return false;
      anchor.scrollIntoView({ block: 'center', behavior: 'smooth' });
      scheduleRedraw();
      return true;
    };
    // Poll for up to ~400ms after a jump while Docs renders the pages there (measured: ~80ms)
    const waitForRender = async () => {
      for (let i = 0; i < 5; i++) {
        await sleep(80);
        if (run !== focusRun) return true; // cancelled — stop quietly
        if (tryFocus()) return true;
      }
      return false;
    };

    if (tryFocus()) return;

    const knownY = Number(card?.dataset.docY);
    if (Number.isFinite(knownY) && knownY > 0) {
      scroller.scrollTop = Math.max(0, knownY - scroller.clientHeight / 2);
      if (await waitForRender()) return;
    }

    const startTop = scroller.scrollTop;
    // Docs keeps ~2 pages (~2,100px at 100% zoom) rendered around the view, so jumping two
    // screens at a time can't skip over a passage and finds one at the end of a 4-page essay in ~1.3s
    const step = Math.max(200, scroller.clientHeight * 2);
    for (let y = 0; y < scroller.scrollHeight; y += step) {
      if (run !== focusRun) return;
      scroller.scrollTop = y;
      if (await waitForRender()) return;
    }

    if (run !== focusRun) return;
    scroller.scrollTop = startTop;
    document.dispatchEvent(new CustomEvent('tp:toast', {
      detail: { message: 'Couldn\'t find that passage — it may have been edited or deleted.' },
    }));
  }

  // --- Accept edit: copy suggestion to clipboard ---

  function handleAcceptEdit(e) {
    const { suggestion } = e.detail;

    // Use a hidden textarea + execCommand — works in content scripts where
    // navigator.clipboard is restricted without explicit user-gesture focus.
    const ta = document.createElement('textarea');
    ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;pointer-events:none';
    ta.value = suggestion;
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);

    document.dispatchEvent(new CustomEvent('tp:toast', {
      detail: {
        message: ok
          ? 'Copied! Select the passage in your doc and paste to replace it.'
          : 'Select the suggestion text above and copy it manually.',
      },
    }));
  }
})();
