// ClipVocab — AnkiConnect client (https://ankiweb.net/shared/info/2055492159).
// AnkiConnect accepts chrome-extension:// origins by default (Chrome and Edge both use that
// origin for extensions), so no Anki config is needed.

// 'Image' is no longer filled (cards carry no screenshot, which keeps the collection small on
// phones), but it stays in the list: note types created by older versions have it, and removing
// a field would force Anki into a one-way full sync.
export const FIELDS = ['Word', 'Lemma', 'Phonetic', 'Meaning', 'MeaningEn', 'Sentence', 'Translation', 'Audio', 'Image', 'Source', 'Note', 'ClipVocabID'];

const TEMPLATE_NAME = '语境听词';
// Bump whenever FRONT / BACK / CSS change: ensureSetup() rewrites note types whose templates carry
// an older marker (or none, i.e. made by v0.1.x). Keep the marker line when customizing templates.
const TEMPLATE_VERSION = 2;
const MARK = `<!-- clipvocab-template:${TEMPLATE_VERSION} -->`;

// Front: only the word; the sentence audio plays "blind", without its text.
const FRONT = `${MARK}
<div class="cv">
<div class="cv-word cv-big">{{Word}}</div>
{{#Audio}}
<div class="cv-audio">{{Audio}}</div>
<div class="cv-hint">🎧 盲听原句：能听出这个词吗？它在句子里是什么意思？</div>
{{/Audio}}
{{^Audio}}<div class="cv-sent">{{Sentence}}</div>{{/Audio}}
</div>`;

// Back: the sentence text appears and the audio plays again. Deliberately no {{FrontSide}}:
// Anki (desktop, AnkiDroid, AnkiMobile) only autoplays audio that belongs to the answer side, so
// the clip needs its own {{Audio}} here to replay when the card is flipped.
const BACK = `${MARK}
<div class="cv">
<div class="cv-word">{{Word}}{{#Lemma}} <span class="cv-lemma">原形 {{Lemma}}</span>{{/Lemma}}</div>
{{#Phonetic}}<div class="cv-ph">/{{Phonetic}}/</div>{{/Phonetic}}
<hr id="answer">
<div class="cv-sent">{{Sentence}}</div>
{{#Audio}}<div class="cv-audio">{{Audio}}</div>{{/Audio}}
{{#Translation}}<div class="cv-tr">{{Translation}}</div>{{/Translation}}
{{#Meaning}}<div class="cv-mean">{{Meaning}}</div>{{/Meaning}}
{{#MeaningEn}}<div class="cv-en">{{MeaningEn}}</div>{{/MeaningEn}}
{{#Note}}<div class="cv-note">{{Note}}</div>{{/Note}}
<div class="cv-src">{{Source}}</div>
<div class="cv-hint">桌面版 Anki：R 重放原声 · Shift+V 录下自己的跟读 · V 回放对比</div>
</div>`;

const CSS = `.card { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; font-size: 20px; text-align: center; color: #1f2328; background: #fafafa; }
.card.nightMode, .card.night_mode, .nightMode .card, .night_mode .card { color: #e6e6e6; background: #1e1f22; }
.cv { max-width: 700px; margin: 0 auto; }
.cv-word { font-size: 28px; font-weight: 700; }
.cv-big { font-size: 38px; margin-top: 24px; }
.cv-lemma { font-size: 15px; color: #6b7280; font-weight: 400; }
.cv-ph { color: #6b7280; font-size: 16px; margin-top: 2px; }
.cv-audio { margin: 12px 0 4px; }
.cv-sent { font-size: 24px; line-height: 1.55; margin: 14px 0 4px; }
.cv-sent b { color: #2f6bff; }
.nightMode .cv-sent b, .night_mode .cv-sent b { color: #7aa2ff; }
.cv-tr { margin-top: 8px; font-size: 17px; color: #4b5563; }
.nightMode .cv-tr, .night_mode .cv-tr { color: #b8bcc6; }
.cv-mean { margin-top: 18px; font-size: 19px; line-height: 1.6; }
.cv-en { color: #6b7280; font-size: 15px; margin-top: 4px; }
.cv-note { margin-top: 10px; font-size: 15px; background: rgba(255, 214, 90, .18); padding: 6px 10px; border-radius: 8px; display: inline-block; }
.cv-hint { font-size: 13px; color: #8a8f98; margin-top: 12px; }
.cv-src { margin-top: 14px; font-size: 13px; color: #8a8f98; }
.cv-src a { color: inherit; }`;

export function modelDef(name) {
  return {
    modelName: name,
    inOrderFields: FIELDS,
    css: CSS,
    isCloze: false,
    cardTemplates: [{ Name: TEMPLATE_NAME, Front: FRONT, Back: BACK }],
  };
}

export async function invoke(url, action, params = {}) {
  let r;
  try {
    r = await fetch(url, { method: 'POST', body: JSON.stringify({ action, version: 6, params }), signal: AbortSignal.timeout(20000) });
  } catch {
    throw new Error('连不上 Anki：请先打开 Anki 桌面版（并安装 AnkiConnect 插件 2055492159）');
  }
  if (r.status === 403) throw new Error('Anki 拒绝了连接（检查 AnkiConnect 的 webCorsOriginList 设置）');
  const j = await r.json();
  if (j && typeof j === 'object' && 'error' in j) {
    if (j.error) throw new Error(String(j.error));
    return j.result;
  }
  return j;
}

// Run many actions in a few requests; throws on the first failed one.
async function invokeMany(url, actions) {
  for (let i = 0; i < actions.length; i += 50) {
    const res = await invoke(url, 'multi', { actions: actions.slice(i, i + 50).map((a) => ({ version: 6, ...a })) });
    const bad = (res || []).find((r) => r && typeof r === 'object' && r.error);
    if (bad) throw new Error(String(bad.error));
  }
}

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const escSearch = (s) => String(s).replace(/[\\"*_]/g, '\\$&'); // inside a quoted Anki search term
const fmtTime = (sec) => {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = s % 60;
  return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(ss).padStart(2, '0');
};

// Sentence HTML with the saved word/phrase in bold.
export function highlight(sentence, term) {
  const words = (term.match(/[A-Za-z0-9]+(?:['’][A-Za-z]+)*(?:-[A-Za-z0-9]+)*/g) || []).map(escRe);
  if (!words.length) return esc(sentence);
  const re = new RegExp('(?<![A-Za-z0-9])(' + words.join('[^A-Za-z0-9]+') + ')(?![A-Za-z0-9])', 'gi');
  return sentence.split(re).map((part, i) => (i % 2 ? '<b>' + esc(part) + '</b>' : esc(part))).join('');
}

export const audioName = (card) => `clipvocab_${card.id}.${/webm/.test(card.audioMime || '') ? 'webm' : 'm4a'}`;
export const videoUrl = (card) => `https://www.youtube.com/watch?v=${card.videoId}&t=${Math.floor(card.start)}s`;

export function buildFields(card) {
  return {
    Word: esc(card.term),
    Lemma: esc(card.lemma || ''),
    Phonetic: esc(card.phonetic || ''),
    Meaning: esc(card.meaning || '').replace(/\n/g, '<br>'),
    MeaningEn: esc(card.meaningEn || '').replace(/\n/g, '<br>'),
    Sentence: highlight(card.sentence || '', card.term),
    Translation: esc(card.sentenceZh || ''),
    Audio: card.hasAudio ? `[sound:${audioName(card)}]` : '',
    Image: '', // screenshots stay in the vocab page only; re-pushing an old card also clears it
    Source: `<a href="${videoUrl(card)}">${esc(card.videoTitle || 'YouTube')}</a>${card.channel ? ' · ' + esc(card.channel) : ''} · ${fmtTime(card.start)}`,
    Note: esc(card.note || '').replace(/\n/g, '<br>'),
    ClipVocabID: card.id,
  };
}

const b64 = (dataUrl) => String(dataUrl).slice(String(dataUrl).indexOf(',') + 1);
const templateVersion = (html) => Number((/clipvocab-template:(\d+)/.exec(html || '') || [])[1] || 0);

// Bring a note type made by an older ClipVocab up to the current card design. Only the template
// text and CSS change, which Anki syncs like any other edit (no full sync). Returns true if updated.
async function upgradeModel(cfg) {
  const url = cfg.ankiUrl;
  const templates = (await invoke(url, 'modelTemplates', { modelName: cfg.ankiModel })) || {};
  const names = Object.keys(templates);
  const name = names.includes(TEMPLATE_NAME) ? TEMPLATE_NAME : names.length === 1 ? names[0] : null;
  if (!name) return false; // restructured by the user: leave it alone
  const t = templates[name];
  if (Math.max(templateVersion(t.Front), templateVersion(t.Back)) >= TEMPLATE_VERSION) return false;
  await invoke(url, 'updateModelStyling', { model: { name: cfg.ankiModel, css: CSS } });
  await invoke(url, 'updateModelTemplates', { model: { name: cfg.ankiModel, templates: { [name]: { Front: FRONT, Back: BACK } } } });
  return true;
}

// Cards pushed by v0.1.x carry a video screenshot. Empty those Image fields and move the
// clipvocab_*.jpg files to Anki's media trash (Tools → Check Media can restore or empty it), so
// they stop syncing to phones. Cheap no-op once clean. Returns how many notes were cleaned.
async function dropScreenshots(cfg) {
  const url = cfg.ankiUrl;
  const ids = await invoke(url, 'findNotes', { query: `"note:${escSearch(cfg.ankiModel)}" Image:_*` });
  if (!ids || !ids.length) return 0;
  const notes = await invoke(url, 'notesInfo', { notes: ids });
  const files = new Set();
  const updates = [];
  for (const n of notes || []) {
    const value = (n && n.fields && n.fields.Image && n.fields.Image.value) || '';
    if (!value) continue;
    for (const m of value.matchAll(/src\s*=\s*["']?([^"'\s>]+)/gi)) {
      if (/^clipvocab_[\w-]+\.jpe?g$/i.test(m[1])) files.add(m[1]);
    }
    updates.push({ action: 'updateNoteFields', params: { note: { id: n.noteId, fields: { Image: '' } } } });
  }
  await invokeMany(url, updates);
  await invokeMany(url, [...files].map((filename) => ({ action: 'deleteMediaFile', params: { filename } })));
  return updates.length;
}

// Returns { version, upgraded, droppedImages }.
export async function ensureSetup(cfg) {
  const url = cfg.ankiUrl;
  try {
    const perm = await invoke(url, 'requestPermission');
    if (perm && perm.permission === 'denied') throw new Error('Anki 拒绝了连接请求，请在 Anki 弹出的窗口里点“允许”');
  } catch (e) {
    if (/连不上|拒绝/.test(e.message)) throw e; // older AnkiConnect without requestPermission is fine
  }
  const version = await invoke(url, 'version');
  await invoke(url, 'createDeck', { deck: cfg.ankiDeck });
  const models = await invoke(url, 'modelNames');
  let upgraded = false;
  if (!models.includes(cfg.ankiModel)) await invoke(url, 'createModel', modelDef(cfg.ankiModel));
  else upgraded = await upgradeModel(cfg);
  let droppedImages = 0;
  try {
    droppedImages = await dropScreenshots(cfg);
  } catch (e) {
    console.warn('ClipVocab: could not remove old screenshots from Anki (will retry next sync)', e);
  }
  return { version, upgraded, droppedImages };
}

export async function pushCard(cfg, card, media) {
  const url = cfg.ankiUrl;
  if (card.hasAudio && media && media.audio) await invoke(url, 'storeMediaFile', { filename: audioName(card), data: b64(media.audio) });
  const fields = buildFields(card);
  const found = await invoke(url, 'findNotes', { query: `"ClipVocabID:${card.id}"` });
  if (found && found.length) {
    await invoke(url, 'updateNoteFields', { note: { id: found[0], fields } });
    return found[0];
  }
  return invoke(url, 'addNote', {
    note: {
      deckName: cfg.ankiDeck,
      modelName: cfg.ankiModel,
      fields,
      tags: ['ClipVocab', card.kind === 'phrase' ? 'ClipVocab::phrase' : 'ClipVocab::word'],
      options: { allowDuplicate: true },
    },
  });
}

// Push a list of cards (may be empty: still upgrades the note type and cleans old screenshots).
// getMedia(id) -> media. Returns { setup, results: [{id, ok, noteId?, error?}] }.
export async function syncCards(cfg, list, getMedia, onProgress) {
  const setup = await ensureSetup(cfg);
  const results = [];
  let i = 0;
  for (const card of list) {
    try {
      const noteId = await pushCard(cfg, card, await getMedia(card.id));
      results.push({ id: card.id, ok: true, noteId });
    } catch (e) {
      results.push({ id: card.id, ok: false, error: e.message });
    }
    if (onProgress) onProgress(++i, list.length);
  }
  return { setup, results };
}
