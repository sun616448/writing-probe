// Reads text and on-screen positions from Google Docs' SVG renderer.
// Docs draws each visible line (or styled run within a line) as
//   <rect aria-label="line text" data-font-css="400 16px Arial" transform="…">
// grouped per paragraph in <g role="paragraph">, one <svg> per rendered page.
// Docs only renders pages near the viewport, so this sees what the writer is looking at.
// These are Google internals — brittle; everything here fails soft (returns empty).

window.tpDocs = (() => {
  const END = /[.!?…:]["'”’)\]]*$/;
  const wc = (s) => s.split(/\s+/).filter(Boolean).length;
  const lineKey = (r) => `${r.getAttribute('transform')}|${r.getAttribute('y')}`;
  const ctx = document.createElement('canvas').getContext('2d');

  // → [{ text, page, segs: [{ rect, start, end }] }]; start/end are offsets into text
  function paragraphs() {
    const out = [];
    let lastLong = -1;
    document.querySelectorAll('.kix-appview-editor svg').forEach((svg, page) => {
      svg.querySelectorAll('g[role="paragraph"]').forEach((g) => {
        const para = { text: '', segs: [], page };
        let prevLine = null;
        for (const r of g.querySelectorAll('rect[aria-label]')) {
          const label = r.getAttribute('aria-label') || '';
          const line = lineKey(r);
          // Runs on the same line join directly; a wrapped line needs a space
          if (prevLine !== null && line !== prevLine && para.text && !/\s$/.test(para.text)) para.text += ' ';
          para.segs.push({ rect: r, start: para.text.length, end: para.text.length + label.length });
          para.text += label;
          prevLine = line;
        }
        if (!para.text.trim()) return;

        // Re-join a paragraph split by a page break (skipping short header/footer lines between)
        const prev = out[lastLong];
        if (wc(para.text) >= 4 && prev && page > prev.page && !END.test(prev.text.trim()) &&
            out.slice(lastLong + 1).every((x) => wc(x.text) < 4)) {
          if (!/\s$/.test(prev.text)) prev.text += ' ';
          const offset = prev.text.length;
          prev.text += para.text;
          prev.segs.push(...para.segs.map((s) => ({ ...s, start: s.start + offset, end: s.end + offset })));
          prev.page = page;
          return;
        }
        out.push(para);
        if (wc(para.text) >= 4) lastLong = out.length - 1;
      });
    });
    return out;
  }

  function text() {
    return paragraphs().map((p) => p.text.replace(/\s+/g, ' ').trim()).join('\n');
  }

  // Regex that tolerates whitespace and quote-style differences between the model's quote and the doc
  function passageRegex(passage) {
    const src = passage.trim()
      .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      .replace(/\s+/g, '\\s+')
      .replace(/["“”]/g, '["“”]')
      .replace(/['‘’]/g, "['‘’]")
      .replace(/[—–-]/g, '[—–-]');
    return new RegExp(src);
  }

  function locate(passage) {
    if (!passage || !passage.trim()) return null;
    const re = passageRegex(passage);
    for (const para of paragraphs()) {
      const m = re.exec(para.text);
      if (m) return { para, start: m.index, end: m.index + m[0].length, exact: m[0] };
    }
    return null;
  }

  // The passage exactly as it appears in the doc (fixes quote/whitespace drift), or null
  function resolve(passage) {
    return locate(passage)?.exact ?? null;
  }

  function measure(font, s) {
    ctx.font = font;
    return ctx.measureText(s).width;
  }

  // Screen-space boxes (viewport coords) covering the passage's words, one per line segment
  function boxes(passage) {
    const hit = locate(passage);
    if (!hit) return { boxes: [], anchor: null };
    const out = [];
    let anchor = null;
    for (const seg of hit.para.segs) {
      const s = Math.max(hit.start, seg.start), e = Math.min(hit.end, seg.end);
      if (s >= e) continue;
      const label = seg.rect.getAttribute('aria-label') || '';
      const font = seg.rect.getAttribute('data-font-css') || '16px Arial';
      const bb = seg.rect.getBoundingClientRect();
      if (bb.width === 0) continue;
      const full = measure(font, label) || 1;
      const scale = bb.width / full; // accounts for zoom
      const s0 = s - seg.start;
      const e0 = e - seg.start;
      const x0 = measure(font, label.slice(0, s0));
      const x1 = measure(font, label.slice(0, e0).replace(/\s+$/, ''));
      if (x1 <= x0) continue;
      out.push({ left: bb.left + x0 * scale, top: bb.top, width: (x1 - x0) * scale, height: bb.height });
      anchor = anchor || seg.rect;
    }
    return { boxes: out, anchor };
  }

  return { paragraphs, text, resolve, boxes };
})();
