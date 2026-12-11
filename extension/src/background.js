// ClipVocab — background service worker (ES module).
import { lookup, translate } from './lib/dict.js';
import * as store from './lib/store.js';
import { syncCards } from './lib/anki.js';

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  handle(msg, sender).then(
    (r) => sendResponse({ ok: true, ...(r || {}) }),
    (e) => sendResponse({ ok: false, error: String((e && e.message) || e) }),
  );
  return true; // async response
});

async function handle(msg) {
  switch (msg && msg.type) {
    case 'lookup': return { entry: await lookup(msg.text, msg.phrase) };
    case 'translate': return { text: await translate(msg.text) };
    case 'saveCard': {
      const id = await store.addCard(msg.card, msg.media);
      if (msg.final) autoSync(id);
      return { id };
    }
    case 'attachMedia': {
      await store.attachMedia(msg.id, msg.media);
      if (msg.final) autoSync(msg.id);
      return {};
    }
    case 'updateCards': await store.updateCards(msg.patches); return {};
    case 'deleteCards': await store.deleteCards(msg.ids); return {};
    case 'setSettings': return { settings: await store.setSettings(msg.patch) };
    case 'importBackup': return { added: await store.importBackup(msg.data) };
    case 'openVocab': await openVocab(); return {};
    default: throw new Error('unknown message: ' + (msg && msg.type));
  }
}

async function openVocab() {
  const url = chrome.runtime.getURL('vocab.html');
  try {
    const ctx = await chrome.runtime.getContexts({ contextTypes: ['TAB'], documentUrls: [url] });
    if (ctx.length && ctx[0].tabId >= 0) {
      const tab = await chrome.tabs.update(ctx[0].tabId, { active: true });
      if (tab && tab.windowId != null) await chrome.windows.update(tab.windowId, { focused: true });
      return;
    }
  } catch {}
  await chrome.tabs.create({ url });
}

chrome.action.onClicked.addListener(() => openVocab());

// Optional: push each new card to Anki right after it is saved.
let syncChain = Promise.resolve();
function autoSync(id) {
  syncChain = syncChain.then(async () => {
    const settings = await store.getSettings();
    if (!settings.autoSyncAnki) return;
    const card = (await store.getCards())[id];
    if (!card) return;
    try {
      const { results: [res] } = await syncCards(settings, [card], store.getMedia);
      if (res && res.ok) await store.updateCards({ [id]: { ankiNoteId: res.noteId, ankiSyncedAt: Date.now(), ankiError: null } });
      else if (res) await store.updateCards({ [id]: { ankiError: res.error } });
    } catch (e) {
      await store.updateCards({ [id]: { ankiError: e.message } });
    }
  }).catch(() => {});
}
