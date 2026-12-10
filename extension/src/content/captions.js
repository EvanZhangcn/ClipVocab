// ClipVocab — caption parsing: YouTube json3 -> cues -> sentence units (+ Chinese alignment).
(() => {
  const CV = window.ClipVocab;

  const ENT = { '&amp;': '&', '&#39;': "'", '&quot;': '"', '&lt;': '<', '&gt;': '>', '&nbsp;': ' ' };
  const clean = (s) => String(s || '')
    .replace(/&(amp|#39|quot|lt|gt|nbsp);/g, (m) => ENT[m])
    .replace(/[\u200B\uFEFF]/g, '')
    .replace(/\s*\n\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Returns { cues:[{start,end,text}], words:[{t,w}] | null }
  function parseJson3(text) {
    let j;
    try { j = JSON.parse(text); } catch { return { cues: [], words: null }; }
    const evs = (j.events || []).filter((e) => Array.isArray(e.segs) && e.segs.length);
    const cues = [];
    const words = [];
    let timed = false;
    for (const e of evs) {
      const start = (e.tStartMs || 0) / 1000;
      const txt = clean(e.segs.map((s) => s.utf8 || '').join(''));
      if (!txt) continue;
      cues.push({ start, end: start + (e.dDurationMs || 0) / 1000, text: txt });
      for (const s of e.segs) {
        if (s.tOffsetMs > 0) timed = true;
        const w = (s.utf8 || '').replace(/\n/g, ' ');
        if (w.trim()) words.push({ t: start + (s.tOffsetMs || 0) / 1000, w });
      }
    }
    cues.sort((a, b) => a.start - b.start);
    // Rolling auto-captions overlap; clamp each cue to the next cue's start.
    for (let i = 0; i < cues.length - 1; i++) {
      const n = cues[i + 1];
      if (n.start > cues[i].start && cues[i].end > n.start) cues[i].end = n.start;
    }
    words.sort((a, b) => a.t - b.t);
    return { cues, words: timed ? words : null };
  }

  const SENT_END = /[.!?…。！？]["'”’)\]]*$/;
  const wordCount = (s) => (s.match(/\S+/g) || []).length;

  // Human captions: merge cue lines into sentences using punctuation.
  function unitsFromCues(cues) {
    const units = [];
    let cur = null;
    for (const c of cues) {
      if (cur) {
        const gap = c.start - cur.end;
        const dur = c.end - cur.start;
        const speakerChange = /^(-|–|—|>>)/.test(c.text);
        if (SENT_END.test(cur.text) || gap > 1.5 || dur > 11 || wordCount(cur.text) > 32 || speakerChange) {
          units.push(cur);
          cur = null;
        }
      }
      if (!cur) cur = { start: c.start, end: c.end, text: c.text };
      else { cur.end = Math.max(cur.end, c.end); cur.text += ' ' + c.text; }
    }
    if (cur) units.push(cur);
    return units;
  }

  // Auto-generated captions have no punctuation, so sentence breaks are guessed from timing:
  // score every possible break by the silence after the word (word start gap minus an estimate
  // of the word's own length), a bonus when the next word typically opens a clause, and a
  // preference for 2–6 s units; then merge leftover fragments.
  const OPENERS = new Set(['so', 'but', 'and', 'because', 'now', 'then', 'okay', 'ok', 'well', 'anyway', 'actually', 'which', 'when', 'if', 'also', 'right', 'or']);
  // Words a sentence practically never ends on ("until the | deadline", "kind of do | this").
  const NO_END = new Set(('the a an my your their our its and but or if because than to of i we they he she ' +
    'very really every each i\'m it\'s you\'re we\'re they\'re').split(' '));
  const MIN_U = 1.6, MAX_U = 6.5, IDEAL_U = 3.5;

  function unitsFromWords(words) {
    const n = words.length;
    if (!n) return [];
    const txt = words.map((w) => w.w.trim());
    const letters = (i) => txt[i].replace(/[^A-Za-z0-9]/g, '').length;
    const estEnd = (i) => {
      const d = Math.min(0.9, 0.08 + 0.055 * letters(i));
      return i + 1 < n ? Math.min(words[i + 1].t, words[i].t + d) : words[i].t + d + 0.25;
    };
    const pause = (i) => (i + 1 < n ? Math.max(0, words[i + 1].t - estEnd(i)) : 9);
    const opener = (i) => i < n && OPENERS.has(txt[i].toLowerCase());
    const breakScore = (e) => {
      let s = pause(e);
      if (/[.!?]$/.test(txt[e])) s += 1.2;
      else if (/[,;:]$/.test(txt[e])) s += 0.3;
      if (opener(e + 1)) s += 0.3;
      if (NO_END.has(txt[e].toLowerCase().replace(/’/g, "'"))) s -= 0.9;
      // Don't strand a lone word: if the next word is itself followed by a pause, it belongs here.
      if (e + 2 < n && pause(e + 1) >= 0.5 && !opener(e + 1)) s -= 0.5;
      return s;
    };

    const spans = [];
    let s = 0;
    while (s < n) {
      let best = -1, bestScore = -Infinity;
      for (let e = s; e < n; e++) {
        const dur = estEnd(e) - words[s].t;
        const sc = breakScore(e);
        if (e === n - 1) { if (best < 0 || dur <= MAX_U) best = e; break; }
        if (dur >= MIN_U || sc >= 1.0) {
          if (sc >= 1.1 && dur >= 0.9) { best = e; break; } // clear pause: take it
          const adj = sc - 0.04 * Math.abs(dur - IDEAL_U);
          if (adj > bestScore) { bestScore = adj; best = e; }
        }
        if (dur >= MAX_U) break;
      }
      if (best < s) best = s;
      spans.push([s, best]);
      s = best + 1;
    }

    // Merge fragments (≤ 2 words or < 0.9 s) into the closer neighbour.
    const units = spans.map(([a, b]) => ({ a, b, start: words[a].t, end: estEnd(b) }));
    for (let i = 0; i < units.length; i++) {
      const u = units[i];
      if (units.length < 2 || (u.b - u.a + 1 > 2 && u.end - u.start >= 0.9)) continue;
      const prev = units[i - 1], next = units[i + 1];
      const gPrev = prev ? u.start - prev.end : Infinity;
      const gNext = next ? next.start - u.end : Infinity;
      if (Math.min(gPrev, gNext) > 1.5) continue; // isolated by silence: keep it on its own
      if (prev && gPrev <= gNext) { prev.b = u.b; prev.end = u.end; units.splice(i, 1); i -= 1; }
      else if (next) { next.a = u.a; next.start = u.start; units.splice(i, 1); i -= 1; }
    }
    return units.map((u) => ({
      start: u.start,
      end: u.end,
      text: txt.slice(u.a, u.b + 1).join(' '),
    }));
  }

  function buildUnits(parsed, isAsr) {
    const units = isAsr && parsed.words && parsed.words.length ? unitsFromWords(parsed.words) : unitsFromCues(parsed.cues);
    units.forEach((u, i) => { u.i = i; u.zh = ''; u.text = u.text.replace(/\s+/g, ' ').trim(); });
    return units;
  }

  // Attach each Chinese cue to the sentence it overlaps most.
  function alignTranslation(units, zcues) {
    for (const u of units) u.zh = '';
    if (!units.length) return;
    let lo = 0;
    for (const z of zcues) {
      const zs = z.start;
      const ze = Math.max(z.end, z.start + 0.2);
      while (lo < units.length - 1 && units[lo].end < zs - 15) lo++;
      let best = -1, bestOv = 0;
      for (let k = lo; k < units.length && units[k].start < ze; k++) {
        const ov = Math.min(ze, units[k].end) - Math.max(zs, units[k].start);
        if (ov > bestOv) { bestOv = ov; best = k; }
      }
      if (best < 0) best = Math.max(0, findUnit(units, (zs + ze) / 2));
      const u = units[best];
      u.zh += (u.zh && /[A-Za-z0-9]$/.test(u.zh) ? ' ' : '') + z.text;
    }
  }

  // Index of the last unit whose start <= t (binary search), or -1.
  function findUnit(units, t) {
    let lo = 0, hi = units.length - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (units[mid].start <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return ans;
  }

  function pickEnglish(tracks) {
    const en = (tracks || []).filter((t) => /^en(-|$)/i.test(t.lang));
    return en.find((t) => t.kind !== 'asr' && t.lang === 'en') ||
      en.find((t) => t.kind !== 'asr') ||
      en.find((t) => t.kind === 'asr') || null;
  }

  function pickChinese(tracks) {
    const zh = (tracks || []).filter((t) => /^zh/i.test(t.lang) && t.kind !== 'asr');
    return zh.find((t) => /^zh(-CN|-Hans|-SG)?$/i.test(t.lang)) || zh[0] || null;
  }

  // Re-use a token-bearing timedtext URL captured from the player to request another track.
  function trackUrl(seedUrl, track, tlang) {
    const u = new URL(seedUrl);
    u.searchParams.set('lang', track.lang);
    if (track.kind) u.searchParams.set('kind', track.kind); else u.searchParams.delete('kind');
    if (tlang) u.searchParams.set('tlang', tlang); else u.searchParams.delete('tlang');
    u.searchParams.delete('name');
    u.searchParams.set('fmt', 'json3');
    return u.href;
  }

  CV.captions = { parseJson3, buildUnits, alignTranslation, findUnit, pickEnglish, pickChinese, trackUrl };
})();
