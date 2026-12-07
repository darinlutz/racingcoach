// The RacingCoach Lighting Stream Deck plugin and the agent's side of it (docs/lighting/STREAM_DECK.md, The plugin):
// deck pairing and tokens; the home network API's guards; the state stream; the keys' looks and commands; the 32-key
// profile; and, end to end, the compiled plugin (as the build makes it) run by Node against a stand-in for the Stream
// Deck app (its WebSocket protocol) and a real agent API with mock controllers: pairing, keys drawn from the state,
// presses changing the lights, the dial. RC_LIGHTING_HOME points at a temporary folder.
//   npm run test:streamdeck-plugin
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

const home = mkdtempSync(join(tmpdir(), 'rc-streamdeck-'));
process.env.RC_LIGHTING_HOME = home;
after(() => rmSync(home, { recursive: true, force: true }));

const { defaultConfig } = await import('../src/lib/lighting/model.ts');
const { streamDeckLayout } = await import('../src/lib/lighting/streamDeckLayout.ts');
const { LightingRuntime } = await import('../lighting-agent/lib/runtime.ts');
const { MockProvider } = await import('../lighting-agent/lib/providers.ts');
const { startLocalApi, startLanApi, isPrivateAddress } = await import('../lighting-agent/lib/localApi.ts');
const { DeckStore, PAIRING_ATTEMPTS } = await import('../lighting-agent/lib/decks.ts');
const { deckState, rgbwHex } = await import('../lighting-agent/lib/deckState.ts');
const keys = await import('../streamdeck-plugin/src/keys.ts');
const { keyAction, profileManifest, folderLayout, folderProfileFiles, iconName } = await import('../streamdeck-plugin/src/profile.ts');
const { existsSync, readFileSync, copyFileSync } = await import('node:fs');
const { endpointFor, hostOk } = await import('../streamdeck-plugin/src/agentClient.ts');
const { compile } = await import('../streamdeck-plugin/build.mjs');

const quiet = () => {};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check, ms = 4000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > end) throw new Error('Timed out');
    await wait(20);
  }
}
const port = () => 20000 + Math.floor(Math.random() * 20000);
const listening = (server) => new Promise((r) => (server.listening ? r() : server.once('listening', r)));

function runtimeWithMocks() {
  const config = defaultConfig();
  config.zones.forEach((z, i) => {
    z.enabled = i < 3;
    z.segmentId = i;
  });
  const runtime = new LightingRuntime(config, quiet, { save: false, state: {} });
  runtime.providers.set('main', new MockProvider(config.controllers[0]));
  return runtime;
}

describe('deck pairing', () => {
  test('a code pairs once, and the token is only kept hashed', () => {
    const decks = new DeckStore(null);
    assert.equal(decks.pair('ABCD-EFGH', 'Sim PC', null).reason, 'noCode');
    const { code } = decks.startPairing();
    assert.match(code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    const paired = decks.pair(code.toLowerCase().replace('-', ' '), 'Sim PC', '192.168.1.30');
    assert.equal(paired.ok, true);
    assert.match(paired.token, /^rcdk_/);
    assert.equal(decks.pair(code, 'again', null).reason, 'noCode');
    assert.equal(decks.verify(paired.token, '192.168.1.30')?.name, 'Sim PC');
    assert.equal(decks.verify(`${paired.token.slice(0, -1)}x`, null), null);
    assert.ok(!JSON.stringify(decks.list()).includes(paired.token.slice(5)));
    assert.ok(decks.remove(paired.deck.id));
    assert.equal(decks.verify(paired.token, null), null);
  });
  test('wrong codes use it up; codes expire', () => {
    const decks = new DeckStore(null);
    const { code } = decks.startPairing(1000);
    for (let i = 0; i < PAIRING_ATTEMPTS; i++) assert.equal(decks.pair('WRONG-CODE', 'x', null, 1000).reason, 'wrong');
    assert.equal(decks.pair(code, 'x', null, 1000).reason, 'noCode');
    const late = decks.startPairing(1000);
    assert.equal(decks.pair(late.code, 'x', null, 1000 + 11 * 60_000).reason, 'expired');
  });
  test('the deck list survives a restart in decks.json', () => {
    const path = join(home, 'decks-test.json');
    const decks = new DeckStore(path);
    const paired = decks.pair(decks.startPairing().code, 'Sim PC', null);
    assert.equal(new DeckStore(path).verify(paired.token, null)?.name, 'Sim PC');
  });
});

describe('addresses', () => {
  test('home network addresses only', () => {
    for (const a of ['192.168.1.4', '10.0.0.2', '172.16.1.194', '172.31.0.1', '::ffff:192.168.0.9', '127.0.0.1', 'fe80::1', 'fd12::3']) assert.ok(isPrivateAddress(a), a);
    for (const a of ['8.8.8.8', '172.32.0.1', '::ffff:1.2.3.4', '2001:db8::1', undefined]) assert.ok(!isPrivateAddress(a), String(a));
  });
  test('the plugin finds its agent: this Mac with the local token, else the paired address', () => {
    assert.deepEqual(endpointFor({}, 'darwin', () => 'x'.repeat(43)), { base: 'http://127.0.0.1:8750', token: 'x'.repeat(43), local: true });
    assert.deepEqual(endpointFor({}, 'darwin', () => null), { problem: 'noLocalToken' });
    assert.deepEqual(endpointFor({}, 'win32'), { problem: 'notSetUp' });
    assert.deepEqual(endpointFor({ host: '192.168.1.20' }, 'win32'), { problem: 'notSetUp' });
    assert.deepEqual(endpointFor({ host: 'MacBook-Pro.local', token: 't' }, 'win32'), { base: 'http://MacBook-Pro.local:8751', token: 't', local: false });
    assert.equal(endpointFor({ host: '192.168.1.20:9000', token: 't' }, 'win32').base, 'http://192.168.1.20:9000');
    for (const bad of ['http://x', 'a b', 'x/y', '-x', '']) assert.ok(!hostOk(bad), bad);
  });
});

describe('the keys', () => {
  const runtime = runtimeWithMocks();
  const state = () => deckState(runtime, 'test');

  test('the state has what keys show, and nothing that changes with the clock', () => {
    const a = JSON.stringify(state());
    assert.equal(JSON.stringify(state()), a);
    const s = state();
    assert.equal(s.scene, 'race');
    assert.equal(s.scenes.find((x) => x.id === 'blue').color, '0000FF');
    assert.equal(s.scenes.find((x) => x.id === 'off').color, null);
    assert.equal(rgbwHex([0, 0, 0, 255]), 'FFFFFF');
    assert.ok(!a.includes('host'));
  });
  test('lit by what is in force', () => {
    assert.equal(keys.keyView('scene', { scene: 'race' }, state(), 'ok').lit, true);
    assert.equal(keys.keyView('scene', { scene: 'garage' }, state(), 'ok').lit, false);
    assert.equal(keys.keyView('mode', { mode: 'automatic' }, state(), 'ok').lit, true);
    runtime.testEvent('pitLimiter', true);
    assert.equal(keys.keyView('test', { event: 'pitLimiter' }, state(), 'ok').lit, true);
    runtime.restoreBaseline();
    runtime.setColor([255, 180, 0, 0]);
    assert.equal(keys.keyView('color', { color: 'FFB400' }, state(), 'ok').lit, true);
    assert.equal(keys.keyView('color', { color: '00FF00' }, state(), 'ok').lit, false);
    runtime.setAllOff(true);
    assert.equal(keys.keyView('power', { op: 'off' }, state(), 'ok').lit, true);
    assert.deepEqual(keys.commandFor('power', { op: 'toggle' }, state()), { path: '/all-on', body: {} });
    runtime.restoreDefaults();
    runtime.setMasterBrightness(0.5);
    assert.equal(keys.keyView('brightness', { action: 'increase' }, state(), 'ok').title, 'Brighter\n50%');
    const zone = state().zones.find((z) => !z.enabled);
    assert.equal(keys.keyView('zone', { zone: zone.id }, state(), 'ok').dim, true);
  });
  test('offline: dimmed with a red dot; the status key says why', () => {
    const view = keys.keyView('scene', { scene: 'race' }, null, 'offline');
    assert.deepEqual([view.lit, view.dim, view.alert], [false, true, true]);
    assert.equal(keys.keyView('status', {}, null, 'notSetUp').title, 'Pair with\nthe Mac');
    assert.match(keys.keyView('status', {}, state(), 'ok').title, /^Auto\n/);
  });
  test('an icon key keeps its picture: a ring when lit, a badge, a dot', () => {
    const url = 'data:image/png;base64,AAAA';
    const view = keys.keyView('brightness', { action: 'increase', icon: '08_Brighter' }, state(), 'ok');
    assert.equal(view.title, '');
    const svg = decodeURIComponent(keys.keySvg(view, url).split(',').slice(1).join(','));
    assert.match(svg, /<image /);
    assert.match(svg, /<text [^>]*>\d+%<\/text>/);
    assert.equal(keys.keyView('status', { icon: '31_Status' }, null, 'offline').dot, 'DC2626');
    assert.equal(keys.keyView('scene', { icon: '../etc/passwd' }, null, 'ok').icon, undefined);
    // No icon file: drawn plain
    assert.doesNotMatch(decodeURIComponent(keys.keySvg(view, null)), /<image /);
    assert.doesNotMatch(decodeURIComponent(keys.keySvg(view, 'data:image/png;base64,"/><script>')), /script/);
  });

  test('the picture is an SVG with only checked colors in it', () => {
    const svg = decodeURIComponent(keys.keySvg({ color: '"/><script>', lit: true, dim: false, alert: false, title: '' }).split(',')[1]);
    assert.ok(!svg.includes('script'));
    assert.match(svg, /^<svg /);
    assert.equal(keys.wrapTitle('Race engineer station'), 'Race\nengineer\nstation');
    assert.equal(keys.dialPercent(95, 3, { step: 5 }), 100);
    assert.equal(keys.dialPercent(50, -2, {}), 40);
  });
});

describe('the profile', () => {
  test('every key of the Mac layout is a plugin key, at its place', () => {
    const layout = streamDeckLayout(defaultConfig().zones);
    const manifest = profileManifest(layout, 'RacingCoach Lighting', '20GAT9901');
    assert.equal(Object.keys(manifest.Actions).length, 32);
    assert.equal(manifest.Actions['0,0'].UUID, 'app.racingcoach.lighting.mode');
    assert.deepEqual(manifest.Actions['0,1'].Settings, { scene: 'race' });
    assert.deepEqual(manifest.Actions['1,3'].Settings, { event: 'yellowFlag' });
    assert.equal(manifest.Actions['7,3'].UUID, 'app.racingcoach.lighting.page');
    for (const action of Object.values(manifest.Actions)) {
      const kind = keys.kindOf(action.UUID);
      assert.ok(kind, action.UUID);
      assert.ok(keys.commandFor(kind, action.Settings, null), action.UUID);
    }
    assert.throws(() => keyAction(['party']));
  });

  test('every key has its Lovable icon, by its number and name', () => {
    for (const key of streamDeckLayout(defaultConfig().zones)) {
      assert.ok(existsSync(new URL(`../streamdeck-plugin/icons/led/${iconName(key)}.png`, import.meta.url)), iconName(key));
    }
  });

  test('the LED Lights folder: Exit at the top left, no Room Perimeter, every other key once', () => {
    const layout = streamDeckLayout(defaultConfig().zones);
    const places = folderLayout(layout);
    assert.equal(places.length, 32);
    assert.equal(new Set(places.map((p) => `${p.col},${p.row}`)).size, 32);
    assert.deepEqual(places.find((p) => p.col === 0 && p.row === 0), { col: 0, row: 0, exit: true });
    const used = places.filter((p) => !p.exit).map((p) => p.key.args.join(' '));
    assert.equal(used.length, 31);
    assert.equal(new Set(used).size, 31);
    assert.ok(!used.includes('zone perimeter toggle'));
    // Another zone order would put another key where Room Perimeter was: refused rather than dropping the wrong key
    const zones = defaultConfig().zones;
    assert.throws(() => folderLayout(streamDeckLayout([zones[2], ...zones.slice(0, 2), ...zones.slice(3)])), /Room Perimeter/);
  });

  test('the folder profile is Stream Deck 7’s format: a folder key opening a page with Exit and the plugin keys', () => {
    const files = folderProfileFiles(streamDeckLayout(defaultConfig().zones), {
      name: 'RacingCoach LED Lights',
      deviceModel: '20GAT9901',
      pluginVersion: '1.0.0.0',
      image: (name) => Buffer.from(name),
      dials: false,
    });
    const json = (match) => JSON.parse(files.find(([path]) => match.test(path))[1]);
    const top = json(/^[0-9A-F-]{36}\.sdProfile\/manifest\.json$/);
    assert.equal(top.Version, '3.0');
    const home = top.Pages.Pages[0];
    const homePage = json(new RegExp(`Profiles/${home.toUpperCase()}/manifest.json`));
    const folderKey = homePage.Controllers[0].Actions['0,0'];
    assert.equal(folderKey.UUID, 'com.elgato.streamdeck.profile.openchild');
    const folder = json(new RegExp(`Profiles/${folderKey.Settings.ProfileUUID.toUpperCase()}/manifest.json`)).Controllers[0].Actions;
    assert.equal(folder['0,0'].UUID, 'com.elgato.streamdeck.profile.backtoparent');
    assert.equal(Object.keys(folder).length, 32);
    assert.deepEqual(folder['1,1'].Settings, { scene: 'garage', icon: '10_Garage' });
    // Every image a key names is in the file
    for (const action of [folderKey, ...Object.values(folder)]) {
      const image = action.States[0].Image;
      assert.ok(files.some(([path]) => path.endsWith(image)), image);
    }
  });
});

describe('the agent APIs', () => {
  let runtime, decks, local, lan, localPort, lanPort;
  const token = 'local-token-0123456789abcdefghijklmnopqrstuvwxyz';
  before(async () => {
    runtime = runtimeWithMocks();
    decks = new DeckStore(null);
    localPort = port();
    lanPort = localPort + 1;
    local = startLocalApi(runtime, token, 'test', localPort, { decks });
    lan = startLanApi(runtime, decks, 'test', lanPort, '127.0.0.1');
    await Promise.all([listening(local), listening(lan)]);
  });
  after(() => {
    local.close();
    lan.close();
    local.closeAllConnections();
    lan.closeAllConnections();
  });
  const at = (p, path, init = {}) => fetch(`http://127.0.0.1:${p}${path}`, init);

  test('pairing: the code comes from the Mac, the token works on the home network only for its deck', async () => {
    assert.equal((await at(lanPort, '/decks/pairing-code', { method: 'POST' })).status, 401);
    const code = await (await at(localPort, '/decks/pairing-code', { method: 'POST', headers: { Authorization: `Bearer ${token}` } })).json();
    assert.equal(code.port, 8751);
    const paired = await at(lanPort, '/pair', { method: 'POST', body: JSON.stringify({ code: code.code, name: 'Sim PC' }) });
    const { token: deckToken } = await paired.json();
    assert.match(deckToken, /^rcdk_/);
    // The local token isn't taken on the home network, and a deck can't manage decks
    assert.equal((await at(lanPort, '/state', { headers: { Authorization: `Bearer ${token}` } })).status, 401);
    assert.equal((await at(lanPort, '/state', { headers: { Authorization: `Bearer ${deckToken}` } })).status, 200);
    assert.equal((await at(localPort, '/decks', { headers: { Authorization: `Bearer ${deckToken}` } })).status, 404);
    assert.equal((await at(localPort, '/state', { headers: { Authorization: `Bearer ${deckToken}` } })).status, 200);
    // A browser is refused
    assert.equal((await at(lanPort, '/state', { headers: { Authorization: `Bearer ${deckToken}`, Origin: 'http://evil.example' } })).status, 403);
    const listed = await (await at(localPort, '/decks', { headers: { Authorization: `Bearer ${token}` } })).json();
    assert.equal(listed.decks[0].name, 'Sim PC');
    assert.equal((await at(localPort, `/decks/${listed.decks[0].id}/remove`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } })).status, 200);
    assert.equal((await at(lanPort, '/state', { headers: { Authorization: `Bearer ${deckToken}` } })).status, 401);
  });

  test('the event stream sends the state, and again when it changes', async () => {
    const response = await at(localPort, '/events', { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(response.headers.get('content-type'), 'text/event-stream');
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let text = '';
    const next = async () => {
      while (!text.includes('\n\n')) text += decoder.decode((await reader.read()).value, { stream: true });
      const [first, ...rest] = text.split('\n\n');
      text = rest.join('\n\n');
      return JSON.parse(first.split('\n').find((l) => l.startsWith('data: ')).slice(6));
    };
    assert.equal((await next()).scene, runtime.sceneId);
    runtime.activateScene('night');
    assert.equal((await next()).scene, 'night');
    await reader.cancel();
  });
});

// ---- End to end: the compiled plugin against a stand-in Stream Deck app ----

// A minimal WebSocket server (RFC 6455: the handshake, masked text frames in, plain text frames out), like Stream Deck's
function fakeStreamDeck() {
  const server = createServer();
  const received = [];
  let socket = null;
  const sendFrame = (data) => {
    const body = Buffer.from(JSON.stringify(data));
    const head = body.length < 126 ? Buffer.from([0x81, body.length]) : Buffer.from([0x81, 126, body.length >> 8, body.length & 255]);
    socket.write(Buffer.concat([head, body]));
  };
  server.on('upgrade', (req, sock) => {
    socket = sock;
    const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    let buffer = Buffer.alloc(0);
    sock.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (;;) {
        if (buffer.length < 2) return;
        let length = buffer[1] & 127;
        let offset = 2;
        if (length === 126) [length, offset] = [buffer.readUInt16BE(2), 4];
        else if (length === 127) [length, offset] = [Number(buffer.readBigUInt64BE(2)), 10];
        if (buffer.length < offset + 4 + length) return;
        const mask = buffer.subarray(offset, offset + 4);
        const payload = Buffer.from(buffer.subarray(offset + 4, offset + 4 + length).map((b, i) => b ^ mask[i % 4]));
        const opcode = buffer[0] & 15;
        buffer = buffer.subarray(offset + 4 + length);
        if (opcode === 1) received.push(JSON.parse(payload.toString('utf8')));
      }
    });
  });
  return { server, received, send: sendFrame, connected: () => socket !== null, close: () => socket?.destroy() };
}

describe('the plugin, end to end', () => {
  let runtime, decks, local, lan, lanPort, deckApp, plugin, dir;
  before(async () => {
    runtime = runtimeWithMocks();
    decks = new DeckStore(null);
    const localPort = port();
    lanPort = localPort + 1;
    local = startLocalApi(runtime, 'local-token-0123456789abcdefghijklmnopqrstuvwxyz', 'test', localPort, { decks });
    lan = startLanApi(runtime, decks, 'test', lanPort, '127.0.0.1');
    deckApp = fakeStreamDeck();
    const deckPort = port();
    deckApp.server.listen(deckPort, '127.0.0.1');
    await Promise.all([listening(local), listening(lan), listening(deckApp.server)]);

    // The plugin as the build compiles it
    dir = join(home, 'plugin', 'bin');
    mkdirSync(dir, { recursive: true });
    for (const source of ['src/plugin.ts', 'src/agentClient.ts', 'src/keys.ts', '../lighting-agent/lib/sse.ts']) {
      const path = new URL(`../streamdeck-plugin/${source}`, import.meta.url).pathname;
      writeFileSync(join(dir, `${basename(path, '.ts')}.js`), compile(path));
    }
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
    mkdirSync(join(home, 'plugin', 'imgs', 'led'), { recursive: true });
    copyFileSync(new URL('../streamdeck-plugin/icons/led/09_Race.png', import.meta.url), join(home, 'plugin', 'imgs', 'led', '09_Race.png'));
    plugin = spawn(process.execPath, [join(dir, 'plugin.js'), '-port', String(deckPort), '-pluginUUID', 'PLUGIN', '-registerEvent', 'registerPlugin', '-info', '{}'], { stdio: 'inherit' });
    await until(() => deckApp.received.some((m) => m.event === 'getGlobalSettings'));
  });
  after(() => {
    plugin?.kill();
    deckApp.close();
    deckApp.server.close();
    for (const s of [local, lan]) {
      s.close();
      s.closeAllConnections();
    }
  });
  const sent = (event, context) => deckApp.received.filter((m) => m.event === event && (!context || m.context === context));
  const lastTitle = (context) => sent('setTitle', context).at(-1)?.payload.title;
  const lastImage = (context) => decodeURIComponent(sent('setImage', context).at(-1)?.payload.image.split(',')[1] ?? '');

  test('registers, then shows Pair with the Mac until paired', async () => {
    assert.deepEqual(deckApp.received[0], { event: 'registerPlugin', uuid: 'PLUGIN' });
    deckApp.send({ event: 'didReceiveGlobalSettings', payload: { settings: {} } });
    deckApp.send({ event: 'willAppear', action: 'app.racingcoach.lighting.status', context: 'status', payload: { settings: {}, controller: 'Keypad' } });
    deckApp.send({ event: 'willAppear', action: 'app.racingcoach.lighting.scene', context: 'garage', payload: { settings: { scene: 'garage' }, controller: 'Keypad' } });
    // RC_LIGHTING_HOME has no local token, so on a Mac it's the agent that's missing
    await until(() => lastTitle('status') === (process.platform === 'darwin' ? 'Agent not\ninstalled' : 'Pair with\nthe Mac'));
  });

  test('pairs from the property inspector, then draws the keys from the agent', async () => {
    const { code } = decks.startPairing();
    deckApp.send({ event: 'propertyInspectorDidAppear', action: 'app.racingcoach.lighting.status', context: 'status' });
    deckApp.send({ event: 'sendToPlugin', action: 'app.racingcoach.lighting.status', context: 'status', payload: { event: 'pair', host: `127.0.0.1:${lanPort}`, code } });
    const saved = await until(() => sent('setGlobalSettings').at(-1));
    assert.match(saved.payload.token, /^rcdk_/);
    await until(() => sent('sendToPropertyInspector').some((m) => m.payload.event === 'paired' && m.payload.ok));
    await until(() => /^Auto\n/.test(lastTitle('status') ?? ''));
    assert.equal(lastTitle('garage'), 'F1 Garage');
    assert.ok(!lastImage('garage').includes('stroke-width="8"'), 'not lit yet');
  });

  test('a press changes the lights, and the key lights up', async () => {
    deckApp.send({ event: 'keyUp', action: 'app.racingcoach.lighting.scene', context: 'garage', payload: { settings: { scene: 'garage' } } });
    await until(() => runtime.sceneId === 'garage');
    await until(() => lastImage('garage').includes('stroke-width="8"'));
    deckApp.send({ event: 'willAppear', action: 'app.racingcoach.lighting.test', context: 'pit', payload: { settings: { event: 'pitLimiter' }, controller: 'Keypad' } });
    deckApp.send({ event: 'keyUp', action: 'app.racingcoach.lighting.test', context: 'pit', payload: { settings: { event: 'pitLimiter' } } });
    await until(() => runtime.status().eventsInForce.some((e) => e.event === 'pitLimiter'));
    await until(() => lastImage('pit').includes('stroke-width="8"'));
  });

  test('a key with a Lovable icon shows it', async () => {
    deckApp.send({ event: 'willAppear', action: 'app.racingcoach.lighting.scene', context: 'race-icon', payload: { settings: { scene: 'race', icon: '09_Race' }, controller: 'Keypad' } });
    await until(() => lastImage('race-icon').includes('data:image/png;base64,'));
    assert.equal(lastTitle('race-icon'), '');
    const expected = readFileSync(new URL('../streamdeck-plugin/icons/led/09_Race.png', import.meta.url)).toString('base64').slice(0, 40);
    assert.ok(lastImage('race-icon').includes(expected));
  });

  test('a refused press shows an alert', async () => {
    deckApp.send({ event: 'willAppear', action: 'app.racingcoach.lighting.scene', context: 'nope', payload: { settings: { scene: 'nope' }, controller: 'Keypad' } });
    deckApp.send({ event: 'keyUp', action: 'app.racingcoach.lighting.scene', context: 'nope', payload: { settings: { scene: 'nope' } } });
    await until(() => sent('showAlert', 'nope').length > 0);
  });

  test('the brightness dial turns and presses', async () => {
    runtime.setMasterBrightness(0.5);
    deckApp.send({ event: 'willAppear', action: 'app.racingcoach.lighting.brightness', context: 'dial', payload: { settings: { step: 5 }, controller: 'Encoder' } });
    await until(() => sent('setFeedback', 'dial').some((m) => m.payload.value === '50%'));
    deckApp.send({ event: 'dialRotate', action: 'app.racingcoach.lighting.brightness', context: 'dial', payload: { ticks: 2, settings: { step: 5 } } });
    await until(() => runtime.masterBrightness === 0.6);
    deckApp.send({ event: 'dialDown', action: 'app.racingcoach.lighting.brightness', context: 'dial', payload: {} });
    await until(() => runtime.allOff === true);
  });

  test('a removed deck shows Pair again', async () => {
    decks.remove(decks.list()[0].id);
    await until(() => lastTitle('status') === 'Pair\nagain', 8000);
  });
});
