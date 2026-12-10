// ClipVocab — MAIN-world bridge. Runs inside the YouTube page at document_start.
// 1) Captures the caption (timedtext) responses the YouTube player itself downloads
//    (those requests carry YouTube's anti-bot token, so they always work).
// 2) Exposes a few player-API calls to the isolated content script via postMessage.
(() => {
  if (window.__clipVocabMain) return;
  window.__clipVocabMain = true;

  const ORIGIN = location.origin;
  const post = (msg) => window.postMessage(Object.assign({ __cv: 'main' }, msg), ORIGIN);
  const abs = (u) => { try { return new URL(u, location.href).href; } catch { return String(u); } };
  const isTimedtext = (u) => typeof u === 'string' && u.indexOf('/api/timedtext') !== -1;

  const captured = []; // last few caption payloads, for late listeners
  function emit(url, text) {
    if (!text || text.length < 20) return;
    const item = { url: abs(url), text, at: Date.now() };
    captured.push(item);
    if (captured.length > 8) captured.shift();
    post({ type: 'timedtext', url: item.url, text });
  }

  // --- fetch hook
  const origFetch = window.fetch;
  window.fetch = function (input, init) {
    let url = '';
    try { url = typeof input === 'string' ? input : input instanceof URL ? input.href : (input && input.url) || ''; } catch {}
    const p = origFetch.apply(this, arguments);
    if (isTimedtext(url)) p.then((r) => r.clone().text()).then((t) => emit(url, t), () => {});
    return p;
  };

  // --- XHR hook
  const XP = XMLHttpRequest.prototype;
  const origOpen = XP.open;
  const origSend = XP.send;
  XP.open = function (method, url) {
    try { this.__cvUrl = String(url); } catch {}
    return origOpen.apply(this, arguments);
  };
  XP.send = function () {
    if (isTimedtext(this.__cvUrl)) {
      this.addEventListener('load', () => {
        try {
          const rt = this.responseType;
          if (!rt || rt === 'text') emit(this.__cvUrl, this.responseText);
          else if (rt === 'json') emit(this.__cvUrl, JSON.stringify(this.response));
          else if (rt === 'arraybuffer') emit(this.__cvUrl, new TextDecoder().decode(this.response));
          else if (rt === 'blob') this.response.text().then((t) => emit(this.__cvUrl, t));
        } catch {}
      });
    }
    return origSend.apply(this, arguments);
  };

  // --- player API bridge
  const player = () => document.getElementById('movie_player');

  function playerResponse(p, videoId) {
    let pr = null;
    try { pr = p.getPlayerResponse && p.getPlayerResponse(); } catch {}
    if (!pr || (pr.videoDetails && pr.videoDetails.videoId !== videoId)) {
      const w = window.ytInitialPlayerResponse;
      if (w && w.videoDetails && w.videoDetails.videoId === videoId) pr = w;
    }
    return pr;
  }

  const handlers = {
    info() {
      const p = player();
      if (!p || typeof p.getVideoData !== 'function') return null;
      const vd = p.getVideoData() || {};
      if (!vd.video_id) return null;
      const pr = playerResponse(p, vd.video_id);
      const tl = pr && pr.captions && pr.captions.playerCaptionsTracklistRenderer;
      const tracks = ((tl && tl.captionTracks) || []).map((t) => ({
        baseUrl: t.baseUrl,
        lang: t.languageCode,
        kind: t.kind || '',
        vssId: t.vssId || '',
        name: (t.name && (t.name.simpleText || (t.name.runs || []).map((r) => r.text).join(''))) || '',
      }));
      return {
        videoId: vd.video_id,
        title: vd.title || document.title.replace(/ - YouTube$/, ''),
        author: vd.author || '',
        isLive: !!vd.isLive,
        adShowing: p.classList.contains('ad-showing'),
        prReady: !!pr,
        tracks,
      };
    },
    // Same-origin fetch with the page's cookies, via the original (un-hooked) fetch.
    async fetchText(url) {
      const r = await origFetch(url, { credentials: 'include' });
      return r.ok ? await r.text() : '';
    },
    // Ask the player to load a caption track; the response is picked up by the hooks above.
    enableTrack(lang, kind) {
      const p = player();
      if (!p) throw new Error('player not found');
      try { p.loadModule('captions'); } catch {}
      let list = [];
      try { list = p.getOption('captions', 'tracklist') || []; } catch {}
      const t = list.find((x) => x.languageCode === lang && (x.kind || '') === (kind || '')) ||
        list.find((x) => x.languageCode === lang);
      if (!t) return { ok: false, listed: list.length };
      p.setOption('captions', 'track', t);
      return { ok: true, listed: list.length };
    },
    recentCaptions() { return captured.map((c) => ({ url: c.url })); },
  };

  window.addEventListener('message', async (e) => {
    if (e.source !== window || !e.data || e.data.__cv !== 'iso') return;
    const { id, cmd, args } = e.data;
    try {
      if (!handlers[cmd]) throw new Error('unknown cmd ' + cmd);
      post({ type: 'reply', id, ok: true, result: await handlers[cmd](...(args || [])) });
    } catch (err) {
      post({ type: 'reply', id, ok: false, error: String((err && err.message) || err) });
    }
  });
})();
