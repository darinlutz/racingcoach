// The RacingCoach Lighting plugin's property inspector (docs/lighting/STREAM_DECK.md, The plugin): the selected key's
// settings, and the plugin's connection to the lighting agent (pairing a Stream Deck on another computer). Stream Deck
// calls connectElgatoStreamDeckSocket. Text from the agent (scene and zone names) only ever goes in as textContent.

let socket = null;
let uuid = '';
let action = '';
let kind = '';
let settings = {};
let info = null;
let pairMessage = null;

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, children = []) => {
  const node = document.createElement(tag);
  Object.assign(node, props);
  for (const child of children) node.append(child);
  return node;
};

function sendRaw(message) {
  if (socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
}
const save = () => sendRaw({ event: 'setSettings', context: uuid, payload: settings });
const toPlugin = (payload) => sendRaw({ event: 'sendToPlugin', action, context: uuid, payload });

function row(labelText, ...value) {
  return el('div', { className: 'row' }, [el('label', { textContent: labelText }), el('div', { className: 'value' }, value)]);
}

function select(key, options, fallback) {
  const node = el('select');
  const current = settings[key] ?? fallback;
  const known = options.some(([value]) => value === current);
  for (const [value, text] of known || current === undefined ? options : [[current, `${current} (not found)`], ...options]) {
    node.append(el('option', { value, textContent: text, selected: value === current }));
  }
  node.addEventListener('change', () => {
    settings[key] = node.value;
    save();
    render();
  });
  return node;
}

function textInput(key, placeholder) {
  const node = el('input', { type: 'text', value: settings[key] ?? '', placeholder });
  node.addEventListener('change', () => {
    settings[key] = node.value;
    save();
  });
  return node;
}

function numberInput(key, fallback, min, max) {
  const node = el('input', { type: 'number', value: settings[key] ?? fallback, min, max });
  node.addEventListener('change', () => {
    const n = Number(node.value);
    if (Number.isFinite(n)) settings[key] = Math.max(min, Math.min(max, Math.round(n)));
    save();
  });
  return node;
}

const TESTS = [
  ['pitLimiter', 'Pit limiter'],
  ['yellowFlag', 'Yellow flag'],
  ['redFlag', 'Red flag'],
  ['greenFlag', 'Green flag'],
  ['checkeredFlag', 'Checkered flag'],
];
const PRESETS = ['FFFFFF', 'FF0000', 'FFB400', 'FFD000', '00FF00', '00B4FF', '0000FF', '8000FF', 'FF00A0'];

function renderFields() {
  const box = $('fields');
  box.replaceChildren();
  const scenes = info?.scenes ?? [];
  const zones = info?.zones ?? [];
  if (kind === 'mode') {
    box.append(row('Mode', select('mode', [['automatic', 'Automatic'], ['manual', 'Manual'], ['test', 'Test'], ['disabled', 'Disabled']], 'automatic')));
  } else if (kind === 'scene') {
    const options = scenes.length ? scenes.map((s) => [s.id, s.name]) : [['race', 'Race Mode']];
    box.append(row('Scene', select('scene', options, options[0][0])));
  } else if (kind === 'zone') {
    const options = zones.length ? zones.map((z) => [z.id, z.enabled ? z.name : `${z.name} (not wired yet)`]) : [['cockpit', 'Cockpit underglow']];
    box.append(row('Zone', select('zone', options, options[0][0])));
    box.append(row('Press', select('op', [['toggle', 'Toggle on and off'], ['on', 'Turn on'], ['off', 'Turn off']], 'toggle')));
  } else if (kind === 'color') {
    const current = String(settings.color ?? 'FFFFFF').slice(0, 6);
    const picker = el('input', { type: 'color', value: `#${current}` });
    picker.addEventListener('change', () => {
      settings.color = picker.value.slice(1).toUpperCase();
      save();
    });
    const swatches = el('div', { className: 'swatches' });
    for (const hex of PRESETS) {
      const b = el('button', { title: `#${hex}` });
      b.style.background = `#${hex}`;
      b.addEventListener('click', () => {
        settings.color = hex;
        save();
        render();
      });
      swatches.append(b);
    }
    box.append(row('Color', picker, swatches));
    box.append(el('div', { className: 'note', textContent: 'Every enabled zone that isn’t protected (the pedals and the engineer’s light keep theirs). A scene key undoes it.' }));
  } else if (kind === 'brightness') {
    box.append(row('Press', select('action', [['increase', 'Brighter (+10%)'], ['decrease', 'Dimmer (−10%)'], ['set', 'Set to a level']], 'increase')));
    if (settings.action === 'set') box.append(row('Level %', numberInput('percent', 50, 0, 100)));
    box.append(row('Dial step %', numberInput('step', 5, 1, 25)));
    box.append(el('div', { className: 'note', textContent: 'On a dial: turn to change the brightness, press to turn all the lights off and on.' }));
  } else if (kind === 'power') {
    box.append(row('Press', select('op', [['off', 'All off'], ['on', 'All on'], ['toggle', 'Toggle']], 'off')));
  } else if (kind === 'test') {
    box.append(row('Event', select('event', TESTS, 'pitLimiter')));
    box.append(el('div', { className: 'note', textContent: 'Each press turns the test on or off; it ends by itself after 5 minutes. Flags show only once their rule is turned on (Lighting Control > Configuration).' }));
  } else if (kind === 'restore') {
    box.append(row('Restore', select('what', [['baseline', 'Baseline (end every test)'], ['defaults', 'Defaults (Automatic, start scene)']], 'baseline')));
  } else if (kind === 'status') {
    box.append(el('div', { className: 'note', textContent: 'Shows the mode, the scene and how many controllers are online. Press to open the lighting page.' }));
  }
  const icons = info?.icons ?? [];
  if (icons.length) {
    const options = [['', 'Plain (colored band)'], ...icons.map((name) => [name, name.replace(/^\d+_/, '').replace(/_/g, ' ')])];
    box.append(row('Icon', select('icon', options, '')));
  }
  box.append(row('Title', textInput('label', settings.icon ? 'The icon’s own label' : 'Automatic (\\n for a new line)')));
}

const LINK_TEXT = {
  ok: ['ok', 'Connected'],
  connecting: ['warn', 'Connecting…'],
  offline: ['bad', 'Can’t reach the lighting agent. Is it running, and the Mac awake?'],
  unauthorized: ['bad', 'The agent no longer accepts this Stream Deck (it was removed). Pair it again.'],
  notSetUp: ['warn', 'Not paired yet.'],
  noLocalToken: ['bad', 'The lighting agent isn’t installed on this Mac (docs/lighting/MAC_INSTALL.md).'],
};

function renderConnection() {
  const status = $('status');
  const box = $('connection');
  box.replaceChildren();
  if (!info) {
    status.className = 'status warn';
    status.textContent = 'Waiting for the plugin…';
    return;
  }
  const [tone, text] = LINK_TEXT[info.link] ?? ['warn', info.link];
  const where = info.host ? ` to ${info.agentName || info.host}` : info.platform === 'darwin' ? ' to the agent on this Mac' : '';
  status.className = `status ${tone}`;
  status.textContent = info.link === 'ok' ? `${text}${where}` : text;

  const isMac = info.platform === 'darwin';
  const host = el('input', { type: 'text', value: info.host, placeholder: isMac ? 'Empty: the agent on this Mac' : 'e.g. 192.168.1.20 or MacBook-Pro.local' });
  const code = el('input', { type: 'text', placeholder: 'e.g. K7PR-4MXT' });
  const pair = el('button', { className: 'primary', textContent: info.paired ? 'Pair again' : 'Pair' });
  pair.addEventListener('click', () => {
    pairMessage = ['warn', 'Pairing…'];
    renderConnection();
    toPlugin({ event: 'pair', host: host.value, code: code.value });
  });
  box.append(row('Mac address', host));
  box.append(row('Pairing code', code, pair));
  if (pairMessage) box.append(el('div', { className: `status ${pairMessage[0]}`, textContent: pairMessage[1] }));
  box.append(
    el('div', { className: 'note' }, [
      'On the Mac, run ',
      el('code', { textContent: 'racingcoach-lighting deck pair' }),
      isMac ? ' for a code. On the Mac that runs the agent, leave the address empty: no pairing needed.' : ' and type the address and code it prints.',
    ])
  );
  if (info.host) {
    const reset = el('button', { textContent: isMac ? 'Use the agent on this Mac' : 'Forget this pairing' });
    reset.addEventListener('click', () => {
      pairMessage = null;
      toPlugin({ event: isMac ? 'useThisMac' : 'forget' });
    });
    box.append(row('', reset));
  }
}

function render() {
  renderFields();
  renderConnection();
}

function connectElgatoStreamDeckSocket(port, inUuid, registerEvent, _info, inActionInfo) {
  uuid = inUuid;
  const actionInfo = JSON.parse(inActionInfo);
  action = actionInfo.action;
  kind = action.split('.').pop();
  settings = actionInfo.payload?.settings ?? {};
  socket = new WebSocket(`ws://127.0.0.1:${port}`);
  socket.onopen = () => {
    sendRaw({ event: registerEvent, uuid });
    toPlugin({ event: 'refresh' });
  };
  socket.onmessage = (message) => {
    const data = JSON.parse(message.data);
    if (data.event === 'didReceiveSettings') {
      settings = data.payload?.settings ?? {};
      renderFields();
    } else if (data.event === 'sendToPropertyInspector') {
      const payload = data.payload ?? {};
      if (payload.event === 'info') {
        info = payload;
        render();
      } else if (payload.event === 'paired') {
        pairMessage = [payload.ok ? 'ok' : 'bad', payload.message];
        renderConnection();
      }
    }
  };
  render();
}
window.connectElgatoStreamDeckSocket = connectElgatoStreamDeckSocket;
