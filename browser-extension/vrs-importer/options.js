// RacingCoach VRS Importer: Options. Picks which RacingCoach the lap opens in: the live site or a local development
// server. Only the addresses in vrs-rpc.js's SITES, which the manifest's content script already runs on, are offered.
(function () {
  'use strict';
  var rpc = globalThis.RacingCoachVrsRpc;
  var names = { 'https://racingcoach.app': 'RacingCoach.app', 'http://localhost:3000': 'Local development (localhost:3000)' };

  (async function () {
    var stored = await chrome.storage.sync.get('site');
    var current = rpc.isSite(stored.site) ? stored.site : rpc.DEFAULT_SITE;
    var box = document.getElementById('sites');
    rpc.SITES.forEach(function (site) {
      var label = document.createElement('label');
      var radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = 'site';
      radio.value = site;
      radio.checked = site === current;
      radio.addEventListener('change', async function () {
        await chrome.storage.sync.set({ site: site });
        var message = document.getElementById('message');
        message.textContent = 'Saved.';
        message.className = 'message ok';
      });
      var name = document.createElement('span');
      name.textContent = names[site] || site;
      var url = document.createElement('span');
      url.className = 'count';
      url.textContent = site;
      label.append(radio, name, url);
      box.append(label);
    });
  })();
})();
