// ClipVocab — AnkiConnect client (https://ankiweb.net/shared/info/2055492159).
// AnkiConnect accepts chrome-extension:// origins by default (Chrome and Edge both use that
// origin for extensions), so no Anki config is needed.

export const FIELDS = ['Word', 'Lemma', 'Phonetic', 'Meaning', 'MeaningEn', 'Sentence', 'Translation', 'Audio', 'Image', 'Source', 'Note', 'ClipVocabID'];

const FRONT = `<div class="cv">
{{#Image}}<div class="cv-img">{{Image}}</div>{{/Image}}
<div class="cv-sent">{{Sentence}}</div>
{{Audio}}
<div class="cv-hint">🎧 先听原声，再跟读一遍 · 加粗的词是什么意思？</div>
</div>`;

const BACK = `{{FrontSide}}
<hr id="answer">
<div class="cv">
<div class="cv-word">{{Word}}{{#Lemma}} <span class="cv-lemma">原形 {{Lemma}}</span>{{/Lemma}}</div>
{{#Phonetic}}<div class="cv-ph">/{{Phonetic}}/</div>{{/Phonetic}}
<div class="cv-mean">{{Meaning}}</div>
{{#MeaningEn}}<div class="cv-en">{{MeaningEn}}</div>{{/MeaningEn}}
{{#Translation}}<div class="cv-tr">{{Translation}}</div>{{/Translation}}
{{#Note}}<div class="cv-note">{{Note}}</div>{{/Note}}
<div class="cv-src">{{Source}}</div>
<div class="cv-hint">桌面版 Anki：R 重放原声 · Shift+V 录下自己的跟读 · V 回放对比</div>
</div>`;

const CSS = `.card { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; font-size: 20px; text-align: center; color: #1f2328; background: #fafafa; }
.nightMode.card, .night_mode .card { color: #e6e6e6; background: #1e1f22; }
.cv { max-width: 700px; margin: 0 auto; }
.cv-img img { max-width: 100%; max-height: 260px; border-radius: 10px; }
.cv-sent { font-size: 24px; line-height: 1.55; margin: 14px 0 8px; }
.cv-sent b { color: #2f6bff; }
.nightMode .cv-sent b { color: #7aa2ff; }
.cv-hint { font-size: 13px; color: #8a8f98; margin-top: 8px; }
.cv-word { font-size: 28px; font-weight: 700; }
.cv-lemma { font-size: 15px; color: #6b7280; font-weight: 400; }
.cv-ph { color: #6b7280; font-size: 16px; margin-top: 2px; }
.cv-mean { margin-top: 10px; font-size: 19px; line-height: 1.6; }
.cv-en { color: #6b7280; font-size: 15px; margin-top: 4px; }
.cv-tr { margin-top: 12px; font-size: 17px; color: #4b5563; }
.nightMode .cv-tr { color: #b8bcc6; }
.cv-note { margin-top: 10px; font-size: 15px; background: rgba(255, 214, 90, .18); padding: 6px 10px; border-radius: 8px; display: inline-block; }
.cv-src { margin-top: 14px; font-size: 13px; color: #8a8f98; }
.cv-src a { color: inherit; }`;

export function modelDef(name) {
  return {
    modelName: name,
    inOrderFields: FIELDS,
    css: CSS,
    isCloze: false,
    cardTemplates: [{ Name: '语境听词', Front: FRONT, Back: BACK }],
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

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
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
export const imageName = (card) => `clipvocab_${card.id}.jpg`;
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
    Image: card.hasImage ? `<img src="${imageName(card)}">` : '',
    Source: `<a href="${videoUrl(card)}">${esc(card.videoTitle || 'YouTube')}</a>${card.channel ? ' · ' + esc(card.channel) : ''} · ${fmtTime(card.start)}`,
    Note: esc(card.note || '').replace(/\n/g, '<br>'),
    ClipVocabID: card.id,
  };
}

const b64 = (dataUrl) => String(dataUrl).slice(String(dataUrl).indexOf(',') + 1);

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
  if (!models.includes(cfg.ankiModel)) await invoke(url, 'createModel', modelDef(cfg.ankiModel));
  return version;
}

export async function pushCard(cfg, card, media) {
  const url = cfg.ankiUrl;
  if (card.hasAudio && media && media.audio) await invoke(url, 'storeMediaFile', { filename: audioName(card), data: b64(media.audio) });
  if (card.hasImage && media && media.image) await invoke(url, 'storeMediaFile', { filename: imageName(card), data: b64(media.image) });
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

// Push a list of cards; getMedia(id) -> media. Returns [{id, ok, noteId?, error?}].
export async function syncCards(cfg, list, getMedia, onProgress) {
  await ensureSetup(cfg);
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
  return results;
}
