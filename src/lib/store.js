// ClipVocab — storage layer (chrome.storage.local).
//   settings        -> object
//   cards           -> { [id]: card }   (text only, small)
//   media:<id>      -> { audio: dataURL, audioMime, image: dataURL }
// All writes go through the background service worker so they are serialized.

export const DEFAULTS = {
  mode: 'hidden',
  peekZh: false,
  pauseOnHover: true,
  captureAudio: true,
  captureImage: true,
  loopGap: 1,
  ankiUrl: 'http://127.0.0.1:8765',
  ankiDeck: 'ClipVocab::YouTube',
  ankiModel: 'ClipVocab',
  autoSyncAnki: false,
  onboarded: false,
};

let queue = Promise.resolve();
function serial(fn) {
  const p = queue.then(fn, fn);
  queue = p.catch(() => {});
  return p;
}

export const newId = () => 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

export async function getCards() {
  const { cards } = await chrome.storage.local.get('cards');
  return cards || {};
}

export async function getSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  return { ...DEFAULTS, ...(settings || {}) };
}

export async function getMedia(id) {
  const k = 'media:' + id;
  return (await chrome.storage.local.get(k))[k] || null;
}

export function setSettings(patch) {
  return serial(async () => {
    const s = await getSettings();
    const next = { ...s, ...patch };
    await chrome.storage.local.set({ settings: next });
    return next;
  });
}

function mediaFlags(media) {
  return { hasAudio: !!(media && media.audio), hasImage: !!(media && media.image), audioMime: (media && media.audioMime) || null };
}

export function addCard(card, media) {
  return serial(async () => {
    const cards = await getCards();
    const id = card.id || newId();
    cards[id] = { ...card, id, createdAt: card.createdAt || Date.now(), ...mediaFlags(media), ankiNoteId: card.ankiNoteId || null, ankiSyncedAt: card.ankiSyncedAt || null };
    const items = { cards };
    if (media && (media.audio || media.image)) items['media:' + id] = media;
    await chrome.storage.local.set(items);
    return id;
  });
}

export function attachMedia(id, media) {
  return serial(async () => {
    const cards = await getCards();
    if (!cards[id]) throw new Error('card not found');
    const merged = { ...((await getMedia(id)) || {}), ...Object.fromEntries(Object.entries(media || {}).filter(([, v]) => v)) };
    cards[id] = { ...cards[id], ...mediaFlags(merged), ankiSyncedAt: null };
    await chrome.storage.local.set({ cards, ['media:' + id]: merged });
  });
}

export function updateCards(patches) {
  // patches: { [id]: partialCard }
  return serial(async () => {
    const cards = await getCards();
    for (const [id, patch] of Object.entries(patches)) if (cards[id]) cards[id] = { ...cards[id], ...patch };
    await chrome.storage.local.set({ cards });
  });
}

export function deleteCards(ids) {
  return serial(async () => {
    const cards = await getCards();
    for (const id of ids) delete cards[id];
    await chrome.storage.local.set({ cards });
    await chrome.storage.local.remove(ids.map((id) => 'media:' + id));
  });
}

export function importBackup(data) {
  return serial(async () => {
    if (!data || typeof data.cards !== 'object') throw new Error('不是 ClipVocab 备份文件');
    const cards = await getCards();
    let added = 0;
    const items = {};
    for (const [id, c] of Object.entries(data.cards)) {
      if (cards[id]) continue;
      cards[id] = c;
      added++;
      const m = data.media && data.media[id];
      if (m) items['media:' + id] = m;
    }
    items.cards = cards;
    await chrome.storage.local.set(items);
    return added;
  });
}
