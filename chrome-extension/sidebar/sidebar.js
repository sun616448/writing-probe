// Sidebar content script — manages sidebar UI interactions.
// Runs in the same page context as content.js.
// Communicates with content.js via CustomEvents on document.
// Communicates with background.js via chrome.runtime.sendMessage.

(function initSidebar() {
  const MAX_WAIT_MS = 10000;
  const POLL_INTERVAL = 100;
  let elapsed = 0;

  const poll = setInterval(() => {
    elapsed += POLL_INTERVAL;
    if (document.getElementById('tp-sidebar')) {
      clearInterval(poll);
      setupSidebar();
    } else if (elapsed >= MAX_WAIT_MS) {
      clearInterval(poll);
    }
  }, POLL_INTERVAL);
})();

function setupSidebar() {
  const sidebar = document.getElementById('tp-sidebar');
  const toggleBtn = document.getElementById('tp-toggle-btn');
  const refreshBtn = document.getElementById('tp-refresh-btn');
  const statusEl = document.getElementById('tp-status');
  const spinner = document.getElementById('tp-spinner');
  const probesList = document.getElementById('tp-probes-list');
  const toastEl = document.getElementById('tp-toast');

  let isCollapsed = false;

  // --- Refresh: clear probed state and trigger a fresh scan ---
  refreshBtn.addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'PROBE_REFRESH' }, () => void chrome.runtime.lastError);
  });

  // --- Toggle panel ---
  toggleBtn.addEventListener('click', () => {
    isCollapsed = !isCollapsed;
    sidebar.classList.toggle('collapsed', isCollapsed);
    toggleBtn.textContent = isCollapsed ? 'show' : 'hide';
  });

  // --- Probes ready: render card list ---
  document.addEventListener('tp:probes-ready', (e) => {
    const { probes, replace } = e.detail;
    hideSpinner();
    setStatus('');
    renderProbeCards(probes, replace);
    if (isCollapsed) {
      isCollapsed = false;
      sidebar.classList.remove('collapsed');
      toggleBtn.textContent = 'hide';
    }
  });

  // --- Probe loading state ---
  document.addEventListener('tp:probe-loading', () => {
    showSpinner();
    setStatus('Analysing…');
  });

  // --- Errors ---
  document.addEventListener('tp:error', (e) => {
    hideSpinner();
    const { code } = e.detail;
    if (code === 'limit_reached') {
      setStatus('Monthly call limit reached. Resets next month.');
    } else if (code === 'not_configured') {
      setStatus('Thinking Probe isn\'t configured: config.js is missing from the extension folder (copy config.example.js).');
    } else if (code === 'need_screen_reader') {
      setStatus('One-time setup needed: in Google Docs open Tools → Accessibility settings → turn on "Screen reader support", then reload this page.');
    } else {
      setStatus(`Error: ${e.detail.message}`);
    }
  });

  // --- Toast notifications ---
  document.addEventListener('tp:toast', (e) => {
    showToast(e.detail.message);
  });

  // --- Probe card rendering ---

  function renderProbeCards(probes, replace) {
    if (replace) {
      // Only clear cards the user hasn't touched — keep any with a typed answer,
      // a pending/returned suggestion, or a copied edit.
      const unactioned = probesList.querySelectorAll('.tp-probe-card:not(.tp-card-kept):not(.tp-card-engaged)');
      unactioned.forEach(el => el.remove());
    }
    probes.forEach(probe => {
      // A newer question about the same paragraph replaces the old card, unless you're answering it
      if (probe.paraKey) {
        probesList.querySelectorAll('.tp-probe-card:not(.tp-card-kept):not(.tp-card-engaged)').forEach(el => {
          if (el.dataset.paraKey === probe.paraKey) el.remove();
        });
      }
      probesList.appendChild(createProbeCard(probe));
    });
  }

  function createProbeCard({ passage, question, paraKey }) {
    const card = document.createElement('div');
    card.className = 'tp-probe-card';
    if (paraKey) card.dataset.paraKey = paraKey;
    card.dataset.passage = passage; // content.js reads this to draw the in-doc highlight

    // Hover → emphasise this card's highlight; click the quote → jump to it in the doc
    card.addEventListener('mouseenter', () => card.classList.add('tp-card-active'));
    card.addEventListener('mouseleave', () => card.classList.remove('tp-card-active'));

    // Dismiss card button
    const dismissCardBtn = document.createElement('button');
    dismissCardBtn.className = 'tp-card-close';
    dismissCardBtn.textContent = '×';
    dismissCardBtn.addEventListener('click', () => card.remove());

    // Passage quote
    const passageEl = document.createElement('blockquote');
    passageEl.className = 'tp-card-passage';
    passageEl.textContent = passage;
    passageEl.title = 'Show in document';
    passageEl.addEventListener('click', () => {
      document.dispatchEvent(new CustomEvent('tp:focus-probe', { detail: { passage, card } }));
    });

    // Probe question
    const questionEl = document.createElement('div');
    questionEl.className = 'tp-card-question';
    questionEl.textContent = question;

    // Response textarea
    const responseInput = document.createElement('textarea');
    responseInput.className = 'tp-card-response';
    responseInput.placeholder = 'Your thoughts…';
    responseInput.rows = 3;

    // Submit button
    const submitBtn = document.createElement('button');
    submitBtn.className = 'tp-card-submit';
    submitBtn.textContent = 'Submit';

    // Suggestion area (shown after submit)
    const suggestionArea = document.createElement('div');
    suggestionArea.className = 'tp-card-suggestion-area';
    suggestionArea.hidden = true;

    const suggestionEl = document.createElement('div');
    suggestionEl.className = 'tp-card-suggestion';

    const editActions = document.createElement('div');
    editActions.className = 'tp-card-edit-actions';

    const applyBtn = document.createElement('button');
    applyBtn.className = 'tp-card-accept';
    applyBtn.textContent = 'Apply to doc';

    const acceptBtn = document.createElement('button');
    acceptBtn.className = 'tp-card-dismiss-edit';
    acceptBtn.textContent = 'Copy';

    const dismissEditBtn = document.createElement('button');
    dismissEditBtn.className = 'tp-card-dismiss-edit';
    dismissEditBtn.textContent = 'Dismiss';

    editActions.appendChild(applyBtn);
    editActions.appendChild(acceptBtn);
    editActions.appendChild(dismissEditBtn);
    suggestionArea.appendChild(suggestionEl);
    suggestionArea.appendChild(editActions);

    card.appendChild(dismissCardBtn);
    card.appendChild(passageEl);
    card.appendChild(questionEl);
    card.appendChild(responseInput);
    card.appendChild(submitBtn);
    card.appendChild(suggestionArea);

    // Current suggestion for accept/dismiss handlers
    let currentSuggestion = null;

    // Once the user starts answering, the card survives background re-scans
    responseInput.addEventListener('input', () => {
      card.classList.toggle('tp-card-engaged', responseInput.value.trim().length > 0 || currentSuggestion !== null);
    });

    acceptBtn.addEventListener('click', () => {
      if (!currentSuggestion) return;
      document.dispatchEvent(new CustomEvent('tp:accept-edit', {
        detail: { original: passage, suggestion: currentSuggestion },
      }));
      // Mark card so it survives the next full-scan replacement
      card.classList.add('tp-card-kept');
      // Flash confirmation — card stays so user can see what to paste
      acceptBtn.textContent = 'Copied!';
      acceptBtn.disabled = true;
      setTimeout(() => {
        acceptBtn.textContent = 'Copy';
        acceptBtn.disabled = false;
      }, 2000);
    });

    dismissEditBtn.addEventListener('click', () => {
      card.remove();
    });

    // --- One-click apply / undo (Google Docs API via background) ---
    let applied = null; // { from, to } once applied, for undo

    function sendApply(original, replacement, done) {
      chrome.runtime.sendMessage({ type: 'APPLY_EDIT', original, replacement }, (res) => {
        if (chrome.runtime.lastError) res = { ok: false, error: chrome.runtime.lastError.message };
        done(res || { ok: false, error: 'No response' });
      });
    }

    function applyErrorText(err) {
      if (err === 'apply_not_configured') return 'One-click apply isn\'t set up yet — use Copy for now.';
      return err || 'Couldn\'t apply the edit.';
    }

    applyBtn.addEventListener('click', () => {
      if (!currentSuggestion) return;

      if (applied) { // Undo
        applyBtn.disabled = true;
        applyBtn.textContent = 'Undoing…';
        sendApply(applied.to, applied.from, (res) => {
          applyBtn.disabled = false;
          if (!res.ok) {
            applyBtn.textContent = 'Undo';
            showToast(applyErrorText(res.error));
            return;
          }
          applied = null;
          card.classList.remove('tp-card-applied');
          delete card.dataset.appliedText;
          delete card.dataset.appliedAt;
          applyBtn.textContent = 'Apply to doc';
          showToast('Reverted to your original wording.');
        });
        return;
      }

      // Use the passage exactly as it appears in the doc (fixes quote/spacing drift in the model's quote)
      const original = (window.tpDocs && window.tpDocs.resolve(passage)) || passage;
      applyBtn.disabled = true;
      applyBtn.textContent = 'Applying…';
      sendApply(original, currentSuggestion, (res) => {
        applyBtn.disabled = false;
        if (!res.ok) {
          applyBtn.textContent = 'Apply to doc';
          showToast(applyErrorText(res.error));
          return;
        }
        applied = { from: original, to: currentSuggestion };
        card.dataset.appliedText = currentSuggestion.trim();
        card.dataset.appliedAt = String(Date.now());
        card.classList.add('tp-card-applied', 'tp-card-kept');
        document.dispatchEvent(new CustomEvent('tp:edit-applied'));
        applyBtn.textContent = 'Undo';
        showToast('Applied — the new wording is highlighted in green.');
      });
    });

    submitBtn.addEventListener('click', () => {
      const userResponse = responseInput.value.trim();
      if (!userResponse) return;

      card.classList.add('tp-card-engaged');
      submitBtn.disabled = true;
      submitBtn.textContent = 'Thinking…';
      suggestionArea.hidden = true;

      chrome.runtime.sendMessage(
        { type: 'RESPONSE_SUBMITTED', passage, question, userResponse },
        (response) => {
          submitBtn.disabled = false;
          submitBtn.textContent = 'Submit';

          if (!response || response.type === 'EDIT_ERROR') {
            const errMsg = response?.error === 'limit_reached'
              ? 'Monthly call limit reached.'
              : response?.error === 'not_configured'
                ? 'Extension is missing config.js.'
                : (response?.error || chrome.runtime.lastError?.message || 'Unknown error');
            showToast(`Couldn't generate suggestion: ${errMsg}`);
            return;
          }

          currentSuggestion = response.suggestion;
          suggestionEl.textContent = currentSuggestion;
          suggestionArea.hidden = false;
        }
      );
    });

    return card;
  }

  // --- Helpers ---

  function setStatus(text) {
    statusEl.textContent = text;
  }

  function showSpinner() {
    spinner.hidden = false;
  }

  function hideSpinner() {
    spinner.hidden = true;
  }

  function showToast(text) {
    toastEl.textContent = text;
    toastEl.hidden = false;
    setTimeout(() => { toastEl.hidden = true; }, 5000);
  }
}
