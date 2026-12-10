// ClipVocab — YouTube content script (isolated world).
// Hidden-by-default subtitles, "peek" at the sentence you just missed, click-to-lookup,
// save word + sentence + original audio clip + video frame.
(() => {
  'use strict';
  if (window.__clipVocabContent) return;
  window.__clipVocabContent = true;

  const CV = window.ClipVocab;
  const { h, svgIcon, sleep, tokenize, normKey, normPhrase, variants, fmtTime, blobToDataURL, bg } = CV.util;
  const CAP = CV.captions;

  const PAD_BEFORE = 0.15; // seconds of audio kept around a sentence clip
  const PAD_AFTER = 0.35;
  const MODES = ['hidden', 'blur', 'show'];
  const MODE_NAME = { hidden: '隐藏', blur: '模糊', show: '显示' };
  const MODE_TIP = {
    hidden: '字幕：隐藏（听不懂按 Q 偷看）',
    blur: '字幕：模糊（鼠标移上去才看得清）',
    show: '字幕：显示',
  };

  let settings = { ...CV.DEFAULTS };
  let cards = {};
  const known = { words: new Set(), phrases: [] };

  const st = {
    videoId: null, info: null, track: null, zhSource: null,
    units: [], status: 'idle', statusText: '',
    seeds: [], loadToken: 0,
    peek: false, peekIdx: -1, peekResume: false, showZh: false,
    shownIdx: -2, playingIdx: -1, bottom: 0,
    pauseAt: null, loopIdx: null, loopTimer: null,
    ownPlayUntil: 0, lookupResume: false, hoverPaused: false,
    drag: null, sel: null, entry: null,
    capturing: false, clipCache: new Map(), toastTimer: 0,
  };
  const ui = {};

  // ---------------------------------------------------------------- main-world bridge
  const pending = new Map();
  const seedWaiters = new Set();
  let seq = 0;

  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || e.data.__cv !== 'main') return;
    const d = e.data;
    if (d.type === 'reply') {
      const p = pending.get(d.id);
      if (p) { pending.delete(d.id); d.ok ? p.resolve(d.result) : p.reject(new Error(d.error)); }
    } else if (d.type === 'timedtext') addSeed(d.url);
  });

  function callMain(cmd, ...args) {
    return new Promise((resolve, reject) => {
      const id = 'cv' + ++seq;
      pending.set(id, { resolve, reject });
      window.postMessage({ __cv: 'iso', id, cmd, args }, location.origin);
      setTimeout(() => { if (pending.delete(id)) reject(new Error('timeout: ' + cmd)); }, 15000);
    });
  }

  // "Seeds" are caption URLs the player requested itself (they carry YouTube's pot token).
  function addSeed(url) {
    let v;
    try { v = new URL(url).searchParams.get('v'); } catch { return; }
    if (!v) return;
    st.seeds.push({ url, v });
    if (st.seeds.length > 12) st.seeds.shift();
    seedWaiters.forEach((fn) => fn());
    if (v === st.videoId && st.status === 'error') loadVideo(v);
  }
  function findSeed(v) {
    const list = st.seeds.filter((s) => s.v === v);
    return list.reverse().find((s) => /[?&]pot=/.test(s.url)) || list[0] || null;
  }
  function waitSeed(v, ms) {
    return new Promise((resolve) => {
      let timer = 0;
      const done = (val) => { clearTimeout(timer); seedWaiters.delete(check); resolve(val); };
      const check = () => { const s = findSeed(v); if (s) done(s); };
      timer = setTimeout(() => done(findSeed(v)), ms);
      seedWaiters.add(check);
      check();
    });
  }

  // ---------------------------------------------------------------- player helpers
  const player = () => document.getElementById('movie_player');
  const video = () => document.querySelector('#movie_player video.html5-main-video') || document.querySelector('#movie_player video');
  const isAd = () => !!(player() && player().classList.contains('ad-showing'));
  const watchId = () => (location.pathname === '/watch' ? new URLSearchParams(location.search).get('v') : null);

  function playOwn() {
    const v = video();
    if (!v) return;
    st.ownPlayUntil = Date.now() + 1200;
    v.play().catch(() => {});
  }

  function seek(v, t) {
    return new Promise((resolve) => {
      if (Math.abs(v.currentTime - t) < 0.02) return resolve();
      let timer = 0;
      const done = () => { v.removeEventListener('seeked', done); clearTimeout(timer); resolve(); };
      timer = setTimeout(done, 5000);
      v.addEventListener('seeked', done);
      v.currentTime = t;
    });
  }

  function grabFrame(v) {
    try {
      if (!v || !v.videoWidth) return null;
      const w = 480;
      const hh = Math.round((w * v.videoHeight) / v.videoWidth);
      const c = document.createElement('canvas');
      c.width = w; c.height = hh;
      c.getContext('2d').drawImage(v, 0, 0, w, hh);
      return c.toDataURL('image/jpeg', 0.72);
    } catch { return null; }
  }

  // ---------------------------------------------------------------- storage-backed state
  async function loadState() {
    const got = await chrome.storage.local.get(['settings', 'cards']);
    settings = { ...CV.DEFAULTS, ...(got.settings || {}) };
    setCards(got.cards || {});
  }
  function setCards(c) {
    cards = c || {};
    known.words = new Set();
    known.phrases = [];
    for (const card of Object.values(cards)) {
      if (card.kind === 'phrase') {
        const p = normPhrase(card.term).split(' ').filter(Boolean);
        if (p.length > 1) known.phrases.push(p);
        else if (p.length) known.words.add(p[0]);
      } else {
        if (card.key) known.words.add(card.key);
        if (card.lemma) known.words.add(normKey(card.lemma));
      }
    }
  }
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area !== 'local') return;
    if (ch.cards) { setCards(ch.cards.newValue); if (!st.drag) renderSub(); refreshPopupSaveState(); }
    if (ch.settings) { settings = { ...CV.DEFAULTS, ...(ch.settings.newValue || {}) }; renderSub(); updateMenu(); }
  });
  function saveSettings(patch) {
    Object.assign(settings, patch);
    bg({ type: 'setSettings', patch }).catch(() => {});
  }

  // ---------------------------------------------------------------- video lifecycle
  function checkVideo() {
    const vid = watchId();
    if (vid !== st.videoId) {
      st.videoId = vid;
      resetVideoState();
      if (vid) loadVideo(vid);
    }
    if (vid) { ensureUI(); ensureControlButton(); hookVideo(); }
  }

  function resetVideoState() {
    st.loadToken++;
    st.units = []; st.info = null; st.track = null; st.zhSource = null;
    st.peek = false; st.sel = null; st.entry = null; st.drag = null;
    st.pauseAt = null; stopLoop(); st.shownIdx = -2; st.playingIdx = -1;
    st.clipCache.clear();
    setActive(false);
    setStatus('idle', '');
    if (ui.host) { ui.pop.classList.add('hidden'); renderSub(); }
  }

  async function loadVideo(vid) {
    const token = ++st.loadToken;
    const alive = () => token === st.loadToken && st.videoId === vid;
    setStatus('loading', '正在获取字幕…');

    let info = null;
    for (let i = 0; alive() && i < 600; i++) {
      info = await callMain('info').catch(() => null);
      const adWait = info && info.adShowing;
      if (info && info.videoId === vid && info.prReady && !adWait) break;
      if (i > 40 && !adWait) break; // ~20 s without a usable player response
      await sleep(500);
    }
    if (!alive()) return;
    if (!info || info.videoId !== vid) return setStatus('error', '没有找到播放器，刷新页面试试');
    st.info = info;

    const en = CAP.pickEnglish(info.tracks);
    if (!en) return setStatus('none', '这个视频没有英文字幕');

    let seed = findSeed(vid);
    for (let attempt = 0; !seed && attempt < 3 && alive(); attempt++) {
      await callMain('enableTrack', en.lang, en.kind).catch(() => null);
      seed = await waitSeed(vid, 4000);
    }
    if (!alive()) return;

    let text = '';
    if (seed) text = await callMain('fetchText', CAP.trackUrl(seed.url, en, null)).catch(() => '');
    if (!text && en.baseUrl) text = await callMain('fetchText', en.baseUrl + '&fmt=json3').catch(() => '');
    if (!alive()) return;

    const units = CAP.buildUnits(CAP.parseJson3(text || ''), en.kind === 'asr');
    if (!units.length) return setStatus('error', '字幕获取失败：按一次 C 打开 YouTube 字幕再试');

    st.units = units;
    st.track = en;
    st.shownIdx = -2;
    setActive(true);
    setStatus('ready', '');
    renderSub();
    announceReady();
    if (seed) loadTranslation(token, seed, info.tracks, en);
  }

  async function loadTranslation(token, seed, tracks, en) {
    const zh = CAP.pickChinese(tracks);
    const url = zh ? CAP.trackUrl(seed.url, zh, null) : CAP.trackUrl(seed.url, en, 'zh-Hans');
    const text = await callMain('fetchText', url).catch(() => '');
    if (token !== st.loadToken || !text) return;
    const { cues } = CAP.parseJson3(text);
    if (!cues.length) return;
    CAP.alignTranslation(st.units, cues);
    st.zhSource = zh ? 'manual' : 'auto';
    updateMenu();
    if (st.peek) renderSub();
  }

  function setActive(on) { document.documentElement.classList.toggle('clipvocab-active', !!on); }

  function setStatus(status, text) {
    st.status = status;
    st.statusText = text;
    updateMenu();
    if (ui.btn) ui.btn.classList.toggle('cv-ready', status === 'ready');
  }

  function announceReady() {
    const src = st.track.kind === 'asr' ? '自动生成的英文字幕' : '英文字幕';
    if (!settings.onboarded) {
      toast(`ClipVocab 已就绪（${src}）。字幕默认隐藏：听不懂就按 Q 偷看刚才那句；点单词查词、拖选多个词查短语，⭐ 收藏会自动截取原声。A / S / D = 上一句 / 重听 / 下一句，E 切换字幕显示。`, 12000);
      saveSettings({ onboarded: true });
    } else {
      toast(`ClipVocab · ${src}已就绪 · 按 Q 偷看`, 2600);
    }
  }

  // ---------------------------------------------------------------- UI
  function ensureUI() {
    const p = player();
    if (!p) return false;
    if (!ui.host) buildUI();
    if (ui.host.parentElement !== p) p.appendChild(ui.host);
    return true;
  }

  function buildUI() {
    const host = h('div', { id: 'clipvocab-host' });
    const root = host.attachShadow({ mode: 'open' });
    root.append(h('style', { text: SHADOW_CSS }));

    const lines = h('div', { class: 'lines' });
    const zh = h('div', { class: 'zh' });
    const count = h('span', { class: 'count' });
    const zhBtn = h('button', { title: '中文翻译', onclick: toggleZh }, '中 译');
    const loopBtn = h('button', { title: '单句循环（跟读）', onclick: () => toggleLoop() }, '🔁 循环', h('kbd', null, 'R'));
    const bar = h('div', { class: 'bar' },
      h('button', { title: '上一句', onclick: () => prevSentence() }, '◀', h('kbd', null, 'A')),
      h('button', { title: '重听这一句', onclick: () => replaySentence() }, '⟲ 重听', h('kbd', null, 'S')),
      h('button', { title: '下一句', onclick: () => nextSentence() }, '▶', h('kbd', null, 'D')),
      loopBtn, zhBtn, count,
      h('button', { title: '继续播放', onclick: () => closePeek(true) }, '继续', h('kbd', null, 'Q')));
    const sub = h('div', { class: 'sub' }, lines, zh, bar);
    const pop = h('div', { class: 'pop hidden' });
    const toastEl = h('div', { class: 'toast hidden' });
    const badge = h('div', { class: 'badge hidden' });
    const menu = h('div', { class: 'menu hidden' });
    const wrap = h('div', { class: 'wrap' }, sub, pop, toastEl, badge, menu);
    root.append(wrap);

    // Keep clicks inside our UI from toggling YouTube playback / fullscreen.
    for (const type of ['click', 'dblclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'contextmenu']) {
      host.addEventListener(type, (e) => e.stopPropagation());
    }
    // Buttons should not steal keyboard focus (Space must keep controlling the video).
    root.addEventListener('mousedown', (e) => { if (e.target.closest && e.target.closest('button')) e.preventDefault(); });

    lines.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      const w = e.target.closest('.w');
      if (!w) return;
      e.preventDefault();
      st.drag = { u: +w.dataset.u, a: +w.dataset.i, b: +w.dataset.i };
      paintSelection();
    });
    lines.addEventListener('mouseover', (e) => {
      if (!st.drag) return;
      const w = e.target.closest('.w');
      if (w && +w.dataset.u === st.drag.u) { st.drag.b = +w.dataset.i; paintSelection(); }
    });
    window.addEventListener('mouseup', () => {
      if (!st.drag) return;
      const d = st.drag;
      st.drag = null;
      openLookup(d.u, Math.min(d.a, d.b), Math.max(d.a, d.b));
    }, true);

    sub.addEventListener('mouseenter', () => {
      if (settings.mode !== 'blur' || st.peek || !settings.pauseOnHover) return;
      const v = video();
      if (v && !v.paused) { st.hoverPaused = true; v.pause(); }
    });
    sub.addEventListener('mouseleave', () => {
      if (st.hoverPaused && !st.sel && !st.drag) { st.hoverPaused = false; playOwn(); }
    });

    Object.assign(ui, { host, root, wrap, sub, lines, zh, bar, count, zhBtn, loopBtn, pop, toast: toastEl, badge, menu });
    buildMenu();
  }

  function ensureControlButton() {
    const p = player();
    if (!p) return;
    if (ui.btn && ui.btn.isConnected) return;
    const slot = p.querySelector('.ytp-right-controls-left') || p.querySelector('.ytp-right-controls');
    if (!slot) return;
    const btn = h('button', { class: 'ytp-button clipvocab-btn', title: 'ClipVocab 听力生词本', 'aria-label': 'ClipVocab' });
    btn.append(svgIcon('M21 5c-1.11-.35-2.33-.5-3.5-.5-1.95 0-4.05.4-5.5 1.5-1.45-1.1-3.55-1.5-5.5-1.5S2.45 4.9 1 6v14.65c0 .25.25.5.5.5.1 0 .15-.05.25-.05C3.1 20.45 5.05 20 6.5 20c1.95 0 4.05.4 5.5 1.5 1.35-.85 3.8-1.5 5.5-1.5 1.65 0 3.35.3 4.75 1.05.1.05.15.05.25.05.25 0 .5-.25.5-.5V6c-.6-.45-1.25-.75-2-1zm0 13.5c-1.1-.35-2.3-.5-3.5-.5-1.7 0-4.15.65-5.5 1.5V8c1.35-.85 3.8-1.5 5.5-1.5 1.2 0 2.4.15 3.5.5v11.5z'));
    btn.addEventListener('click', (e) => { e.stopPropagation(); toggleMenu(); });
    slot.prepend(btn);
    ui.btn = btn;
    btn.classList.toggle('cv-ready', st.status === 'ready');
  }

  function buildMenu() {
    const seg = h('div', { class: 'seg' }, MODES.map((m) => h('button', { dataset: { mode: m }, onclick: () => setMode(m) }, MODE_NAME[m])));
    const opt = (key, label) => h('label', { class: 'opt' },
      h('input', { type: 'checkbox', dataset: { key }, onchange: (e) => saveSettings({ [key]: e.target.checked }) }), label);
    const keys = [
      ['Q', '偷看：暂停并显示刚才那句'],
      ['A / S / D', '上一句 / 重听 / 下一句'],
      ['E', '切换 隐藏 / 模糊 / 显示'],
      ['R', '单句循环（留出跟读停顿）'],
      ['点词 · 拖选', '查词 · 查短语，⭐ 收藏'],
    ];
    ui.menu.replaceChildren(
      h('div', { class: 'm-title' }, 'ClipVocab 听力生词本'),
      h('div', { class: 'm-row' }, h('span', null, '字幕'), seg),
      h('div', { class: 'm-status' }),
      opt('captureAudio', '收藏时截取原声（会重播这一句）'),
      opt('peekZh', '偷看时直接显示中文'),
      h('div', { class: 'm-keys' }, keys.map(([k, d]) => h('div', null, h('kbd', null, k), h('span', null, d)))),
      h('button', { class: 'm-open', onclick: () => { toggleMenu(false); bg({ type: 'openVocab' }).catch(() => {}); } }, '📖 打开生词本'));
    updateMenu();
  }

  function updateMenu() {
    if (!ui.menu) return;
    for (const b of ui.menu.querySelectorAll('.seg button')) b.classList.toggle('on', b.dataset.mode === settings.mode);
    for (const c of ui.menu.querySelectorAll('input[data-key]')) c.checked = !!settings[c.dataset.key];
    const n = Object.keys(cards).length;
    const s = ui.menu.querySelector('.m-status');
    let line = '';
    if (st.status === 'loading') line = '⏳ 正在获取字幕…';
    else if (st.status === 'ready') {
      line = `✅ ${st.track.kind === 'asr' ? '自动生成英文字幕' : '英文字幕'} · ${st.units.length} 句`;
      if (st.zhSource) line += ` · 中文：${st.zhSource === 'manual' ? '官方字幕' : 'YouTube 机翻'}`;
    } else if (st.status === 'none' || st.status === 'error') line = '⚠️ ' + st.statusText;
    else line = '打开一个视频即可使用';
    if (s) s.textContent = `${line}　｜　生词本 ${n} 条`;
  }

  function toggleMenu(force) {
    if (!ui.menu) return;
    const show = force ?? ui.menu.classList.contains('hidden');
    ui.menu.classList.toggle('hidden', !show);
    if (show) updateMenu();
  }

  function toast(msg, ms = 2200) {
    if (!ui.toast) return;
    ui.toast.textContent = msg;
    ui.toast.classList.remove('hidden');
    clearTimeout(st.toastTimer);
    st.toastTimer = setTimeout(() => ui.toast.classList.add('hidden'), ms);
  }
  function badge(text) {
    if (!ui.badge) return;
    ui.badge.textContent = text || '';
    ui.badge.classList.toggle('hidden', !text);
  }

  // ---------------------------------------------------------------- rendering
  function renderSub() {
    if (!ui.sub) return;
    ui.wrap.classList.toggle('blur', settings.mode === 'blur' && !st.peek);
    ui.sub.classList.toggle('peek', st.peek);
    ui.loopBtn.classList.toggle('on', st.loopIdx != null);
    ui.zhBtn.classList.toggle('on', st.showZh);
    ui.lines.replaceChildren();
    ui.zh.classList.remove('on');
    if (!st.units.length) { ui.sub.classList.remove('on'); return; }

    if (st.peek) {
      const i = Math.max(0, Math.min(st.peekIdx, st.units.length - 1));
      if (i > 0) ui.lines.append(renderLine(st.units[i - 1], 'dim'));
      ui.lines.append(renderLine(st.units[i], 'main'));
      if (st.showZh) {
        const u = st.units[i];
        ui.zh.textContent = u.zh || u.mt || '翻译中…';
        ui.zh.classList.add('on');
        if (!u.zh && !u.mt) machineTranslate(u);
      }
      ui.count.textContent = `${i + 1} / ${st.units.length}`;
      ui.sub.classList.add('on');
      paintSelection();
      if (st.sel) positionPopup();
      return;
    }
    if (settings.mode === 'hidden' || st.shownIdx < 0) { ui.sub.classList.remove('on'); return; }
    ui.lines.append(renderLine(st.units[st.shownIdx], 'main'));
    ui.sub.classList.add('on');
    paintSelection();
  }

  function renderLine(unit, cls) {
    const line = h('div', { class: 'line ' + cls });
    const spans = [];
    let wi = 0;
    for (const tk of tokenize(unit.text)) {
      if (!tk.word) { line.append(tk.t); continue; }
      const sp = h('span', { class: 'w', dataset: { u: unit.i, i: wi++ } }, tk.t);
      if (isKnownWord(tk.t)) sp.classList.add('known');
      spans.push(sp);
      line.append(sp);
    }
    markKnownPhrases(spans);
    if (st.playingIdx === unit.i) line.classList.add('playing');
    return line;
  }

  function isKnownWord(w) {
    if (!known.words.size) return false;
    for (const v of variants(w)) if (known.words.has(v)) return true;
    return false;
  }
  function markKnownPhrases(spans) {
    if (!known.phrases.length || !spans.length) return;
    const keys = spans.map((s) => normKey(s.textContent));
    for (const ph of known.phrases) {
      outer: for (let i = 0; i + ph.length <= keys.length; i++) {
        for (let k = 0; k < ph.length; k++) if (keys[i + k] !== ph[k]) continue outer;
        for (let k = 0; k < ph.length; k++) spans[i + k].classList.add('known');
      }
    }
  }

  function paintSelection() {
    if (!ui.lines) return;
    for (const sp of ui.lines.querySelectorAll('.w.sel')) sp.classList.remove('sel');
    const s = st.drag || st.sel;
    if (!s) return;
    const a = Math.min(s.a, s.b), b = Math.max(s.a, s.b);
    for (const sp of ui.lines.querySelectorAll(`.w[data-u="${s.u}"]`)) {
      const i = +sp.dataset.i;
      if (i >= a && i <= b) sp.classList.add('sel');
    }
  }

  async function machineTranslate(u) {
    if (u.mtPending) return;
    u.mtPending = true;
    try { u.mt = (await bg({ type: 'translate', text: u.text })).text || '（翻译失败）'; }
    catch { u.mt = '（翻译失败，检查网络）'; }
    if (st.peek) renderSub();
  }

  // ---------------------------------------------------------------- timing loop
  function displayIndex(t) {
    const i = CAP.findUnit(st.units, t);
    if (i < 0) return -1;
    const u = st.units[i], next = st.units[i + 1];
    if (t <= u.end + 0.3) return i;
    if (next && t < next.start && t - u.end < 1.2) return i;
    return -1;
  }

  // The sentence the learner most likely means when pressing Q / S right now.
  function lastHeardIndex(t) {
    const i = CAP.findUnit(st.units, t);
    if (i < 0) return st.units.length ? 0 : -1;
    const u = st.units[i];
    if (i > 0 && t - u.start < Math.min(0.9, (u.end - u.start) * 0.35)) return i - 1;
    return i;
  }

  function tick() {
    const p = player(), v = video();
    if (!p || !v || !ui.host) return;
    const autohide = p.classList.contains('ytp-autohide');
    const barEl = p.querySelector('.ytp-chrome-bottom');
    let bottom = 26;
    if (barEl && !autohide) {
      const pr = p.getBoundingClientRect(), br = barEl.getBoundingClientRect();
      if (br.height) bottom = Math.max(26, Math.round(pr.bottom - br.top + 10));
    }
    if (bottom !== st.bottom) {
      st.bottom = bottom;
      ui.wrap.style.setProperty('--cv-bottom', bottom + 'px');
      if (st.sel) positionPopup(); // keep the popup glued above the subtitle box
    }
    ui.wrap.classList.toggle('ad', isAd());

    if (!st.units.length || st.capturing) return;
    const t = v.currentTime;
    if (st.pauseAt != null && t >= st.pauseAt) {
      st.pauseAt = null;
      st.playingIdx = -1;
      v.pause();
      renderSub();
    }
    if (st.loopIdx != null) loopTick(v, t);
    if (!st.peek) {
      const i = settings.mode === 'hidden' ? -1 : displayIndex(t);
      if (i !== st.shownIdx) { st.shownIdx = i; if (!st.sel && !st.drag) renderSub(); }
    }
  }

  function loopTick(v, t) {
    const u = st.units[st.loopIdx];
    if (!u) return stopLoop();
    if (st.loopTimer) return; // waiting in the repeat gap
    if (t < u.start - 1.5 || t > u.end + 3) { stopLoop(); toast('已退出单句循环'); return; }
    if (t >= u.end + 0.12) {
      v.pause();
      const gap = Math.max(0, (u.end - u.start) * (Number(settings.loopGap) || 0)) * 1000;
      st.loopTimer = setTimeout(() => {
        st.loopTimer = null;
        if (st.loopIdx == null) return;
        v.currentTime = Math.max(0, u.start - 0.05);
        playOwn();
      }, gap + 250);
    }
  }

  // ---------------------------------------------------------------- actions
  function hasUnits() {
    if (st.units.length) return true;
    toast(st.status === 'loading' ? '字幕还在加载…' : (st.statusText || '这个视频没有可用的英文字幕'));
    return false;
  }

  function openPeek() {
    if (!hasUnits()) return;
    const v = video();
    if (!v) return;
    st.peekResume = !v.paused || st.hoverPaused || st.lookupResume;
    st.hoverPaused = false; st.lookupResume = false;
    v.pause();
    st.peekIdx = Math.max(0, lastHeardIndex(v.currentTime));
    st.peek = true;
    st.showZh = !!settings.peekZh;
    closePopup(false);
    renderSub();
  }

  function closePeek(resume) {
    st.peek = false;
    st.pauseAt = null;
    st.playingIdx = -1;
    closePopup(false);
    stopLoop();
    st.shownIdx = -2;
    renderSub();
    if (resume && st.peekResume) playOwn();
    st.peekResume = false;
  }

  function playUnit(i, pauseAtEnd) {
    const u = st.units[i], v = video();
    if (!u || !v) return;
    v.currentTime = Math.max(0, u.start - 0.05);
    st.pauseAt = pauseAtEnd ? u.end + 0.15 : null;
    st.playingIdx = pauseAtEnd ? i : -1;
    playOwn();
    renderSub();
  }

  function replaySentence() {
    if (!hasUnits()) return;
    stopLoop();
    if (st.peek) return playUnit(st.peekIdx, true);
    playUnit(lastHeardIndex(video().currentTime), false);
  }
  function prevSentence() {
    if (!hasUnits()) return;
    stopLoop();
    if (st.peek) { if (st.peekIdx > 0) { st.peekIdx--; closePopup(false); renderSub(); } return; }
    playUnit(Math.max(0, lastHeardIndex(video().currentTime) - 1), false);
  }
  function nextSentence() {
    if (!hasUnits()) return;
    stopLoop();
    if (st.peek) { if (st.peekIdx < st.units.length - 1) { st.peekIdx++; closePopup(false); renderSub(); } return; }
    playUnit(Math.min(st.units.length - 1, CAP.findUnit(st.units, video().currentTime) + 1), false);
  }

  function toggleLoop() {
    if (!hasUnits()) return;
    if (st.loopIdx != null) { stopLoop(); renderSub(); toast('已关闭单句循环'); return; }
    const i = st.peek ? st.peekIdx : lastHeardIndex(video().currentTime);
    st.loopIdx = i;
    st.pauseAt = null;
    playUnit(i, false);
    const g = Number(settings.loopGap) || 0;
    toast(g ? '🔁 单句循环：每遍后停顿一下，跟着读。再按 R 停止' : '🔁 单句循环中，再按 R 停止', 3500);
    renderSub();
  }
  function stopLoop() {
    st.loopIdx = null;
    clearTimeout(st.loopTimer);
    st.loopTimer = null;
  }

  function setMode(m) {
    saveSettings({ mode: m });
    st.shownIdx = -2;
    renderSub();
    updateMenu();
    toast(MODE_TIP[m]);
  }
  function cycleMode() { setMode(MODES[(MODES.indexOf(settings.mode) + 1) % MODES.length]); }

  function toggleZh() {
    st.showZh = !st.showZh;
    renderSub();
  }

  // ---------------------------------------------------------------- lookup popup
  function selectionText(unit, a, b) {
    let wi = -1, out = '', on = false;
    for (const tk of tokenize(unit.text)) {
      if (tk.word) { wi++; if (wi === a) on = true; }
      if (on) out += tk.t;
      if (tk.word && wi === b) break;
    }
    return out.replace(/\s+/g, ' ').trim();
  }

  async function openLookup(u, a, b) {
    const unit = st.units[u];
    if (!unit) return;
    const v = video();
    if (v && !v.paused && !st.peek && !st.capturing) { st.lookupResume = true; v.pause(); }
    if (st.hoverPaused) { st.hoverPaused = false; st.lookupResume = true; }
    const term = selectionText(unit, a, b);
    if (!term) return;
    st.sel = { u, a, b, term };
    st.entry = null;
    paintSelection();
    ui.pop.replaceChildren(popHead(term, null), h('div', { class: 'p-loading' }, '查询中…'));
    ui.pop.classList.remove('hidden');
    positionPopup();
    let res = null, err = null;
    try { res = await bg({ type: 'lookup', text: term, phrase: a !== b }); } catch (e) { err = e.message; }
    if (!st.sel || st.sel.term !== term || st.sel.u !== u) return;
    st.entry = (res && res.entry) || null;
    renderPopup(term, st.entry, err);
  }

  function popHead(term, entry) {
    const lemma = entry && entry.lemma && normKey(entry.lemma) !== normKey(term) ? entry.lemma : null;
    return h('div', { class: 'p-head' },
      h('span', { class: 'p-word' }, term),
      lemma ? h('span', { class: 'p-lemma' }, '原形 ' + lemma) : null,
      h('button', { class: 'p-icon', title: '发音', onclick: () => speak(term) }, '🔊'),
      h('span', { class: 'p-flex' }),
      h('button', { class: 'p-icon', title: '关闭 (Esc)', onclick: () => closePopup(true) }, '✕'));
  }

  function renderPopup(term, entry, err) {
    const parts = [popHead(term, entry)];
    if (entry && (entry.us || entry.uk)) {
      parts.push(h('div', { class: 'p-ph' }, entry.us ? `美 /${entry.us}/` : '', entry.uk && entry.uk !== entry.us ? `　英 /${entry.uk}/` : ''));
    }
    if (entry && entry.exam && entry.exam.length) parts.push(h('div', { class: 'p-tags' }, entry.exam.slice(0, 6).map((t) => h('span', { class: 'tag' }, t))));
    const means = entry && entry.meanings && entry.meanings.length ? entry.meanings.slice(0, 4) : [err ? '查询失败：' + err : '没有查到释义'];
    parts.push(h('div', { class: 'p-means' }, means.map((m) => h('div', { class: 'p-mean' }, m))));
    if (entry && entry.en && entry.en.length) parts.push(h('div', { class: 'p-en' }, entry.en[0]));
    const saveBtn = h('button', { class: 'p-save', onclick: saveSelection });
    const state = h('span', { class: 'p-state' });
    parts.push(h('div', { class: 'p-foot' }, saveBtn, state));
    ui.pop.replaceChildren(...parts);
    ui.popSave = saveBtn;
    ui.popState = state;
    refreshPopupSaveState();
    positionPopup();
  }

  function contextsOf(key) {
    return Object.values(cards).filter((c) => c.key === key);
  }

  function refreshPopupSaveState() {
    if (!st.sel || !ui.popSave || !ui.popSave.isConnected || st.saving) return;
    const unit = st.units[st.sel.u];
    const isPhrase = st.sel.a !== st.sel.b;
    const key = isPhrase ? normPhrase(st.sel.term) : normKey(st.sel.term);
    const ctx = contextsOf(key);
    const same = unit && ctx.find((c) => c.videoId === st.videoId && Math.abs(c.start - unit.start) < 0.05);
    ui.popSave.disabled = !!same;
    if (same) { ui.popSave.textContent = '✓ 已在生词本'; setPopState('', ''); }
    else if (ctx.length) { ui.popSave.textContent = '⭐ 再存一条例句'; setPopState('', `已收藏过（${ctx.length} 条例句）`); }
    else { ui.popSave.textContent = settings.captureAudio ? '⭐ 收藏（含原声）' : '⭐ 收藏'; setPopState('', ''); }
  }

  function setPopState(kind, text) {
    if (!ui.popState) return;
    ui.popState.className = 'p-state ' + kind;
    ui.popState.textContent = text;
  }

  function positionPopup() {
    if (!st.sel || ui.pop.classList.contains('hidden')) return;
    const wrapR = ui.wrap.getBoundingClientRect();
    const subR = ui.sub.getBoundingClientRect();
    const sp = ui.lines.querySelector(`.w[data-u="${st.sel.u}"][data-i="${st.sel.a}"]`);
    const r = sp ? sp.getBoundingClientRect() : subR;
    const pw = ui.pop.offsetWidth, ph = ui.pop.offsetHeight;
    let left = r.left + r.width / 2 - pw / 2 - wrapR.left;
    left = Math.max(8, Math.min(left, wrapR.width - pw - 8));
    let top = (subR.height ? subR.top : r.top) - wrapR.top - ph - 10;
    if (top < 8) top = 8;
    ui.pop.style.left = left + 'px';
    ui.pop.style.top = top + 'px';
  }

  function closePopup(resume) {
    const had = !!st.sel;
    st.sel = null;
    st.entry = null;
    if (ui.pop) ui.pop.classList.add('hidden');
    paintSelection();
    if (had && resume && st.lookupResume && !st.peek) playOwn();
    st.lookupResume = false;
  }

  let speakAudio = null;
  function speak(text) {
    const fallback = () => {
      try {
        speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(text);
        u.lang = 'en-US';
        speechSynthesis.speak(u);
      } catch {}
    };
    try {
      if (speakAudio) speakAudio.pause();
      speakAudio = new Audio('https://dict.youdao.com/dictvoice?audio=' + encodeURIComponent(text) + '&type=2');
      speakAudio.play().catch(fallback);
    } catch { fallback(); }
  }

  // ---------------------------------------------------------------- saving
  async function saveSelection() {
    const sel = st.sel;
    if (!sel || st.saving) return;
    const unit = st.units[sel.u];
    if (!unit) return;
    const entry = st.entry;
    const isPhrase = sel.a !== sel.b;
    const card = {
      term: sel.term,
      key: isPhrase ? normPhrase(sel.term) : normKey(sel.term),
      lemma: !isPhrase && entry && entry.lemma && normKey(entry.lemma) !== normKey(sel.term) ? entry.lemma : '',
      kind: isPhrase ? 'phrase' : 'word',
      phonetic: (entry && (entry.us || entry.uk)) || '',
      meaning: ((entry && entry.meanings) || []).slice(0, 4).join('\n'),
      meaningEn: ((entry && entry.en) || []).slice(0, 2).join('\n'),
      exam: (entry && entry.exam) || [],
      sentence: unit.text,
      sentenceZh: unit.zh || unit.mt || '',
      zhSource: unit.zh ? st.zhSource : unit.mt ? 'google' : null,
      start: +unit.start.toFixed(2),
      end: +unit.end.toFixed(2),
      videoId: st.videoId,
      videoTitle: (st.info && st.info.title) || document.title.replace(/ - YouTube$/, ''),
      channel: (st.info && st.info.author) || '',
      captionKind: st.track && st.track.kind === 'asr' ? 'asr' : 'manual',
    };
    const cacheKey = st.videoId + '@' + card.start;
    let clip = st.clipCache.get(cacheKey) || null;
    const v = video();
    st.saving = true;
    ui.popSave.disabled = true;
    setPopState('', '保存中…');
    try {
      const wantAudio = settings.captureAudio && !(clip && clip.audio);
      let image = (clip && clip.image) || null;
      if (!image && settings.captureImage && !wantAudio) image = grabFrame(v);
      const media = clip || (image ? { image } : null);
      const res = await bg({ type: 'saveCard', card, media, final: !wantAudio });
      if (wantAudio) {
        setPopState('rec', '● 正在重播这句并录制原声…');
        try {
          const cap = await captureClip(unit);
          clip = { audio: cap.audio, audioMime: cap.mime, image: image || cap.image || grabFrame(v) };
          st.clipCache.set(cacheKey, clip);
          await bg({ type: 'attachMedia', id: res.id, media: clip, final: true });
        } catch (e) {
          if (image) await bg({ type: 'attachMedia', id: res.id, media: { image }, final: true }).catch(() => {});
          st.saving = false;
          ui.popSave.textContent = '✓ 已收藏';
          setPopState('err', '原声没录上：' + e.message);
          return;
        }
      }
      st.saving = false;
      ui.popSave.textContent = '✓ 已在生词本';
      setPopState('ok', clip && clip.audio ? '已收藏，含原声 🎧' : '已收藏');
    } catch (e) {
      st.saving = false;
      ui.popSave.disabled = false;
      setPopState('err', '保存失败：' + e.message);
    }
  }

  function waitPlayback(v, to, onTick, maxMs) {
    return new Promise((resolve) => {
      const t0 = performance.now();
      let pausedSince = 0;
      const step = () => {
        const t = v.currentTime;
        if (t >= to || v.ended) return resolve(false);
        if (performance.now() - t0 > maxMs) return resolve(true);
        if (v.paused) {
          pausedSince = pausedSince || performance.now();
          if (performance.now() - pausedSince > 800) return resolve(true);
        } else pausedSince = 0;
        onTick(t);
        setTimeout(step, 15);
      };
      step();
    });
  }

  // Replays the sentence once and records the element's audio output (independent of volume).
  async function captureClip(unit) {
    const v = video();
    if (!v) throw new Error('找不到视频');
    if (st.capturing) throw new Error('正在录制另一句');
    if (isAd()) throw new Error('广告中');
    st.capturing = true;
    badge('● 录制原声');
    const prevT = v.currentTime, prevRate = v.playbackRate, wasPaused = v.paused;
    const from = Math.max(0, unit.start - PAD_BEFORE);
    const to = Math.min(unit.end + PAD_AFTER, (v.duration || Infinity) - 0.05);
    const mid = (unit.start + unit.end) / 2;
    let stream = null, image = null, rec = null;
    const onWaiting = () => { if (rec && rec.state === 'recording') rec.pause(); };
    const onPlaying = () => { if (rec && rec.state === 'paused') rec.resume(); };
    try {
      v.pause();
      await seek(v, from);
      v.playbackRate = 1;
      stream = v.captureStream();
      const tracks = stream.getAudioTracks();
      if (!tracks.length) throw new Error('拿不到音轨');
      const mime = ['audio/mp4;codecs=mp4a.40.2', 'audio/webm;codecs=opus', 'audio/webm'].find((m) => MediaRecorder.isTypeSupported(m));
      rec = new MediaRecorder(new MediaStream(tracks), { mimeType: mime, audioBitsPerSecond: 128000 });
      const chunks = [];
      rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
      const stopped = new Promise((r) => { rec.onstop = r; });
      v.addEventListener('waiting', onWaiting);
      v.addEventListener('playing', onPlaying);
      st.ownPlayUntil = Date.now() + 2000;
      rec.start();
      st.playingIdx = unit.i;
      renderSub();
      await v.play();
      const aborted = await waitPlayback(v, to, (t) => {
        if (!image && settings.captureImage && t >= mid) image = grabFrame(v);
      }, (to - from) * 1000 + 12000);
      rec.stop();
      await stopped;
      v.pause();
      if (aborted) throw new Error('播放被打断了');
      const type = mime.split(';')[0];
      const blob = new Blob(chunks, { type });
      if (blob.size < 800) throw new Error('录到的音频是空的');
      return { audio: await blobToDataURL(blob), mime: type, image };
    } finally {
      v.removeEventListener('waiting', onWaiting);
      v.removeEventListener('playing', onPlaying);
      if (stream) stream.getTracks().forEach((t) => t.stop());
      v.playbackRate = prevRate;
      await seek(v, prevT).catch(() => {});
      st.capturing = false;
      st.playingIdx = -1;
      badge('');
      renderSub();
      if (!wasPaused) playOwn();
    }
  }

  // ---------------------------------------------------------------- keyboard & global events
  function closeTopmost() {
    if (ui.menu && !ui.menu.classList.contains('hidden')) { toggleMenu(false); return true; }
    if (st.sel) { closePopup(true); return true; }
    if (st.peek) { closePeek(true); return true; }
    if (st.loopIdx != null) { stopLoop(); renderSub(); toast('已关闭单句循环'); return true; }
    return false;
  }

  function onKeyDown(e) {
    if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
    if (!st.videoId || isAd() || !ui.host) return;
    const tgt = e.composedPath()[0];
    if (tgt && tgt.nodeType === 1 && (tgt.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(tgt.tagName))) return;
    const k = (e.key || '').toLowerCase();
    const ours = ['q', 'a', 's', 'd', 'e', 'r'];
    if (k === 'escape') {
      if (closeTopmost()) { e.preventDefault(); e.stopImmediatePropagation(); }
      return;
    }
    if (!ours.includes(k)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.repeat) return;
    if (st.capturing) return toast('正在录制原声，稍等一下…');
    switch (k) {
      case 'q': st.peek ? closePeek(true) : openPeek(); break;
      case 'a': prevSentence(); break;
      case 's': replaySentence(); break;
      case 'd': nextSentence(); break;
      case 'e': cycleMode(); break;
      case 'r': toggleLoop(); break;
    }
  }

  function onDocClick(e) {
    if (!ui.menu || ui.menu.classList.contains('hidden')) return;
    const path = e.composedPath();
    if (path.includes(ui.menu) || (ui.btn && path.includes(ui.btn))) return;
    toggleMenu(false);
  }

  const hookedVideos = new WeakSet();
  function hookVideo() {
    const v = video();
    if (!v || hookedVideos.has(v)) return;
    hookedVideos.add(v);
    v.addEventListener('play', () => {
      if (Date.now() < st.ownPlayUntil || st.capturing) return;
      // The learner resumed playback themselves (Space / K / click).
      st.pauseAt = null;
      st.hoverPaused = false;
      if (st.loopTimer) {
        clearTimeout(st.loopTimer);
        st.loopTimer = null;
        const u = st.units[st.loopIdx];
        if (u) { v.currentTime = Math.max(0, u.start - 0.05); }
      }
      if (st.peek) closePeek(false);
      else if (st.sel) closePopup(false);
    });
  }

  // ---------------------------------------------------------------- styles
  const SHADOW_CSS = `
  :host { all: initial; }
  .wrap { position:absolute; inset:0; pointer-events:none; container-type:size; color:#fff;
    font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei UI","Microsoft YaHei",system-ui,sans-serif; --cv-bottom:64px; }
  .wrap.ad .sub, .wrap.ad .pop { display:none !important; }
  .hidden { display:none !important; }
  .sub { position:absolute; left:50%; bottom:var(--cv-bottom); transform:translateX(-50%); width:max-content;
    max-width:min(90%, 1100px); display:none; flex-direction:column; align-items:center; pointer-events:auto; }
  .sub.on { display:flex; }
  .lines { display:flex; flex-direction:column; align-items:center; gap:4px; }
  .line { background:rgba(8,8,8,.78); padding:.1em .5em .16em; border-radius:6px; font-size:clamp(15px,2.25cqw,34px);
    line-height:1.42; text-align:center; text-shadow:0 1px 2px rgba(0,0,0,.5); user-select:none; transition:filter .12s; }
  .line.dim { font-size:clamp(12px,1.7cqw,25px); opacity:.6; }
  .line.playing { box-shadow:inset 3px 0 0 #4fd1c5; }
  .sub.peek .line.main { box-shadow:0 0 0 1px rgba(255,255,255,.22); }
  .sub.peek .line.main.playing { box-shadow:0 0 0 2px #4fd1c5; }
  .w { cursor:pointer; border-radius:4px; padding:0 1px; }
  .w:hover { background:rgba(255,255,255,.2); }
  .w.known { color:#ffd65a; text-decoration:underline dotted rgba(255,214,90,.9); text-underline-offset:.2em; }
  .w.sel { background:#2f6bff; color:#fff; text-decoration:none; }
  .wrap.blur .sub:not(:hover) .line { filter:blur(.33em); }
  .zh { display:none; margin-top:4px; background:rgba(8,8,8,.74); color:#cfe6ff; padding:.12em .6em .16em; border-radius:6px;
    font-size:clamp(13px,1.75cqw,26px); line-height:1.45; text-align:center; max-width:100%; }
  .zh.on { display:block; }
  .bar { display:none; margin-top:6px; gap:2px; align-items:center; background:rgba(22,22,26,.9); padding:4px 6px; border-radius:9px; }
  .sub.peek .bar { display:flex; }
  .bar button { all:unset; cursor:pointer; color:#e8e8e8; font-size:12.5px; padding:3px 8px; border-radius:6px; white-space:nowrap; }
  .bar button:hover { background:rgba(255,255,255,.14); }
  .bar button.on { background:#2f6bff; color:#fff; }
  .bar kbd { font:inherit; font-size:10.5px; opacity:.55; margin-left:4px; border:1px solid rgba(255,255,255,.3); border-radius:3px; padding:0 3px; }
  .bar .count { font-size:12px; opacity:.5; padding:0 6px; }
  .pop { position:absolute; left:0; top:0; width:340px; max-width:calc(100% - 16px); background:#1d2027; color:#e9e9ea;
    border:1px solid rgba(255,255,255,.09); border-radius:12px; box-shadow:0 12px 36px rgba(0,0,0,.55); padding:12px 14px 10px;
    pointer-events:auto; font-size:14px; line-height:1.5; box-sizing:border-box; }
  .p-head { display:flex; align-items:center; gap:6px; }
  .p-word { font-size:20px; font-weight:650; color:#fff; word-break:break-word; }
  .p-lemma { color:#8fb6ff; font-size:12.5px; white-space:nowrap; }
  .p-flex { flex:1; }
  .p-icon { all:unset; cursor:pointer; padding:2px 6px; border-radius:6px; font-size:14px; color:#cfd3dc; }
  .p-icon:hover { background:rgba(255,255,255,.12); }
  .p-ph { color:#9aa3b2; font-size:13px; margin-top:2px; }
  .p-tags { margin-top:5px; display:flex; flex-wrap:wrap; gap:4px; }
  .tag { font-size:11px; padding:0 7px; border-radius:10px; background:rgba(79,209,197,.15); color:#7fe3d8; }
  .p-means { margin-top:6px; max-height:150px; overflow:auto; }
  .p-mean { margin:2px 0; }
  .p-en { margin-top:4px; color:#9aa3b2; font-size:12.5px; }
  .p-loading { margin-top:8px; color:#9aa3b2; font-size:13px; }
  .p-foot { display:flex; align-items:center; gap:10px; margin-top:10px; }
  .p-save { all:unset; cursor:pointer; background:#2f6bff; color:#fff; padding:6px 12px; border-radius:8px; font-size:13px; font-weight:600; white-space:nowrap; }
  .p-save:hover { background:#4a7fff; }
  .p-save[disabled] { background:#2c3a55; color:#b9c6e4; cursor:default; }
  .p-state { font-size:12.5px; color:#9aa3b2; }
  .p-state.ok { color:#6ee7a8; } .p-state.err { color:#ff8a80; } .p-state.rec { color:#ff6b6b; }
  .toast { position:absolute; top:14px; left:50%; transform:translateX(-50%); width:max-content; max-width:min(80%,720px);
    background:rgba(18,18,22,.92); color:#fff; padding:8px 14px; border-radius:10px; font-size:13.5px; line-height:1.55;
    pointer-events:none; box-shadow:0 6px 20px rgba(0,0,0,.4); }
  .badge { position:absolute; top:14px; right:14px; background:rgba(210,32,32,.92); color:#fff; padding:3px 10px; border-radius:12px; font-size:12px; pointer-events:none; }
  .menu { position:absolute; right:12px; bottom:calc(var(--cv-bottom) + 2px); width:310px; background:#1d2027; color:#e9e9ea;
    border-radius:12px; box-shadow:0 12px 36px rgba(0,0,0,.55); padding:12px 14px; pointer-events:auto; font-size:13px; line-height:1.5; box-sizing:border-box; }
  .m-title { font-weight:700; font-size:14px; margin-bottom:8px; }
  .m-row { display:flex; align-items:center; gap:10px; margin-bottom:8px; }
  .seg { display:flex; background:#2a2e37; border-radius:8px; padding:2px; }
  .seg button { all:unset; cursor:pointer; padding:3px 12px; border-radius:6px; color:#cfd3dc; }
  .seg button.on { background:#2f6bff; color:#fff; }
  .m-status { color:#9aa3b2; font-size:12px; margin-bottom:8px; }
  .opt { display:flex; align-items:center; gap:6px; color:#cfd3dc; font-size:12.5px; margin:3px 0; cursor:pointer; }
  .m-keys { margin:8px 0 10px; display:grid; gap:3px; font-size:12px; color:#b8bfcc; }
  .m-keys div { display:flex; gap:8px; }
  .m-keys kbd { font:inherit; min-width:64px; color:#fff; }
  .m-open { all:unset; cursor:pointer; display:block; text-align:center; background:#2f6bff; color:#fff; padding:7px; border-radius:8px; font-weight:600; }
  .m-open:hover { background:#4a7fff; }
  `;

  // ---------------------------------------------------------------- boot
  async function init() {
    await loadState().catch(() => {});
    try { (await callMain('recentCaptions')).forEach((c) => addSeed(c.url)); } catch {}
    window.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('click', onDocClick, true);
    document.addEventListener('yt-navigate-start', () => { if (st.peek) closePeek(false); closePopup(false); });
    document.addEventListener('yt-navigate-finish', () => setTimeout(checkVideo, 30));
    window.addEventListener('resize', () => positionPopup());
    setInterval(checkVideo, 800);
    setInterval(tick, 80);
    checkVideo();
  }
  init();
})();
