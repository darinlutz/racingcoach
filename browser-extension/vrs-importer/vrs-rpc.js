// RacingCoach VRS Importer: the pure helpers the extension's scripts share (no Chrome APIs, no network, no DOM), also
// loaded by scripts/expert-references.test.mjs. See README.md and docs/expert-references.md (Browser-assisted import).
//
// What's known about VRS's Driving Analyzer (docs/expert-references.md, "Confirmed VRS findings"): it asks
// com.VirtualRacingSchool.WebApp.client.DataStoreService.getTelemetryJsonString over GWT RPC, whose request body is
// pipe-separated tokens with three int parameters, start|end|count: the stretch of the lap (from, to) and the number
// of samples, followed by the Set of channels asked for (samplingTokens). 0|2147483647|N is the whole lap at N samples.
// On Import (and only then) the extension sends two requests: that request with only those three tokens changed, and
// getLaps for the same session, which vrs-hook.js builds itself (sessionRequest there), whose answer carries the
// session's weather. VRS approved both for the site owner's use (2026-12-10).
(function (root) {
  'use strict';

  var METHOD = 'getTelemetryJsonString';
  // Java's Integer.MAX_VALUE: VRS's "to the end of the lap"
  var FULL_LAP_END = 2147483647;
  // The same presets and ceiling as the website (src/lib/expertReferences/providers.ts; the tests check they agree)
  var RESOLUTION_PRESETS = { overview: 10, standard: 5, detailed: 2, precision: 1, ultra: 0.5 };
  var DEFAULT_PRESET = 'precision';
  var TESTED_SAMPLE_COUNT = 4000;
  var MAX_REQUESTED_SAMPLES = 20000;
  // The website takes files up to 32 MB (VRS_LIMITS.maxFileBytes)
  var MAX_RESPONSE_CHARS = 32 * 1024 * 1024;
  var MAX_REQUEST_CHARS = 1024 * 1024;
  var VRS_HOST = 'app.vrs.racing';
  // Where the lap may be handed over: the live site and a local development server, nothing else
  var SITES = ['https://racingcoach.app', 'http://localhost:3000'];
  var DEFAULT_SITE = SITES[0];

  var INTEGER = /^\d{1,10}$/;

  // The request's tokens, and where its three sampling integers (start|end|count) are, or null. A GWT RPC body is
  // version|flags|N|<N strings>|moduleBase|strongName|service|method|paramCount|<paramCount types>|<values>|, every
  // reference a 1-based index into the strings. VRS's Driving Analyzer (seen 2026-12-10) sends
  // getTelemetryJsonString(Key, Key, int, int, int, Set<String>): the integers are followed by the channels' Set, written
  // as <set type>|<size>|<String type>|<string>|..., so they're found from the declared types, never by guessing.
  function samplingTokens(body) {
    var tokens = body.split('|');
    var end = tokens.length;
    while (end > 0 && tokens[end - 1] === '') end--;
    if (!INTEGER.test(tokens[2] || '')) return null;
    var count = Number(tokens[2]);
    var strings = tokens.slice(3, 3 + count);
    var string = function (token) {
      if (!INTEGER.test(token || '')) return null;
      var index = Number(token);
      return index >= 1 && index <= count ? strings[index - 1] : null;
    };
    var p = 3 + count;
    if (string(tokens[p + 3]) !== METHOD || !INTEGER.test(tokens[p + 4] || '')) return null;
    var paramCount = Number(tokens[p + 4]);
    var types = [];
    for (var t = 0; t < paramCount; t++) types.push(string(tokens[p + 5 + t]));
    var valuesFrom = p + 5 + paramCount;
    if (valuesFrom > end) return null;
    // Exactly one run of three int parameters
    var run = -1;
    for (var k = 0; k + 2 < types.length; k++) {
      if (types[k] === 'I' && types[k + 1] === 'I' && types[k + 2] === 'I') {
        if (run >= 0) return null;
        run = k;
      }
    }
    if (run < 0) return null;
    var after = types.slice(run + 3);
    var at;
    if (after.length === 0) {
      at = end - 3;
    } else if (after.length === 1 && /^java\.util\.(Set|HashSet|List|ArrayList|Collection)\b/.test(after[0] || '')) {
      // The trailing collection of strings: <collection type>|<size>|(<String type>|<string>)×size, ending the body
      at = -1;
      for (var s = end - 2; s >= valuesFrom + 3; s--) {
        if (!/^java\.util\./.test(string(tokens[s]) || '') || !INTEGER.test(tokens[s + 1] || '')) continue;
        var size = Number(tokens[s + 1]);
        if (s + 2 + 2 * size !== end) continue;
        var good = true;
        for (var e = 0; e < size && good; e++) {
          good = /^java\.lang\.String\//.test(string(tokens[s + 2 + 2 * e]) || '') && string(tokens[s + 3 + 2 * e]) !== null;
        }
        if (good) {
          at = s - 3;
          break;
        }
      }
      if (at < 0) return null;
    } else {
      return null;
    }
    if (at < valuesFrom) return null;
    for (var i = at; i < at + 3; i++) if (!INTEGER.test(tokens[i])) return null;
    return { tokens: tokens, at: at };
  }

  // The page's own telemetry request: { ok, version, start, end, count } or { ok: false, reason }
  function telemetryRequest(body) {
    if (typeof body !== 'string' || !body) return { ok: false, reason: 'empty' };
    if (body.length > MAX_REQUEST_CHARS) return { ok: false, reason: 'tooLarge' };
    var tokens = body.split('|');
    if (!INTEGER.test(tokens[0])) return { ok: false, reason: 'notGwtRpc' };
    if (tokens.indexOf(METHOD) < 0) return { ok: false, reason: 'notTelemetry' };
    var found = samplingTokens(body);
    if (!found) return { ok: false, reason: 'unrecognized' };
    var start = Number(found.tokens[found.at]);
    var end = Number(found.tokens[found.at + 1]);
    var count = Number(found.tokens[found.at + 2]);
    if (!(start <= end) || count < 1 || count > 1000000) return { ok: false, reason: 'unrecognized' };
    return { ok: true, version: Number(tokens[0]), start: start, end: end, count: count, fullLap: start === 0 && end >= FULL_LAP_END };
  }

  // The same request for the whole lap at `samples` samples; null when it can't be done safely
  function withSampling(body, samples) {
    if (!telemetryRequest(body).ok) return null;
    if (!Number.isInteger(samples) || samples < 2 || samples > MAX_REQUESTED_SAMPLES) return null;
    var found = samplingTokens(body);
    var tokens = found.tokens.slice();
    tokens[found.at] = '0';
    tokens[found.at + 1] = String(FULL_LAP_END);
    tokens[found.at + 2] = String(samples);
    return tokens.join('|');
  }

  // Everything but the three sampling integers: two requests are for the same lap when this is the same
  function requestHead(body) {
    var found = typeof body === 'string' ? samplingTokens(body) : null;
    return found ? found.tokens.slice(0, found.at).concat(['*', '*', '*'], found.tokens.slice(found.at + 3)).join('|') : null;
  }

  // getLaps's answer is about 13 KB for a 16-lap session; far more than any session needs
  var MAX_LAPS_RESPONSE_CHARS = 2 * 1024 * 1024;

  // Math.ceil(lap length / spacing) + 1, or a custom count, never past the ceiling (as requestedSampleCount does)
  function sampleCount(lapLengthM, preset) {
    if (preset && typeof preset === 'object') {
      var custom = Math.round(Number(preset.custom));
      return Number.isFinite(custom) && custom >= 2 ? Math.min(custom, MAX_REQUESTED_SAMPLES) : null;
    }
    if (!(lapLengthM > 0) || !RESOLUTION_PRESETS[preset]) return null;
    return Math.min(Math.ceil(lapLengthM / RESOLUTION_PRESETS[preset]) + 1, MAX_REQUESTED_SAMPLES);
  }

  // The lap's length from a whole-lap response: the largest last value of an "offset" array (meters), escaped as the
  // GWT response carries it or not. Only read without parsing; the website decodes and checks the file properly.
  function lapLengthFromResponse(text) {
    if (typeof text !== 'string') return null;
    var best = null;
    var markers = ['\\"offset\\":[', '"offset":['];
    for (var m = 0; m < markers.length; m++) {
      var from = 0;
      for (;;) {
        var at = text.indexOf(markers[m], from);
        if (at < 0) break;
        var open = at + markers[m].length;
        var close = text.indexOf(']', open);
        if (close < 0) break;
        var inner = text.slice(open, close);
        var comma = inner.lastIndexOf(',');
        var last = Number(inner.slice(comma + 1));
        if (Number.isFinite(last) && last > 0 && (best === null || last > best)) best = last;
        from = close;
      }
    }
    return best;
  }

  // What VRS answered: { ok } or { ok: false, reason }. "//OK" is a successful GWT call, "//EX" an exception.
  function checkResponse(text) {
    if (typeof text !== 'string' || !text) return { ok: false, reason: 'empty' };
    if (text.length > MAX_RESPONSE_CHARS) return { ok: false, reason: 'tooLarge' };
    if (text.indexOf('//EX') === 0) return { ok: false, reason: 'vrsError' };
    if (text.indexOf('//OK') !== 0) return { ok: false, reason: 'notOk' };
    return { ok: true };
  }

  function isVrsPage(url) {
    try {
      var u = new URL(url);
      // The Driving Analyzer is https://app.vrs.racing/#/DrivingAnalyzer/...: routed by the fragment, at the site's root
      return u.protocol === 'https:' && u.hostname === VRS_HOST;
    } catch {
      return false;
    }
  }

  function isSite(origin) {
    return SITES.indexOf(origin) >= 0;
  }

  function importUrl(site, id) {
    var base = isSite(site) ? site : DEFAULT_SITE;
    return base + '/admin/expert-references?tab=import&vrsImport=' + encodeURIComponent(id);
  }

  function fileName(samples, when) {
    var d = when && typeof when.getFullYear === 'function' ? when : new Date();
    var pad = function (n) { return (n < 10 ? '0' : '') + n; };
    var stamp = d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds());
    return 'vrs-telemetry-' + samples + '-samples-' + stamp + '.txt';
  }

  var api = {
    METHOD: METHOD,
    FULL_LAP_END: FULL_LAP_END,
    RESOLUTION_PRESETS: RESOLUTION_PRESETS,
    DEFAULT_PRESET: DEFAULT_PRESET,
    TESTED_SAMPLE_COUNT: TESTED_SAMPLE_COUNT,
    MAX_REQUESTED_SAMPLES: MAX_REQUESTED_SAMPLES,
    MAX_RESPONSE_CHARS: MAX_RESPONSE_CHARS,
    SITES: SITES,
    DEFAULT_SITE: DEFAULT_SITE,
    telemetryRequest: telemetryRequest,
    withSampling: withSampling,
    requestHead: requestHead,
    MAX_LAPS_RESPONSE_CHARS: MAX_LAPS_RESPONSE_CHARS,
    sampleCount: sampleCount,
    lapLengthFromResponse: lapLengthFromResponse,
    checkResponse: checkResponse,
    isVrsPage: isVrsPage,
    isSite: isSite,
    importUrl: importUrl,
    fileName: fileName,
  };
  root.RacingCoachVrsRpc = Object.freeze(api);
})(typeof globalThis !== 'undefined' ? globalThis : this);
