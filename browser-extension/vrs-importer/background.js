// RacingCoach VRS Importer: the background worker. See README.md.
// It holds a lap VRS just answered for a few minutes, opens RacingCoach's Import Expert Lap tab, and gives the lap to
// that tab's content script (site-bridge.js) once. It makes no network requests at all: the lap reaches RacingCoach
// only when the signed-in Admin's own RacingCoach page previews and imports it, as a file they had dropped would.
importScripts('vrs-rpc.js');

var rpc = globalThis.RacingCoachVrsRpc;
var KEEP_MS = 10 * 60 * 1000;
// chrome.storage.session holds 10 MB in all; larger laps stay in this worker's memory only
var SESSION_STORAGE_MAX_CHARS = 8 * 1024 * 1024;
var held = new Map();

var site = async function () {
  var stored = await chrome.storage.sync.get('site');
  return rpc.isSite(stored.site) ? stored.site : rpc.DEFAULT_SITE;
};

var originOf = function (url) {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
};

// Only one lap waits at a time: a new import replaces the one before
var clearHeld = async function () {
  held.clear();
  var all = await chrome.storage.session.get(null);
  var keys = Object.keys(all).filter(function (key) {
    return key.indexOf('import:') === 0;
  });
  if (keys.length) await chrome.storage.session.remove(keys);
};

var stash = async function (message, sender) {
  if (!sender.tab || !rpc.isVrsPage(sender.url || '')) return { ok: false, error: 'notVrs' };
  if (typeof message.text !== 'string' || !rpc.checkResponse(message.text).ok) return { ok: false, error: 'notOk' };
  var meta = message.meta || {};
  if (meta.simulator !== 'iracing' && meta.simulator !== 'lmu') return { ok: false, error: 'badSimulator' };
  // The session's laps (getLaps), for the lap's conditions: optional, and only a successful GWT answer of sane size
  var lapId = typeof meta.lapId === 'string' && /^[A-Za-z0-9$_]{1,12}$/.test(meta.lapId) ? meta.lapId : null;
  var laps = lapId && typeof message.laps === 'string' && message.laps.length <= rpc.MAX_LAPS_RESPONSE_CHARS && rpc.checkResponse(message.laps).ok ? message.laps : null;
  // The session's setups (getCarSetups), for the lap's setup: optional, the same checks
  var setups = typeof message.setups === 'string' && message.setups.length <= rpc.MAX_LAPS_RESPONSE_CHARS && rpc.checkResponse(message.setups).ok ? message.setups : null;
  var entry = {
    text: message.text,
    laps: laps,
    setups: setups,
    meta: {
      simulator: meta.simulator,
      fileName: String(meta.fileName || 'vrs-telemetry.txt').slice(0, 200),
      pageUrl: rpc.isVrsPage(meta.pageUrl) ? String(meta.pageUrl).slice(0, 2048) : null,
      requestedSamples: Number.isInteger(meta.requestedSamples) ? meta.requestedSamples : null,
      lapId: laps ? lapId : null,
      // The lap key's CarTrack id (iRacing's car and track IDs), for filling in the car and track
      carTrack: meta.simulator === 'iracing' && typeof meta.carTrack === 'string' && /^[A-Za-z0-9$_]{1,12}$/.test(meta.carTrack) ? meta.carTrack : null,
    },
    at: Date.now(),
  };
  await clearHeld();
  var id = crypto.randomUUID();
  held.set(id, entry);
  if (entry.text.length + (entry.laps ? entry.laps.length : 0) + (entry.setups ? entry.setups.length : 0) <= SESSION_STORAGE_MAX_CHARS) {
    // Kept in the browser's memory only (session storage is never written to disk), in case the worker is stopped
    await chrome.storage.session.set({ ['import:' + id]: entry });
  }
  await chrome.tabs.create({ url: rpc.importUrl(await site(), id), index: sender.tab.index + 1, openerTabId: sender.tab.id });
  return { ok: true, id: id };
};

var take = async function (message, sender) {
  // Only RacingCoach's own pages, at the address picked in Options
  var origin = originOf(sender.url || '');
  if (!origin || origin !== (await site())) return { ok: false, error: 'notSite' };
  var id = typeof message.id === 'string' ? message.id : '';
  var key = 'import:' + id;
  var entry = held.get(id);
  if (!entry) entry = (await chrome.storage.session.get(key))[key];
  held.delete(id);
  await chrome.storage.session.remove(key);
  if (!entry || Date.now() - entry.at > KEEP_MS) return { ok: false, error: 'expired' };
  return { ok: true, text: entry.text, laps: entry.laps || null, setups: entry.setups || null, meta: entry.meta };
};

chrome.runtime.onMessage.addListener(function (message, sender, sendResponse) {
  if (sender.id !== chrome.runtime.id || !message) return false;
  var handler = message.type === 'stash' ? stash : message.type === 'take' ? take : null;
  if (!handler) return false;
  handler(message, sender).then(sendResponse, function () {
    sendResponse({ ok: false, error: 'failed' });
  });
  return true;
});
