// ClipVocab — vocabulary page: browse, replay original clips, shadowing practice, Anki sync, export.
import { getCards, getSettings, getMedia, importBackup, DEFAULTS } from '../lib/store.js';
import { syncCards, invoke as ankiInvoke, highlight, videoUrl } from '../lib/anki.js';

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fmtTime = (sec) => {
  const s = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = s % 60;
  return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(ss).padStart(2, '0');
};
const fmtDate = (ms) => {
  const d = new Date(ms);
  return `${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const ZH_SRC = { manual: '官方字幕', auto: 'YouTube 机翻', google: '机器翻译' };
const IS_MAC = /mac/i.test((navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || '');

let cards = {};
let settings = { ...DEFAULTS };
let filter = 'all';
let query = '';
let pendingRender = false;
const mediaCache = new Map(); // id -> media
const mine = new Map(); // id -> object URL of my own recording
const player = new Audio();
let playing = null; // token of the current playback sequence
let recorder = null; // { id, stop }

async function send(msg) {
  const r = await chrome.runtime.sendMessage(msg);
  if (!r || r.ok === false) throw new Error((r && r.error) || '扩展出错了');
  return r;
}

function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.add('hidden'), ms);
}

async function loadMedia(id) {
  if (mediaCache.has(id)) return mediaCache.get(id);
  const m = await getMedia(id);
  if (m) mediaCache.set(id, m);
  return m;
}

// ------------------------------------------------------------------ list
function visibleCards() {
  let list = Object.values(cards).sort((a, b) => b.createdAt - a.createdAt);
  if (filter === 'word') list = list.filter((c) => c.kind !== 'phrase');
  else if (filter === 'phrase') list = list.filter((c) => c.kind === 'phrase');
  else if (filter === 'unsynced') list = list.filter((c) => !c.ankiSyncedAt);
  if (query) {
    const q = query.toLowerCase();
    list = list.filter((c) => [c.term, c.lemma, c.meaning, c.sentence, c.sentenceZh, c.videoTitle, c.channel, c.note]
      .some((x) => x && String(x).toLowerCase().includes(q)));
  }
  return list;
}

function render() {
  if (recorder) { pendingRender = true; return; }
  pendingRender = false;
  const all = Object.values(cards);
  const startOfDay = new Date().setHours(0, 0, 0, 0);
  const words = all.filter((c) => c.kind !== 'phrase').length;
  const unsynced = all.filter((c) => !c.ankiSyncedAt).length;
  const added = all.filter((c) => c.createdAt >= startOfDay).length;
  $('#stats').textContent = all.length
    ? `共 ${all.length} 条（单词 ${words} · 短语 ${all.length - words}）· 今天 +${added} · 未同步 Anki ${unsynced}`
    : '还没有收藏';
  const frag = document.createDocumentFragment();
  for (const c of visibleCards()) frag.append(cardEl(c));
  $('#list').replaceChildren(frag);
  $('#empty').classList.toggle('hidden', all.length > 0);
  for (const img of document.querySelectorAll('.thumb img:not([src])')) thumbObserver.observe(img);
}

function cardEl(c) {
  const el = document.createElement('article');
  el.className = 'card';
  el.dataset.id = c.id;
  const anki = c.ankiSyncedAt
    ? '<span class="anki ok" title="已推送到 Anki">Anki ✓</span>'
    : c.ankiError ? `<span class="anki err" title="${esc(c.ankiError)}">Anki ✗</span>` : '<span class="anki">未同步</span>';
  const audio = c.hasAudio ? '' : 'disabled';
  const hasMine = mine.has(c.id);
  el.innerHTML = `
    <div class="thumb" data-act="play" title="${c.hasAudio ? '播放原声' : '没有原声'}">${c.hasImage ? '<img alt="">' : '🎬'}${c.hasAudio ? '<span class="play">▶</span>' : ''}</div>
    <div class="body">
      <div class="head">
        <span class="term">${esc(c.term)}</span>
        ${c.lemma ? `<span class="lemma">原形 ${esc(c.lemma)}</span>` : ''}
        ${c.phonetic ? `<span class="ph">/${esc(c.phonetic)}/</span>` : ''}
        <button class="icon" data-act="say" title="单词发音">🔊</button>
        ${c.kind === 'phrase' ? '<span class="kind">短语</span>' : ''}
        <span class="tags">${(c.exam || []).slice(0, 6).map((t) => `<span class="tag">${esc(t)}</span>`).join('')}</span>
        <span class="spacer"></span>${anki}
      </div>
      <div class="meaning">${esc(c.meaning || '（没有查到释义）')}</div>
      ${c.meaningEn ? `<div class="meaning-en">${esc(c.meaningEn.split('\n')[0])}</div>` : ''}
      <blockquote class="sent">${highlight(c.sentence || '', c.term)}</blockquote>
      ${c.sentenceZh ? `<div class="zh">${esc(c.sentenceZh)}<span class="src">${ZH_SRC[c.zhSource] || ''}</span></div>` : ''}
      ${c.note ? `<div class="note-view">${esc(c.note)}</div>` : ''}
      <div class="actions">
        <button data-act="play" ${audio} title="播放原声">▶ 原声</button>
        <button data-act="slow" ${audio} title="0.75 倍速，不变调">🐢 0.75×</button>
        <button data-act="shadow" ${audio} title="听一遍、停下来跟读，重复三遍">🔁 跟读 ×3</button>
        <button data-act="rec" title="录下自己读这句，录完自动和原声对比">🎙 ${hasMine ? '重录' : '录我的'}</button>
        <button data-act="mine" ${hasMine ? '' : 'disabled'}>▶ 我的</button>
        <button data-act="compare" ${hasMine && c.hasAudio ? '' : 'disabled'} title="先放原声，再放你的">⇄ 对比</button>
        <span class="spacer"></span>
        <a class="srclink" href="${esc(videoUrl(c))}" target="_blank" rel="noreferrer" title="${esc(c.videoTitle)}${c.channel ? ' · ' + esc(c.channel) : ''}">📺 ${esc(c.videoTitle || 'YouTube')} · ${fmtTime(c.start)}</a>
        <span class="date">${fmtDate(c.createdAt)}</span>
        <button data-act="note" title="写笔记（会一起同步到 Anki）">✎</button>
        <button data-act="sync1" title="把这张推送到 Anki">⇪</button>
        <button data-act="del" class="danger" title="删除">🗑</button>
      </div>
    </div>`;
  return el;
}

const thumbObserver = new IntersectionObserver((entries) => {
  for (const en of entries) {
    if (!en.isIntersecting) continue;
    thumbObserver.unobserve(en.target);
    const id = en.target.closest('.card').dataset.id;
    loadMedia(id).then((m) => { if (m && m.image) en.target.src = m.image; });
  }
}, { rootMargin: '400px' });

// ------------------------------------------------------------------ audio practice
function stopPlayback() {
  playing = null;
  player.pause();
  for (const b of document.querySelectorAll('.actions button.on')) b.classList.remove('on');
}

function playUrl(url, rate = 1) {
  return new Promise((resolve) => {
    const done = () => {
      player.removeEventListener('ended', done);
      player.removeEventListener('error', done);
      player.removeEventListener('pause', onPause);
      resolve();
    };
    const onPause = () => { if (!player.ended) done(); };
    player.pause();
    player.src = url;
    player.playbackRate = rate;
    player.preservesPitch = true;
    player.addEventListener('ended', done);
    player.addEventListener('error', done);
    player.addEventListener('pause', onPause);
    player.play().catch(done);
  });
}

async function playOriginal(c, rate, btn) {
  const again = playing && playing.id === c.id && playing.kind === 'orig' + rate;
  stopPlayback();
  if (again) return;
  const m = await loadMedia(c.id);
  if (!m || !m.audio) return toast('这条没有原声');
  const token = (playing = { id: c.id, kind: 'orig' + rate });
  if (btn) btn.classList.add('on');
  await playUrl(m.audio, rate);
  if (playing === token) { playing = null; if (btn) btn.classList.remove('on'); }
}

async function shadow(c, btn) {
  if (playing && playing.id === c.id && playing.kind === 'shadow') return stopPlayback();
  stopPlayback();
  const m = await loadMedia(c.id);
  if (!m || !m.audio) return;
  const token = (playing = { id: c.id, kind: 'shadow' });
  btn.classList.add('on');
  const gap = Number(settings.loopGap) || 1;
  for (let i = 1; i <= 3 && playing === token; i++) {
    btn.textContent = `🔊 听 ${i}/3`;
    await playUrl(m.audio, 1);
    if (playing !== token) break;
    btn.textContent = `🗣 跟读 ${i}/3`;
    const dur = isFinite(player.duration) && player.duration ? player.duration : c.end - c.start + 0.5;
    await sleep(dur * 1000 * gap + 600);
  }
  if (playing === token) playing = null;
  btn.classList.remove('on');
  btn.textContent = '🔁 跟读 ×3';
}

async function toggleRecord(c, btn, cardNode) {
  if (recorder && recorder.id === c.id) return recorder.stop();
  if (recorder) recorder.stop();
  stopPlayback();
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  } catch (e) {
    return toast('用不了麦克风：' + (e.name === 'NotAllowedError' ? '请在地址栏左侧允许麦克风权限' : e.message), 5000);
  }
  const rec = new MediaRecorder(stream);
  const chunks = [];
  rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  let left = Math.ceil(Math.max(4, (c.end - c.start) * 1.3 + 2));
  btn.classList.add('rec');
  btn.textContent = `■ 停止 ${left}s`;
  const stop = () => { if (rec.state !== 'inactive') rec.stop(); };
  const timer = setInterval(() => { left--; if (left <= 0) stop(); else btn.textContent = `■ 停止 ${left}s`; }, 1000);
  rec.onstop = () => {
    clearInterval(timer);
    stream.getTracks().forEach((t) => t.stop());
    if (mine.has(c.id)) URL.revokeObjectURL(mine.get(c.id));
    mine.set(c.id, URL.createObjectURL(new Blob(chunks, { type: rec.mimeType })));
    recorder = null;
    btn.classList.remove('rec');
    btn.textContent = '🎙 重录';
    cardNode.querySelector('[data-act=mine]').disabled = false;
    const cmp = cardNode.querySelector('[data-act=compare]');
    cmp.disabled = !c.hasAudio;
    if (pendingRender) render();
    if (c.hasAudio) compare(c, document.querySelector(`.card[data-id="${c.id}"] [data-act=compare]`));
  };
  recorder = { id: c.id, stop };
  rec.start();
}

async function playMine(c, btn) {
  if (!mine.has(c.id)) return;
  stopPlayback();
  const token = (playing = { id: c.id, kind: 'mine' });
  if (btn) btn.classList.add('on');
  await playUrl(mine.get(c.id));
  if (playing === token) { playing = null; if (btn) btn.classList.remove('on'); }
}

async function compare(c, btn) {
  if (!mine.has(c.id)) return;
  stopPlayback();
  const m = await loadMedia(c.id);
  const token = (playing = { id: c.id, kind: 'compare' });
  if (btn) btn.classList.add('on');
  if (m && m.audio) {
    await playUrl(m.audio);
    if (playing !== token) return;
    await sleep(350);
  }
  if (playing === token) await playUrl(mine.get(c.id));
  if (playing === token) { playing = null; if (btn) btn.classList.remove('on'); }
}

function say(word) {
  const fallback = () => {
    const u = new SpeechSynthesisUtterance(word);
    u.lang = 'en-US';
    speechSynthesis.cancel();
    speechSynthesis.speak(u);
  };
  const a = new Audio('https://dict.youdao.com/dictvoice?audio=' + encodeURIComponent(word) + '&type=2');
  a.play().catch(fallback);
}

// ------------------------------------------------------------------ edit / delete
function editNote(c, cardNode) {
  if (cardNode.querySelector('textarea.note')) return;
  const ta = document.createElement('textarea');
  ta.className = 'note';
  ta.placeholder = `写点笔记：近义词、用法、你自己的例句……（${IS_MAC ? '⌘' : 'Ctrl'}+Enter 保存）`;
  ta.value = c.note || '';
  cardNode.querySelector('.actions').after(ta);
  ta.focus();
  const save = async () => {
    const note = ta.value.trim();
    ta.remove();
    if (note === (c.note || '')) return;
    await send({ type: 'updateCards', patches: { [c.id]: { note, ankiSyncedAt: null } } });
    toast('笔记已保存');
  };
  ta.addEventListener('blur', save, { once: true });
  ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) ta.blur(); });
}

async function del(c) {
  const extra = c.ankiSyncedAt ? '\n（已经推送到 Anki 的那张卡不会被删）' : '';
  if (!confirm(`删除「${c.term}」这条收藏？${extra}`)) return;
  stopPlayback();
  await send({ type: 'deleteCards', ids: [c.id] });
  mediaCache.delete(c.id);
  toast('已删除');
}

// ------------------------------------------------------------------ Anki
async function syncToAnki(ids) {
  const btn = $('#syncBtn');
  const list = (ids || Object.values(cards).filter((c) => !c.ankiSyncedAt).map((c) => c.id)).map((id) => cards[id]).filter(Boolean);
  btn.disabled = true;
  btn.textContent = '连接 Anki…';
  try {
    // Connect even with nothing new to push: that is when an older note type gets the new card design.
    const { setup, results } = await syncCards(settings, list, loadMedia, (i, n) => { btn.textContent = `同步中 ${i}/${n}`; });
    const patches = {};
    let ok = 0, firstErr = '';
    for (const r of results) {
      if (r.ok) { ok++; patches[r.id] = { ankiNoteId: r.noteId, ankiSyncedAt: Date.now(), ankiError: null }; }
      else { patches[r.id] = { ankiError: r.error }; firstErr = firstErr || r.error; }
    }
    if (results.length) await send({ type: 'updateCards', patches });
    const msgs = [!results.length ? '都已经同步过了 ✓'
      : ok === results.length ? `✓ 已推送 ${ok} 张到 Anki 牌组「${settings.ankiDeck}」`
        : `推送了 ${ok}/${results.length} 张，失败原因：${firstErr}`];
    if (setup.upgraded) msgs.push('Anki 卡片已换成新样式：正面看词盲听，翻面显示原句并再放一遍');
    if (setup.droppedImages) msgs.push(`已去掉 ${setup.droppedImages} 张旧卡片上的截图`);
    toast(msgs.join('；'), msgs.length > 1 ? 9000 : 6000);
  } catch (e) {
    toast('同步失败：' + e.message, 7000);
  } finally {
    btn.disabled = false;
    btn.textContent = '⇪ 同步到 Anki';
  }
}

async function testAnki() {
  const s = $('#ankiStatus');
  s.textContent = '连接中…';
  try {
    const v = await ankiInvoke(settings.ankiUrl, 'version');
    const decks = await ankiInvoke(settings.ankiUrl, 'deckNames');
    s.textContent = `✓ 已连接 AnkiConnect（v${v}，${decks.length} 个牌组）`;
  } catch (e) {
    s.textContent = '✗ ' + e.message;
  }
}

// ------------------------------------------------------------------ export / import
function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
}

function exportCsv() {
  const head = ['单词', '原形', '音标', '释义', '英文释义', '例句', '例句翻译', '视频', '频道', '时间点', '链接', '笔记', '收藏时间'];
  const rows = Object.values(cards).sort((a, b) => a.createdAt - b.createdAt).map((c) => [
    c.term, c.lemma, c.phonetic, c.meaning, c.meaningEn, c.sentence, c.sentenceZh, c.videoTitle, c.channel,
    fmtTime(c.start), videoUrl(c), c.note, new Date(c.createdAt).toLocaleString('zh-CN'),
  ]);
  const csv = [head, ...rows].map((r) => r.map((x) => '"' + String(x == null ? '' : x).replace(/"/g, '""') + '"').join(',')).join('\r\n');
  download(new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' }), `clipvocab-${today()}.csv`);
}

async function exportJson() {
  const all = await chrome.storage.local.get(null);
  const media = {};
  for (const [k, v] of Object.entries(all)) if (k.startsWith('media:')) media[k.slice(6)] = v;
  const data = { app: 'ClipVocab', version: 1, exportedAt: new Date().toISOString(), cards: all.cards || {}, media };
  download(new Blob([JSON.stringify(data)], { type: 'application/json' }), `clipvocab-backup-${today()}.json`);
  toast(`已导出 ${Object.keys(data.cards).length} 条（含音频和截图）`);
}

async function importFile(e) {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try {
    const added = await importBackup(JSON.parse(await f.text()));
    toast(`导入了 ${added} 条新收藏（重复的已跳过）`);
  } catch (err) {
    toast('导入失败：' + err.message, 5000);
  }
}

// ------------------------------------------------------------------ settings
function fillSettings() {
  for (const el of document.querySelectorAll('[data-setting]')) {
    const v = settings[el.dataset.setting];
    if (el.type === 'checkbox') el.checked = !!v;
    else el.value = v == null ? '' : String(v);
  }
}

function bindSettings() {
  fillSettings();
  for (const el of document.querySelectorAll('[data-setting]')) {
    el.addEventListener('change', () => {
      let v = el.type === 'checkbox' ? el.checked : el.value.trim();
      if (el.dataset.type === 'number') v = Number(v);
      send({ type: 'setSettings', patch: { [el.dataset.setting]: v } }).then(() => toast('已保存'), (err) => toast('保存失败：' + err.message));
    });
  }
}

// ------------------------------------------------------------------ boot
async function init() {
  [cards, settings] = await Promise.all([getCards(), getSettings()]);
  bindSettings();
  render();

  chrome.storage.onChanged.addListener((ch, area) => {
    if (area !== 'local') return;
    if (ch.cards) { cards = ch.cards.newValue || {}; render(); }
    if (ch.settings) { settings = { ...DEFAULTS, ...(ch.settings.newValue || {}) }; fillSettings(); }
    for (const k of Object.keys(ch)) if (k.startsWith('media:')) mediaCache.delete(k.slice(6));
  });

  $('#q').addEventListener('input', (e) => { query = e.target.value.trim(); render(); });
  $('#filters').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    filter = b.dataset.f;
    for (const x of $('#filters').children) x.classList.toggle('on', x === b);
    render();
  });
  $('#settingsBtn').addEventListener('click', () => $('#settings').classList.toggle('hidden'));
  $('#syncBtn').addEventListener('click', () => syncToAnki());
  $('#testAnki').addEventListener('click', testAnki);
  $('#exportCsv').addEventListener('click', exportCsv);
  $('#exportJson').addEventListener('click', exportJson);
  $('#importFile').addEventListener('change', importFile);

  $('#list').addEventListener('click', (e) => {
    const actEl = e.target.closest('[data-act]');
    const cardNode = e.target.closest('.card');
    if (!actEl || !cardNode) return;
    const c = cards[cardNode.dataset.id];
    if (!c) return;
    switch (actEl.dataset.act) {
      case 'play': return playOriginal(c, 1, cardNode.querySelector('.actions [data-act=play]'));
      case 'slow': return playOriginal(c, 0.75, actEl);
      case 'shadow': return shadow(c, actEl);
      case 'rec': return toggleRecord(c, actEl, cardNode);
      case 'mine': return playMine(c, actEl);
      case 'compare': return compare(c, actEl);
      case 'say': return say(c.lemma || c.term);
      case 'note': return editNote(c, cardNode);
      case 'sync1': return syncToAnki([c.id]);
      case 'del': return del(c);
    }
  });
}

init();
