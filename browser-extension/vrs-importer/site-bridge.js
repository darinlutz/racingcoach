// RacingCoach VRS Importer: the content script on RacingCoach's Admin > Expert References page. See README.md.
// It answers the page's "is the extension installed?" ping, and when the page was opened by the extension
// (?vrsImport=<id>), hands it the lap the extension holds (with the session's laps and setups, for its conditions and setup, when VRS gave them), once, by window.postMessage to this page's own origin.
// The page then previews it as if the Admin had dropped the file, and nothing is saved until they press Import.
(function () {
  'use strict';
  var FROM_PAGE = 'racingcoach-page';
  var TO_PAGE = 'racingcoach-vrs-extension';
  var version = chrome.runtime.getManifest().version;

  var post = function (message) {
    message.source = TO_PAGE;
    window.postMessage(message, location.origin);
  };

  var id = new URLSearchParams(location.search).get('vrsImport');
  var lap = null;
  if (id && /^[0-9a-f-]{36}$/.test(id)) {
    lap = chrome.runtime.sendMessage({ type: 'take', id: id }).catch(function () {
      return { ok: false, error: 'failed' };
    });
  }

  window.addEventListener('message', function (event) {
    if (event.source !== window || event.origin !== location.origin) return;
    var data = event.data;
    if (!data || data.source !== FROM_PAGE) return;
    if (data.type === 'ping') post({ type: 'pong', version: version });
    if (data.type === 'vrs-import-ready' && lap && data.id === id) {
      var pending = lap;
      // Given once: a second ready (React mounting twice in development) gets nothing more
      lap = null;
      pending.then(function (result) {
        post(result && result.ok ? { type: 'vrs-import', id: id, text: result.text, laps: result.laps || null, setups: result.setups || null, meta: result.meta } : { type: 'vrs-import', id: id, error: (result && result.error) || 'failed' });
      });
    }
  });
})();
