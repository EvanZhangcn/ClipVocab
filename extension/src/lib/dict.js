// ClipVocab — dictionary + translation.
// Youdao (reachable from mainland China without a proxy) for words/phrases,
// Google Translate (gtx) as a fallback for sentences / unknown phrases.

const UA_TIMEOUT = 7000;
const cache = new Map();

async function fetchJson(url, ms = UA_TIMEOUT) {
  const r = await fetch(url, { signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}

const asText = (i) => (Array.isArray(i) ? i.filter((x) => typeof x === 'string').join('') : typeof i === 'string' ? i : '');

function parseYoudao(j, q) {
  const e = { query: q, headword: q, lemma: null, us: '', uk: '', meanings: [], en: [], exam: [], forms: [], source: 'youdao' };
  const w = j && j.ec && j.ec.word && j.ec.word[0];
  if (w) {
    e.us = w.usphone || '';
    e.uk = w.ukphone || '';
    if (typeof w.prototype === 'string') e.lemma = w.prototype;
    const rp = w['return-phrase'];
    e.headword = (typeof rp === 'string' ? rp : rp && rp.l && asText(rp.l.i)) || q;
    for (const tr of w.trs || []) {
      for (const t of tr.tr || []) {
        const s = asText(t && t.l && t.l.i).trim();
        if (s) e.meanings.push(s);
      }
    }
    e.forms = (w.wfs || []).map((x) => x && x.wf).filter(Boolean).map((x) => `${x.name}: ${x.value}`);
  }
  if (j && j.ec && Array.isArray(j.ec.exam_type)) e.exam = j.ec.exam_type;
  for (const tr of (j && j.ee && j.ee.word && j.ee.word.trs) || []) {
    for (const t of tr.tr || []) {
      const d = asText(t && t.l && t.l.i);
      if (d) e.en.push((tr.pos ? tr.pos + ' ' : '') + d);
    }
  }
  e.en = e.en.slice(0, 3);
  if (!e.meanings.length) {
    const wt = j && j.web_trans && j.web_trans['web-translation'] && j.web_trans['web-translation'][0];
    if (wt && Array.isArray(wt.trans)) {
      const vals = wt.trans.slice(0, 3).map((x) => x.value).filter(Boolean);
      if (vals.length) e.meanings.push(vals.join('；'));
    }
  }
  if (!e.meanings.length && j && j.fanyi && j.fanyi.tran) e.meanings.push(j.fanyi.tran);
  return e;
}

export async function lookup(text, isPhrase) {
  const q = String(text || '').trim().replace(/\s+/g, ' ');
  if (!q) throw new Error('empty');
  const ck = q.toLowerCase();
  if (cache.has(ck)) return cache.get(ck);
  let entry = null;
  for (const variant of [q, q.toLowerCase()]) {
    try {
      entry = parseYoudao(await fetchJson('https://dict.youdao.com/jsonapi?q=' + encodeURIComponent(variant)), q);
      if (entry.meanings.length) break;
    } catch (e) {
      entry = entry || { query: q, headword: q, meanings: [], en: [], exam: [], error: e.message };
    }
    if (variant === q.toLowerCase()) break;
  }
  if (!entry.meanings.length) {
    try {
      const t = await translate(q);
      if (t) { entry.meanings.push(t); entry.source = 'google'; }
    } catch {}
  }
  if (entry.meanings.length) {
    cache.set(ck, entry);
    if (cache.size > 500) cache.delete(cache.keys().next().value);
  }
  return entry;
}

export async function translate(text, to = 'zh-CN') {
  const q = String(text || '').trim();
  if (!q) return '';
  try {
    const j = await fetchJson('https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=' + to + '&dt=t&q=' + encodeURIComponent(q), 6000);
    const out = ((j && j[0]) || []).map((x) => (x && x[0]) || '').join('');
    if (out) return out;
  } catch {}
  // Fallback: Youdao's sentence translation (works without a proxy).
  const j = await fetchJson('https://dict.youdao.com/jsonapi?q=' + encodeURIComponent(q));
  return (j && j.fanyi && j.fanyi.tran) || '';
}
