// RacingCoach VRS Importer: the extension's content script in the Driving Analyzer's tab (isolated world). See README.md.
// It keeps what vrs-hook.js saw (the page's telemetry request and the lap's length), tells the popup about it, and on
// Import asks vrs-hook.js for the whole lap at the chosen sample count and then the session's laps (getLaps, for the
// lap's weather and conditions) and its setups (getCarSetups), then hands VRS's answers to the extension's background worker, which opens RacingCoach's Import Expert Lap tab with it. Nothing here sends anything to
// RacingCoach, and nothing here sees cookies or request headers.
(function () {
  'use strict';
  var rpc = globalThis.RacingCoachVrsRpc;
  var FROM_HOOK = 'racingcoach-vrs-hook';
  var TO_HOOK = 'racingcoach-vrs-bridge';
  var FETCH_TIMEOUT_MS = 130000;

  // { body, request, lapLengthM, capturedAt } or { problem, capturedAt }
  var latest = null;
  var busy = false;
  var waiting = {};

  window.addEventListener('message', function (event) {
    if (event.source !== window || event.origin !== location.origin) return;
    var data = event.data;
    if (!data || data.source !== FROM_HOOK) return;
    if (data.type === 'captured') {
      var request = rpc.telemetryRequest(data.body);
      if (!request.ok) {
        latest = { problem: request.reason, capturedAt: Date.now() };
        return;
      }
      var sameLap = latest && latest.body && rpc.requestHead(latest.body) === rpc.requestHead(data.body);
      // The lap's length is only known from a whole-lap answer; a zoomed-in one keeps what was learned before
      var length = request.fullLap ? rpc.lapLengthFromResponse(data.responseText) : null;
      latest = {
        body: data.body,
        request: request,
        lapLengthM: length || (sameLap ? latest.lapLengthM : null),
        capturedAt: Date.now(),
      };
    } else if (data.type === 'fetched' && waiting[data.id]) {
      var done = waiting[data.id];
      delete waiting[data.id];
      done(data);
    }
  });

  var askHook = function (request) {
    return new Promise(function (resolve) {
      var id = Math.random().toString(36).slice(2) + Date.now().toString(36);
      var timer = setTimeout(function () {
        delete waiting[id];
        resolve({ error: 'timeout' });
      }, FETCH_TIMEOUT_MS);
      waiting[id] = function (answer) {
        clearTimeout(timer);
        resolve(answer);
      };
      var message = { source: TO_HOOK, type: request.type, id: id };
      if (request.body) message.body = request.body;
      window.postMessage(message, location.origin);
    });
  };

  var status = function () {
    if (!latest) return { captured: false, busy: busy, pageUrl: location.href };
    if (latest.problem) return { captured: false, problem: latest.problem, busy: busy, pageUrl: location.href };
    return {
      captured: true,
      busy: busy,
      pageUrl: location.href,
      request: { start: latest.request.start, end: latest.request.end, count: latest.request.count, fullLap: latest.request.fullLap },
      lapLengthM: latest.lapLengthM,
      capturedAt: latest.capturedAt,
    };
  };

  var importLap = async function (samples, simulator) {
    if (busy) return { ok: false, error: 'busy' };
    if (!latest || !latest.body) return { ok: false, error: 'noCapture' };
    var body = rpc.withSampling(latest.body, samples);
    if (!body) return { ok: false, error: 'badSamples' };
    busy = true;
    try {
      // One request per press: never retried, never raised past what was asked for
      var answer = await askHook({ type: 'fetch', body: body });
      if (answer.error) return { ok: false, error: answer.error };
      if (answer.status !== 200) return { ok: false, error: 'httpStatus', status: answer.status };
      var check = rpc.checkResponse(answer.text);
      if (!check.ok) return { ok: false, error: check.reason };
      // The session's laps, for the lap's conditions: one request, never retried; the lap is imported without them
      // when it fails, and the conditions are then entered by hand as before
      var laps = null;
      var lapId = null;
      var lapsAnswer = await askHook({ type: 'fetchLaps' });
      var lapsText = lapsAnswer && lapsAnswer.status === 200 ? lapsAnswer.text : null;
      if (typeof lapsText === 'string' && typeof lapsAnswer.lapId === 'string' && lapsText.length <= rpc.MAX_LAPS_RESPONSE_CHARS && rpc.checkResponse(lapsText).ok) {
        laps = lapsText;
        lapId = lapsAnswer.lapId;
      }
      // The session's setups (getCarSetups), for the lap's setup: the same, one request, optional
      var setups = null;
      var setupsAnswer = await askHook({ type: 'fetchSetups' });
      var setupsText = setupsAnswer && setupsAnswer.status === 200 ? setupsAnswer.text : null;
      if (typeof setupsText === 'string' && setupsText.length <= rpc.MAX_LAPS_RESPONSE_CHARS && rpc.checkResponse(setupsText).ok) setups = setupsText;
      var stashed = await chrome.runtime.sendMessage({
        type: 'stash',
        text: answer.text,
        laps: laps,
        setups: setups,
        meta: {
          simulator: simulator,
          fileName: rpc.fileName(samples, new Date()),
          pageUrl: location.href,
          requestedSamples: samples,
          lapId: laps ? lapId : null,
          carTrack: typeof answer.carTrack === 'string' ? answer.carTrack : null,
        },
      });
      return stashed && stashed.ok ? { ok: true, bytes: answer.text.length, conditions: !!laps, setup: !!setups } : { ok: false, error: (stashed && stashed.error) || 'stashFailed' };
    } catch {
      return { ok: false, error: 'failed' };
    } finally {
      busy = false;
    }
  };

  chrome.runtime.onMessage.addListener(function (message, sender, sendResponse) {
    // Only the extension's own popup talks to this script
    if (sender.id !== chrome.runtime.id || !message) return false;
    if (message.type === 'status') {
      sendResponse(status());
      return false;
    }
    if (message.type === 'import') {
      importLap(message.samples, message.simulator).then(sendResponse);
      return true;
    }
    return false;
  });
})();
