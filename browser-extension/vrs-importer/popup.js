// RacingCoach VRS Importer: the toolbar popup. See README.md. Shows the lap the Driving Analyzer in this tab loaded,
// offers the resolution presets, and on Import asks the tab's content script for the whole lap. Text is set with
// textContent only.
(function () {
  'use strict';
  var rpc = globalThis.RacingCoachVrsRpc;
  var $ = function (id) {
    return document.getElementById(id);
  };
  var number = new Intl.NumberFormat();
  var spacing = { overview: '10 m', standard: '5 m', detailed: '2 m', precision: '1 m', ultra: '0.5 m' };
  var labels = { overview: 'Overview', standard: 'Standard', detailed: 'Detailed', precision: 'Precision', ultra: 'Ultra' };

  var ERRORS = {
    busy: 'An import from this tab is already running.',
    noCapture: 'The page’s telemetry request is no longer known. Reload the Driving Analyzer and try again.',
    notSameRequest: 'The request didn’t match the page’s own, so it wasn’t sent.',
    badSamples: 'Pick between 2 and ' + number.format(rpc.MAX_REQUESTED_SAMPLES) + ' samples.',
    timeout: 'VRS didn’t answer within two minutes. Try fewer samples.',
    network: 'VRS couldn’t be reached. Check your connection and try again.',
    httpStatus: 'VRS refused the request. You may need to sign in to VRS again, or ask for fewer samples.',
    vrsError: 'VRS answered with an error. You may need to sign in again, or ask for fewer samples.',
    notOk: 'VRS’s answer wasn’t telemetry.',
    empty: 'VRS answered with nothing.',
    tooLarge: 'The lap is larger than RacingCoach takes (32 MB). Pick fewer samples.',
    notVrs: 'This only works on VRS’s Driving Analyzer.',
    failed: 'Something went wrong. Try again, or save the response file and upload it on RacingCoach.',
  };
  var PROBLEMS = {
    notTelemetry: 'The page hasn’t loaded a lap’s telemetry yet.',
    notGwtRpc: 'The page’s request isn’t one this version understands. Save the response file and upload it on RacingCoach instead.',
    unrecognized: 'The page’s telemetry request isn’t one this version understands. Save the response file and upload it on RacingCoach instead.',
    tooLarge: 'The page’s request was unexpectedly large, so it was left alone.',
  };

  var show = function (text, kind) {
    var box = $('message');
    box.textContent = text || '';
    box.className = 'message' + (kind ? ' ' + kind : '');
  };

  var tabId = null;
  var lapLength = null;

  var chosenSamples = function () {
    var picked = document.querySelector('input[name="preset"]:checked');
    if (!picked) return null;
    if (picked.value === 'custom') return rpc.sampleCount(null, { custom: Number($('custom-count').value) });
    return rpc.sampleCount(lapLength, picked.value);
  };

  var renderPresets = function () {
    var box = $('presets');
    box.textContent = '';
    Object.keys(rpc.RESOLUTION_PRESETS).forEach(function (preset) {
      var count = rpc.sampleCount(lapLength, preset);
      var label = document.createElement('label');
      if (!count) label.className = 'disabled';
      var radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = 'preset';
      radio.value = preset;
      radio.disabled = !count;
      radio.checked = !!count && preset === rpc.DEFAULT_PRESET;
      var name = document.createElement('span');
      name.textContent = labels[preset] + ' · ' + spacing[preset];
      var samples = document.createElement('span');
      samples.className = 'count';
      samples.textContent = count ? number.format(count) + ' samples' : '—';
      label.append(radio, name, samples);
      box.append(label);
    });
    $('custom-count').value = String(rpc.TESTED_SAMPLE_COUNT);
    $('custom-count').max = String(rpc.MAX_REQUESTED_SAMPLES);
    if (!lapLength) $('custom-radio').checked = true;
    $('tested').textContent = number.format(rpc.TESTED_SAMPLE_COUNT) + ' samples is what has been tested with VRS so far; at most ' + number.format(rpc.MAX_REQUESTED_SAMPLES) + '.';
  };

  var render = function (status) {
    if (!status.captured) {
      show(PROBLEMS[status.problem] || 'Open the expert lap in the Driving Analyzer. Once its telemetry has loaded, click this button again. If it was already open, reload the page.', status.problem ? 'warn' : '');
      return;
    }
    show('');
    $('lap').hidden = false;
    var page = new URL(status.pageUrl);
    $('lap-page').textContent = page.pathname + page.hash;
    var r = status.request;
    $('lap-request').textContent = r.fullLap
      ? 'Whole lap, ' + number.format(r.count) + ' samples'
      : number.format(r.count) + ' samples from ' + number.format(r.start) + ' to ' + number.format(r.end);
    lapLength = status.lapLengthM;
    $('lap-length').textContent = lapLength ? number.format(Math.round(lapLength)) + ' m (from VRS’s distance channel)' : 'Not known yet: show the whole lap in the Driving Analyzer, or use a custom count';
    renderPresets();
    $('import').disabled = !!status.busy;
  };

  $('import').addEventListener('click', async function () {
    var simulator = $('simulator').value;
    if (!simulator) {
      show('Choose the simulator used for this lap.', 'bad');
      $('simulator').focus();
      return;
    }
    var samples = chosenSamples();
    if (!samples) {
      show(ERRORS.badSamples, 'bad');
      return;
    }
    $('import').disabled = true;
    show('Asking VRS for the whole lap at ' + number.format(samples) + ' samples, its session conditions and its setup…');
    try {
      var result = await chrome.tabs.sendMessage(tabId, { type: 'import', samples: samples, simulator: simulator });
      if (result && result.ok && result.conditions) show('Done. RacingCoach opened in a new tab with the preview, the lap’s conditions' + (result.setup ? ' and its setup' : '') + '.', 'ok');
      else if (result && result.ok) show('Done. RacingCoach opened in a new tab with the preview. VRS didn’t give the session’s conditions, so enter them by hand.', 'ok');
      else {
        show(ERRORS[result && result.error] || ERRORS.failed, 'bad');
        $('import').disabled = false;
      }
    } catch {
      show(ERRORS.failed, 'bad');
      $('import').disabled = false;
    }
  });

  $('options').addEventListener('click', function (event) {
    event.preventDefault();
    chrome.runtime.openOptionsPage();
  });

  (async function () {
    var tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    var tab = tabs[0];
    if (!tab || !rpc.isVrsPage(tab.url || '')) {
      show('Open an expert lap in VRS’s Driving Analyzer (app.vrs.racing), signed in as usual, then click this button.');
      return;
    }
    tabId = tab.id;
    try {
      render(await chrome.tabs.sendMessage(tabId, { type: 'status' }));
    } catch {
      // The tab was open before the extension was installed or updated
      show('Reload the Driving Analyzer page so the extension can see it, then click this button again.', 'warn');
    }
  })();
})();
