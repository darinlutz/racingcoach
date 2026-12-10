// RacingCoach VRS Importer: runs in the Driving Analyzer page itself (Chrome's MAIN world, from document_start, on
// https://app.vrs.racing/ only). See README.md.
//
// It does two things, nothing else:
//  1. Notices the page's own getTelemetryJsonString request and VRS's answer, and passes them to the extension's
//     content script (vrs-bridge.js) in this tab. It never reads cookies or storage, and never sends anything anywhere.
//  2. When the Admin presses Import in the extension, sends that same request again from the page, with only its last
//     three integers (start|end|count) changed. It's the page's own call, to the page's own server, so the VRS sign-in
//     stays in the browser as it always does; the request's headers stay in this page. Any other body is refused.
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
    if (!data || data.source !== FROM_BRIDGE || data.type !== 'fetch' || typeof data.id !== 'string') return;
    if (!captured) return reply(data.id, { error: 'noCapture' });
    // Only the page's own request, with a different stretch and sample count
    if (!isTelemetry(data.body) || !onlySamplingChanged(data.body, captured.body)) return reply(data.id, { error: 'notSameRequest' });

    var xhr = new XMLHttpRequest();
    originalOpen.call(xhr, 'POST', captured.url, true);
    for (var name in captured.headers) originalSetHeader.call(xhr, name, captured.headers[name]);
    xhr.timeout = REPLAY_TIMEOUT_MS;
    xhr.onload = function () {
      reply(data.id, { status: xhr.status, text: typeof xhr.responseText === 'string' ? xhr.responseText : '' });
    };
    xhr.onerror = function () {
      reply(data.id, { error: 'network' });
    };
    xhr.ontimeout = function () {
      reply(data.id, { error: 'timeout' });
    };
    originalSend.call(xhr, data.body);
  });
})();
