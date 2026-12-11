// RacingCoach VRS Importer: runs in the Driving Analyzer page itself (Chrome's MAIN world, from document_start, on
// https://app.vrs.racing/ only). See README.md.
//
// It does two things, nothing else:
//  1. Notices the page's own getTelemetryJsonString request and VRS's answer, and passes them to the extension's
//     content script (vrs-bridge.js) in this tab. It never reads cookies or storage, and never sends anything anywhere.
//  2. When the Admin presses Import in the extension, sends that same request again from the page, with only its last
//     three integers (start|end|count) changed, and then getLaps and getCarSetups for the same session (built here,
//     by sessionRequest, from that request: never a body from elsewhere), whose answers have the session's weather and
//     the lap's setup. They're the
//     page's own calls, to the page's own server, so the VRS sign-in stays in the browser as it always does; the
//     request's headers stay in this page. Any other body is refused.
(function () {
  'use strict';
  if (window.__racingCoachVrsHook) return;
  window.__racingCoachVrsHook = true;

  var METHOD = 'getTelemetryJsonString';
  var TO_BRIDGE = 'racingcoach-vrs-hook';
  var FROM_BRIDGE = 'racingcoach-vrs-bridge';
  // The headers GWT sends with an RPC call, which the server checks; never Cookie or Authorization
  var KEEP_HEADERS = { 'content-type': true, 'x-gwt-permutation': true, 'x-gwt-module-base': true };
  var REPLAY_TIMEOUT_MS = 120000;

  var proto = XMLHttpRequest.prototype;
  var originalOpen = proto.open;
  var originalSend = proto.send;
  var originalSetHeader = proto.setRequestHeader;
  var calls = new WeakMap();
  // The page's latest telemetry request: { url, headers, body }
  var captured = null;

  var isTelemetry = function (body) {
    return typeof body === 'string' && body.indexOf('|' + METHOD + '|') >= 0;
  };
  // The page's own request with only three neighbouring integers changed, to 0|2147483647|<2-20000>: the whole lap at
  // a sample count (vrs-rpc.js's withSampling, which finds where they are). Anything else is refused.
  var MAX_SAMPLES = 20000;
  var onlySamplingChanged = function (body, own) {
    if (typeof body !== 'string' || typeof own !== 'string') return false;
    var a = body.split('|');
    var b = own.split('|');
    if (a.length !== b.length) return false;
    var first = -1;
    var last = -1;
    for (var i = 0; i < a.length; i++) {
      if (a[i] === b[i]) continue;
      if (first < 0) first = i;
      last = i;
    }
    // Identical: the page's own request as it was
    if (first < 0) return true;
    if (last - first > 2) return false;
    // The changed tokens must lie inside one window of three integers that now reads 0|2147483647|<samples>
    for (var at = Math.max(0, last - 2); at <= first && at + 3 <= a.length; at++) {
      var integers = true;
      for (var j = at; j < at + 3; j++) if (!/^\d{1,10}$/.test(a[j]) || !/^\d{1,10}$/.test(b[j])) integers = false;
      var samples = Number(a[at + 2]);
      if (integers && a[at] === '0' && a[at + 1] === '2147483647' && samples >= 2 && samples <= MAX_SAMPLES) return true;
    }
    return false;
  };
  // The telemetry request's first parameter, the lap's key: Driver / Platform / CarTrack / Session / Lap, each a
  // datastore Key written as <Key type>|<parent>|<kind>|<id>|<name> with the parent first (0 for none). Answers
  // { strings, version, flags, objectifyType, datastoreType, ids } or null. Here, not in vrs-rpc.js: Chrome injects a
  // file once per page, so a file listed for both worlds would run in only one of them.
  var KEY_KINDS = ['Driver', 'Platform', 'CarTrack', 'Session', 'Lap'];
  var DATASTORE_ID = /^[A-Za-z0-9$_]{1,12}$/;
  var INTEGER = /^\d{1,10}$/;
  var lapKey = function (body) {
    if (!isTelemetry(body)) return null;
    var tokens = body.split('|');
    if (!INTEGER.test(tokens[0] || '') || !INTEGER.test(tokens[1] || '') || !INTEGER.test(tokens[2] || '')) return null;
    var count = Number(tokens[2]);
    var strings = tokens.slice(3, 3 + count);
    var string = function (token) {
      if (!INTEGER.test(token || '')) return null;
      var index = Number(token);
      return index >= 1 && index <= count ? strings[index - 1] : null;
    };
    var p = 3 + count;
    if (string(tokens[p + 2]) !== 'com.VirtualRacingSchool.WebApp.client.DataStoreService' || string(tokens[p + 3]) !== METHOD) return null;
    if (!INTEGER.test(tokens[p + 4] || '')) return null;
    var paramCount = Number(tokens[p + 4]);
    var firstType = string(tokens[p + 5]);
    if (!/^com\.googlecode\.objectify\.Key\/\d+$/.test(firstType || '')) return null;
    var at = p + 5 + paramCount;
    if (string(tokens[at++]) !== firstType) return null;
    var datastoreType = string(tokens[at]);
    if (!/^com\.google\.appengine\.api\.datastore\.Key\/\d+$/.test(datastoreType || '')) return null;
    // The five nested Key types, then the innermost's null parent, then each key's kind|id|name from the inside out
    for (var k = 0; k < KEY_KINDS.length; k++) if (string(tokens[at++]) !== datastoreType) return null;
    if (tokens[at++] !== '0') return null;
    var ids = {};
    for (var j = 0; j < KEY_KINDS.length; j++) {
      if (string(tokens[at]) !== KEY_KINDS[j] || !DATASTORE_ID.test(tokens[at + 1] || '') || tokens[at + 2] !== '0') return null;
      ids[KEY_KINDS[j]] = tokens[at + 1];
      at += 3;
    }
    return { strings: strings, version: tokens[0], flags: tokens[1], objectifyType: firstType, datastoreType: datastoreType, ids: ids };
  };
  // DataStoreService.getLaps(Key<Session>) (or getCarSetups, which takes the same key: seen 2026-12-11) for the
  // request's session, in exactly the shape the session page sends it (seen 2026-12-10), with the same module, strong
  // name and key types; or null
  var SESSION_METHODS = { getLaps: true, getCarSetups: true };
  var sessionRequest = function (body, method) {
    var key = lapKey(body);
    if (!key || !SESSION_METHODS[method]) return null;
    var head = [key.strings[0], key.strings[1], key.strings[2], method, key.objectifyType, key.datastoreType, 'Driver', 'Platform', 'CarTrack', 'Session'];
    return [key.version, key.flags, head.length].concat(head, [
      '1', '2', '3', '4', '1', '5', '5', '6', '6', '6', '6', '0',
      '7', key.ids.Driver, '0', '8', key.ids.Platform, '0', '9', key.ids.CarTrack, '0', '10', key.ids.Session, '0', '',
    ]).join('|');
  };
  var notify = function (url, headers, body, text) {
    captured = { url: url, headers: headers, body: body };
    window.postMessage({ source: TO_BRIDGE, type: 'captured', body: body, responseText: text }, location.origin);
  };

  proto.open = function (method, url) {
    try {
      calls.set(this, { method: String(method).toUpperCase(), url: new URL(String(url), location.href).href, headers: {} });
    } catch {
      calls.delete(this);
    }
    return originalOpen.apply(this, arguments);
  };
  proto.setRequestHeader = function (name, value) {
    var call = calls.get(this);
    if (call && KEEP_HEADERS[String(name).toLowerCase()]) call.headers[String(name)] = String(value);
    return originalSetHeader.apply(this, arguments);
  };
  proto.send = function (body) {
    var call = calls.get(this);
    if (call && call.method === 'POST' && isTelemetry(body)) {
      this.addEventListener('load', (event) => {
        var xhr = event.target;
        if (xhr.status !== 200) return;
        var text = typeof xhr.responseText === 'string' ? xhr.responseText : '';
        if (text.indexOf('//OK') === 0) notify(call.url, call.headers, body, text);
      });
    }
    return originalSend.apply(this, arguments);
  };

  // GWT calls with XMLHttpRequest; fetch too, in case a later VRS release changes that
  var originalFetch = window.fetch;
  if (typeof originalFetch === 'function') {
    window.fetch = function (input, init) {
      var result = originalFetch.apply(this, arguments);
      try {
        var body = init && init.body;
        var method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
        if (method === 'POST' && isTelemetry(body)) {
          var url = new URL(typeof input === 'string' ? input : input.url, location.href).href;
          var headers = {};
          var given = new Headers((init && init.headers) || undefined);
          given.forEach(function (value, name) {
            if (KEEP_HEADERS[name.toLowerCase()]) headers[name] = value;
          });
          result.then(function (response) {
            if (!response.ok) return;
            response.clone().text().then(function (text) {
              if (text.indexOf('//OK') === 0) notify(url, headers, body, text);
            });
          }).catch(function () {});
        }
      } catch {
        // Never get in the page's way
      }
      return result;
    };
  }

  var reply = function (id, fields) {
    var message = { source: TO_BRIDGE, type: 'fetched', id: id };
    for (var key in fields) message[key] = fields[key];
    window.postMessage(message, location.origin);
  };

  window.addEventListener('message', function (event) {
    if (event.source !== window || event.origin !== location.origin) return;
    var data = event.data;
    if (!data || data.source !== FROM_BRIDGE || (data.type !== 'fetch' && data.type !== 'fetchLaps' && data.type !== 'fetchSetups') || typeof data.id !== 'string') return;
    if (!captured) return reply(data.id, { error: 'noCapture' });
    var body;
    if (data.type === 'fetchLaps' || data.type === 'fetchSetups') {
      // getLaps or getCarSetups for the captured request's own session, built here; nothing the message says goes into it
      body = sessionRequest(captured.body, data.type === 'fetchLaps' ? 'getLaps' : 'getCarSetups');
      if (!body) return reply(data.id, { error: 'noLapKey' });
      var lapId = lapKey(captured.body).ids.Lap;
    } else {
      // Only the page's own request, with a different stretch and sample count
      if (!isTelemetry(data.body) || !onlySamplingChanged(data.body, captured.body)) return reply(data.id, { error: 'notSameRequest' });
      body = data.body;
    }

    var xhr = new XMLHttpRequest();
    originalOpen.call(xhr, 'POST', captured.url, true);
    for (var name in captured.headers) originalSetHeader.call(xhr, name, captured.headers[name]);
    xhr.timeout = REPLAY_TIMEOUT_MS;
    xhr.onload = function () {
      var answer = { status: xhr.status, text: typeof xhr.responseText === 'string' ? xhr.responseText : '' };
      // getLaps's answer lists every lap of the session: which one is the expert lap
      if (data.type === 'fetchLaps') answer.lapId = lapId;
      // The lap key's CarTrack id: iRacing's car ID times 2^32 plus its track ID (iracingIdRules.ts on the site)
      var key = lapKey(captured.body);
      if (key) answer.carTrack = key.ids.CarTrack;
      reply(data.id, answer);
    };
    xhr.onerror = function () {
      reply(data.id, { error: 'network' });
    };
    xhr.ontimeout = function () {
      reply(data.id, { error: 'timeout' });
    };
    originalSend.call(xhr, body);
  });
})();
