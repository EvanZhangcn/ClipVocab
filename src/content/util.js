// ClipVocab — shared helpers for the isolated-world content scripts.
window.ClipVocab = window.ClipVocab || {};
(() => {
  const CV = window.ClipVocab;

  CV.DEFAULTS = {
    mode: 'hidden',        // hidden | blur | show
    peekZh: false,         // show the Chinese translation automatically while peeking
    pauseOnHover: true,    // blur mode: hovering the subtitle pauses the video
    captureAudio: true,    // record the original audio of the sentence when saving
    captureImage: true,    // grab a video frame when saving
    loopGap: 1,            // single-sentence loop: pause between rounds = sentence length × loopGap (time to repeat)
    ankiUrl: 'http://127.0.0.1:8765',
    ankiDeck: 'ClipVocab::YouTube',
    ankiModel: 'ClipVocab',
    autoSyncAnki: false,
    onboarded: false,
  };

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // Tiny DOM builder (no innerHTML: YouTube enforces Trusted Types).
  function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k === 'style') el.style.cssText = v;
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const c of children.flat(Infinity)) {
      if (c == null || c === false) continue;
      el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return el;
  }

  function svgIcon(d, size = 24, viewBox = '0 0 24 24') {
    const NS = 'http://www.w3.org/2000/svg';
    const s = document.createElementNS(NS, 'svg');
    s.setAttribute('viewBox', viewBox);
    s.setAttribute('width', size);
    s.setAttribute('height', size);
    for (const p of [].concat(d)) {
      const path = document.createElementNS(NS, 'path');
      path.setAttribute('d', p);
      path.setAttribute('fill', 'currentColor');
      s.append(path);
    }
    return s;
  }

  // Words: letters/digits with inner apostrophes or hyphens (don't, well-known, 1990s).
  const WORD_RE = /[A-Za-z0-9]+(?:['’][A-Za-z]+)*(?:-[A-Za-z0-9]+)*/g;
  function tokenize(text) {
    const out = [];
    let last = 0;
    for (const m of text.matchAll(WORD_RE)) {
      if (m.index > last) out.push({ t: text.slice(last, m.index), word: false });
      out.push({ t: m[0], word: true });
      last = m.index + m[0].length;
    }
    if (last < text.length) out.push({ t: text.slice(last), word: false });
    return out;
  }

  const normKey = (s) => String(s || '').toLowerCase().replace(/’/g, "'").replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '');
  const normPhrase = (s) => (String(s || '').toLowerCase().replace(/’/g, "'").match(WORD_RE) || []).join(' ');

  // Crude inflection variants so "papers" / "procrastinating" match a saved "paper" / "procrastinate".
  function variants(w) {
    const k = normKey(w);
    const out = new Set([k]);
    const add = (x) => x.length > 1 && out.add(x);
    if (k.endsWith("'s")) add(k.slice(0, -2));
    if (k.endsWith('ies')) add(k.slice(0, -3) + 'y');
    if (k.endsWith('es')) add(k.slice(0, -2));
    if (k.endsWith('s') && !k.endsWith('ss')) add(k.slice(0, -1));
    if (k.endsWith('ied')) add(k.slice(0, -3) + 'y');
    if (k.endsWith('ed')) { add(k.slice(0, -2)); add(k.slice(0, -1)); if (/(.)\1ed$/.test(k)) add(k.slice(0, -3)); }
    if (k.endsWith('ing')) { add(k.slice(0, -3)); add(k.slice(0, -3) + 'e'); if (/(.)\1ing$/.test(k)) add(k.slice(0, -4)); }
    if (k.endsWith('er')) { add(k.slice(0, -2)); add(k.slice(0, -1)); }
    if (k.endsWith('est')) { add(k.slice(0, -3)); add(k.slice(0, -2)); }
    if (k.endsWith('ly')) add(k.slice(0, -2));
    return out;
  }

  function fmtTime(sec) {
    const s = Math.max(0, Math.floor(sec));
    const hh = Math.floor(s / 3600), mm = Math.floor((s % 3600) / 60), ss = s % 60;
    return (hh ? hh + ':' + String(mm).padStart(2, '0') : mm) + ':' + String(ss).padStart(2, '0');
  }

  function blobToDataURL(blob) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(fr.result);
      fr.onerror = () => reject(fr.error);
      fr.readAsDataURL(blob);
    });
  }

  // Message the background service worker; throws on {ok:false}.
  async function bg(msg) {
    const r = await chrome.runtime.sendMessage(msg);
    if (!r || r.ok === false) throw new Error((r && r.error) || 'extension error');
    return r;
  }

  CV.util = { sleep, h, svgIcon, tokenize, normKey, normPhrase, variants, fmtTime, blobToDataURL, bg };
})();
