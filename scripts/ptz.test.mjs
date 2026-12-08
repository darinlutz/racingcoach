// The PTZ camera (docs/lighting/PTZ_CAMERA.md) without a camera: the shot model (sticky buttons, Auto's turns from
// the clock), the hub's camera events and snapshot, ptz.json's checks, the VISCA packets, the camera against stand-in
// cameras on this computer (VISCA over IP, plain VISCA over UDP and TCP, HTTP), and the agent's controller following
// the site's state (Auto's turns, test commands that expired, failures). RC_LIGHTING_HOME points at a temporary
// folder, so nothing touches a real installation.
//   npm run test:ptz
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { createSocket } from 'node:dgram';
import { mkdtempSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createTcpServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = mkdtempSync(join(tmpdir(), 'rc-ptz-'));
process.env.RC_LIGHTING_HOME = home;
after(() => rmSync(home, { recursive: true, force: true }));

const model = await import('../src/lib/ptz/cameraModel.ts');
const hub = await import('../src/lib/lighting/hub.ts');
const { parseAgentStatus } = await import('../src/lib/lighting/agentStatus.ts');
const ptz = await import('../lighting-agent/lib/ptz.ts');
const { LightingRuntime } = await import('../lighting-agent/lib/runtime.ts');
const { defaultConfig } = await import('../src/lib/lighting/model.ts');

const quiet = () => {};
const MIN = 60_000;

describe('shot model', () => {
  test('defaults to Sim, presets 1-3', () => {
    const state = model.defaultCameraState(1000);
    assert.equal(state.selection, 'sim');
    assert.equal(model.shotAt(state, 999_999), 'sim');
    assert.deepEqual(model.SHOT_PRESETS, { sim: 1, driver: 2, wheel: 3 });
    assert.equal(model.nextSwitchAt(state, 5000), null);
  });

  test('buttons are sticky: pressing the active one changes nothing', () => {
    const state = model.defaultCameraState(0);
    assert.equal(model.selectCamera(state, 'sim', 50), state);
    const driver = model.selectCamera(state, 'driver', 50);
    assert.equal(model.shotAt(driver, 10 * MIN), 'driver');
  });

  test('Auto starts on the next shot at once, then moves on every minute', () => {
    const t0 = 1_000_000;
    const auto = model.selectCamera(model.defaultCameraState(0), 'auto', t0);
    assert.equal(auto.autoStart, 'driver');
    assert.equal(model.shotAt(auto, t0), 'driver');
    assert.equal(model.shotAt(auto, t0 + MIN - 1), 'driver');
    assert.equal(model.shotAt(auto, t0 + MIN), 'wheel');
    assert.equal(model.shotAt(auto, t0 + 2 * MIN), 'sim');
    assert.equal(model.shotAt(auto, t0 + 3 * MIN), 'driver');
    assert.equal(model.nextSwitchAt(auto, t0 + 10_000), t0 + MIN);
    // From Wheel, Auto starts on Sim
    const fromWheel = model.selectCamera(model.selectCamera(model.defaultCameraState(0), 'wheel', 5), 'auto', t0);
    assert.equal(model.shotAt(fromWheel, t0), 'sim');
    // Leaving Auto for a button: that shot
    assert.equal(model.shotAt(model.selectCamera(auto, 'sim', t0 + 90_000), t0 + 5 * MIN), 'sim');
  });

  test('parses states and commands, refusing anything else', () => {
    assert.ok(model.parseCameraState(model.defaultCameraState(5)));
    assert.equal(model.parseCameraState({ selection: 'pan', autoStart: 'sim', startedAtMs: 1, holdMs: MIN }), null);
    assert.equal(model.parseCameraState({ selection: 'auto', autoStart: 'sim', startedAtMs: 1, holdMs: 10 }), null);
    assert.deepEqual(model.parseCameraCommand({ action: 'recall', preset: 4 }), { action: 'recall', preset: 4 });
    assert.deepEqual(model.parseCameraCommand({ action: 'home', preset: 'x' }), { action: 'home' });
    assert.equal(model.parseCameraCommand({ action: 'recall', preset: 0 }), null);
    assert.equal(model.parseCameraCommand({ action: 'store', preset: 10 }), null);
    assert.equal(model.parseCameraCommand({ action: 'reboot' }), null);
  });
});

describe('hub', () => {
  test('camera changes and commands go on the stream as control events, and the snapshot has the state', () => {
    hub.resetLightingHubForTests();
    const events = [];
    const off = hub.subscribeLighting(7, (e) => events.push(e));
    assert.equal(hub.lightingSnapshot(7).camera.selection, 'sim');
    const auto = model.selectCamera(hub.cameraState(7), 'auto', 1000);
    hub.setCameraState(7, auto, 1000);
    hub.emitCameraCommand(7, { action: 'recall', preset: 5 }, 2000);
    off();
    assert.deepEqual(events.map((e) => [e.eventType, e.source]), [['camera.changed', 'control'], ['camera.command', 'control']]);
    assert.equal(events[0].data.selection, 'auto');
    assert.equal(events[1].data.expiresAtMs, 2000 + hub.CAMERA_COMMAND_TTL_MS);
    assert.equal(hub.lightingSnapshot(7).camera.selection, 'auto');
  });

  test('the heartbeat keeps the camera report, never anything else', () => {
    const status = parseAgentStatus({ camera: { configured: true, protocol: 'visca-ip', reachable: true, shot: 'wheel', preset: 3, host: '192.168.1.60', lastError: null } });
    assert.equal(status.camera.shot, 'wheel');
    assert.equal(status.camera.preset, 3);
    assert.equal('host' in status.camera, false);
    assert.equal(parseAgentStatus({}).camera, null);
  });
});

describe('ptz.json', () => {
  test('defaults per protocol and refusals', () => {
    assert.equal(ptz.parsePtzConfig(null).config, null);
    assert.equal(ptz.parsePtzConfig({ enabled: false, protocol: 'http', host: 'x' }).config, null);
    assert.equal(ptz.parsePtzConfig({ protocol: 'visca-ip', host: '192.168.1.60' }).config.port, 52381);
    assert.equal(ptz.parsePtzConfig({ protocol: 'visca-udp', host: '192.168.1.60' }).config.port, 1259);
    assert.equal(ptz.parsePtzConfig({ protocol: 'visca-tcp', host: '192.168.1.60' }).config.port, 5678);
    const http = ptz.parsePtzConfig({ protocol: 'http', host: 'cam.local' }).config;
    assert.match(http.http.recall, /poscall&\{preset\}/);
    assert.ok(ptz.parsePtzConfig({ protocol: 'onvif', host: 'x' }).error);
    assert.ok(ptz.parsePtzConfig({ protocol: 'http', host: 'http://x/y' }).error);
    assert.ok(ptz.parsePtzConfig({ protocol: 'http', host: 'x', presetOffset: 5 }).error);
    assert.deepEqual(ptz.parsePtzConfig({ protocol: 'http', host: 'x' }).config.presets, { sim: 1, driver: 2, wheel: 3 });
    assert.deepEqual(ptz.parsePtzConfig({ protocol: 'http', host: 'x', presets: { sim: 4, driver: 1 } }).config.presets, { sim: 4, driver: 1, wheel: 3 });
    assert.ok(ptz.parsePtzConfig({ protocol: 'http', host: 'x', presets: { pedals: 3 } }).error);
    assert.ok(ptz.parsePtzConfig({ protocol: 'http', host: 'x', presets: { toString: 3 } }).error);
    assert.ok(ptz.parsePtzConfig({ protocol: 'http', host: 'x', presets: { sim: 0 } }).error);
    assert.ok(ptz.parsePtzConfig({ protocol: 'http', host: 'x', presets: { sim: '4' } }).error);
    assert.ok(ptz.parsePtzConfig({ protocol: 'http', host: 'x', presets: [4, 1, 2] }).error);
  });
});

describe('VISCA', () => {
  test('commands and packets', () => {
    assert.deepEqual(ptz.viscaPayload({ action: 'recall', preset: 2 }), [0x81, 0x01, 0x04, 0x3f, 0x02, 0x02, 0xff]);
    assert.deepEqual(ptz.viscaPayload({ action: 'store', preset: 3 }, -1), [0x81, 0x01, 0x04, 0x3f, 0x01, 0x02, 0xff]);
    assert.deepEqual(ptz.viscaPayload({ action: 'home' }), [0x81, 0x01, 0x06, 0x04, 0xff]);
    assert.deepEqual([...ptz.viscaOverIp([0x81, 0xff], 0x90)], [0x01, 0x00, 0x00, 0x02, 0x00, 0x00, 0x00, 0x90, 0x81, 0xff]);
    assert.equal(ptz.viscaReply(Uint8Array.from([0x90, 0x41, 0xff])), 'ack');
    assert.equal(ptz.viscaReply(Uint8Array.from([0x90, 0x41, 0xff, 0x90, 0x51, 0xff])), 'done');
    assert.equal(ptz.viscaReply(Uint8Array.from([0x90, 0x61, 0x41, 0xff])), 'error');
    assert.equal(ptz.viscaReply(Uint8Array.from([0x90, 0x90])), null);
  });
});

// A stand-in VISCA camera: records each command's payload and answers ACK then completion (or an error)
function udpCamera(overIp, refuse = false) {
  const socket = createSocket('udp4');
  const received = [];
  socket.on('message', (message, from) => {
    if (overIp && message[0] === 0x02) return socket.send(Buffer.from([0x02, 0x01, 0, 1, 0, 0, 0, 0, 0x01]), from.port, from.address);
    const payload = overIp ? message.subarray(8) : message;
    received.push([...payload]);
    const reply = refuse ? [0x90, 0x61, 0x41, 0xff] : [0x90, 0x41, 0xff];
    const packet = overIp ? Buffer.concat([Buffer.from([0x01, 0x11, 0, reply.length, 0, 0, 0, 1]), Buffer.from(reply)]) : Buffer.from(reply);
    socket.send(packet, from.port, from.address);
  });
  return new Promise((resolve) => socket.bind(0, '127.0.0.1', () => resolve({ port: socket.address().port, received, close: () => socket.close() })));
}

const config = (protocol, port, extra = {}) => ptz.parsePtzConfig({ protocol, host: '127.0.0.1', port, timeoutMs: 800, ...extra }).config;

describe('camera', () => {
  test('VISCA over IP: recall reaches the camera with its header', async () => {
    const cam = await udpCamera(true);
    try {
      await new ptz.PtzCamera(config('visca-ip', cam.port)).send({ action: 'recall', preset: 2 });
      assert.deepEqual(cam.received, [[0x81, 0x01, 0x04, 0x3f, 0x02, 0x02, 0xff]]);
    } finally {
      cam.close();
    }
  });

  test('plain VISCA over UDP, and a refusal is an error', async () => {
    const cam = await udpCamera(false);
    const refusing = await udpCamera(false, true);
    try {
      await new ptz.PtzCamera(config('visca-udp', cam.port)).send({ action: 'home' });
      assert.deepEqual(cam.received, [[0x81, 0x01, 0x06, 0x04, 0xff]]);
      await assert.rejects(new ptz.PtzCamera(config('visca-udp', refusing.port)).send({ action: 'recall', preset: 1 }), /not executable/);
    } finally {
      cam.close();
      refusing.close();
    }
  });

  test('VISCA over TCP', async () => {
    const received = [];
    const server = createTcpServer((socket) => socket.on('data', (data) => {
      received.push([...data]);
      socket.write(Buffer.from([0x90, 0x41, 0xff, 0x90, 0x51, 0xff]));
    }));
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      await new ptz.PtzCamera(config('visca-tcp', server.address().port)).send({ action: 'store', preset: 3 });
      assert.deepEqual(received, [[0x81, 0x01, 0x04, 0x3f, 0x01, 0x03, 0xff]]);
    } finally {
      server.close();
    }
  });

  test('HTTP: the URL with the preset, basic auth when asked for, and a 401 explained', async () => {
    const seen = [];
    const server = createHttpServer((req, res) => {
      seen.push({ url: req.url, auth: req.headers.authorization });
      const ok = req.headers.authorization === `Basic ${Buffer.from('admin:pw').toString('base64')}` && !req.url.includes('poscall&9');
      if (!ok) res.setHeader('WWW-Authenticate', 'Basic realm="camera"');
      res.statusCode = ok ? 200 : 401;
      res.end('ok');
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const camera = new ptz.PtzCamera(config('http', server.address().port, { http: { username: 'admin', password: 'pw' } }));
      await camera.send({ action: 'recall', preset: 2 });
      assert.equal(seen[0].url, '/cgi-bin/ptzctrl.cgi?ptzcmd&poscall&2');
      assert.equal(seen[0].auth, undefined, 'no password before the camera asks');
      assert.equal(seen[1].auth, `Basic ${Buffer.from('admin:pw').toString('base64')}`);
      await assert.rejects(camera.send({ action: 'recall', preset: 9 }), /401/);
    } finally {
      server.close();
    }
  });

  test('HTTP: Digest login (SHA-256 and MD5, qop auth), as newer PTZOptics firmware asks', async () => {
    for (const algorithm of ['SHA-256', 'MD5']) {
      const hash = (t) => createHash(algorithm === 'MD5' ? 'md5' : 'sha256').update(t).digest('hex');
      const nonce = 'abc123';
      let accepted = 0;
      const server = createHttpServer((req, res) => {
        const auth = req.headers.authorization ?? '';
        const p = Object.fromEntries([...auth.matchAll(/(\w+)=(?:"([^"]*)"|([^\s,]+))/g)].map((m) => [m[1], m[2] ?? m[3]]));
        const expected = auth.startsWith('Digest ') && hash(`${hash(`admin:cam:pw`)}:${nonce}:${p.nc}:${p.cnonce}:auth:${hash(`GET:${p.uri}`)}`);
        if (expected && p.response === expected && p.uri === req.url && p.opaque === 'op') {
          accepted++;
          res.statusCode = 200;
        } else {
          res.setHeader('WWW-Authenticate', `Digest realm="cam", charset="UTF-8", algorithm="${algorithm}", nonce="${nonce}", qop="auth", opaque="op"`);
          res.statusCode = 401;
        }
        res.end('ok');
      });
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      try {
        await new ptz.PtzCamera(config('http', server.address().port, { http: { username: 'admin', password: 'pw' } })).send({ action: 'recall', preset: 4 });
        assert.equal(accepted, 1, algorithm);
        await assert.rejects(new ptz.PtzCamera(config('http', server.address().port, { http: { username: 'admin', password: 'wrong' } })).send({ action: 'home' }), /401/);
      } finally {
        server.close();
      }
    }
  });

  test('no answer is an error, not a hang', async () => {
    const silent = createSocket('udp4');
    await new Promise((resolve) => silent.bind(0, '127.0.0.1', resolve));
    try {
      await assert.rejects(new ptz.PtzCamera(config('visca-udp', silent.address().port, { timeoutMs: 300 })).send({ action: 'home' }), /No answer/);
    } finally {
      silent.close();
    }
  });
});

// A camera that records what it was sent
function fakeCamera(fail = false) {
  const sent = [];
  return { sent, config: { protocol: 'visca-ip' }, send: async (command) => {
    sent.push(command);
    if (fail) throw new Error('Camera not reachable');
    return 5;
  } };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

describe('controller', () => {
  test('a snapshot moves the camera only when the shot differs; a press always sends it', async () => {
    const camera = fakeCamera();
    const controller = new ptz.PtzController(camera, quiet, () => 0);
    try {
      controller.applyState(model.defaultCameraState(Date.now()));
      await settle();
      controller.applyState(model.defaultCameraState(Date.now()));
      await settle();
      assert.deepEqual(camera.sent, [{ action: 'recall', preset: 1 }]);
      controller.onChanged(model.defaultCameraState(Date.now()));
      await settle();
      assert.equal(camera.sent.length, 2);
      assert.equal(controller.report().shot, 'sim');
      assert.equal(controller.report().reachable, true);
    } finally {
      controller.stop();
    }
  });

  test("ptz.json's presets decide which preset each shot recalls", async () => {
    const camera = fakeCamera();
    camera.config.presets = { sim: 4, driver: 1, wheel: 2 };
    const controller = new ptz.PtzController(camera, quiet, () => 0);
    try {
      controller.onChanged(model.defaultCameraState(Date.now()));
      await settle();
      controller.onChanged(model.selectCamera(model.defaultCameraState(0), 'wheel', Date.now()));
      await settle();
      assert.deepEqual(camera.sent, [{ action: 'recall', preset: 4 }, { action: 'recall', preset: 2 }]);
      assert.equal(controller.report().preset, 2);
    } finally {
      controller.stop();
    }
  });

  test('Auto: the camera follows the turns on the server clock', async () => {
    const camera = fakeCamera();
    // Auto started on Driver just under a minute ago, so it turns to Wheel within 100 ms
    const controller = new ptz.PtzController(camera, quiet, () => 0);
    try {
      const startedAtMs = Date.now() - (MIN - 80);
      controller.onChanged({ selection: 'auto', autoStart: 'driver', startedAtMs, holdMs: MIN });
      await settle();
      assert.deepEqual(camera.sent, [{ action: 'recall', preset: 2 }]);
      await new Promise((resolve) => setTimeout(resolve, 250));
      assert.deepEqual(camera.sent.at(-1), { action: 'recall', preset: 3 });
      assert.equal(controller.report().shot, 'wheel');
    } finally {
      controller.stop();
    }
  });

  test('test commands: sent, or skipped when they expired', async () => {
    const camera = fakeCamera();
    const controller = new ptz.PtzController(camera, quiet, () => 0);
    try {
      controller.onCommand({ action: 'recall', preset: 7 }, Date.now() + 5000);
      controller.onCommand({ action: 'home' }, Date.now() - 1);
      await settle();
      assert.deepEqual(camera.sent, [{ action: 'recall', preset: 7 }]);
      assert.equal(controller.report().preset, 7);
    } finally {
      controller.stop();
    }
  });

  test('a failure is reported, and no camera set up says so', async () => {
    const failing = new ptz.PtzController(fakeCamera(true), quiet, () => 0);
    const none = new ptz.PtzController(null, quiet, () => 0);
    try {
      failing.onChanged(model.defaultCameraState(Date.now()));
      none.onChanged(model.defaultCameraState(Date.now()));
      await settle();
      assert.equal(failing.report().reachable, false);
      assert.match(failing.report().lastError, /not reachable/);
      assert.equal(none.report().configured, false);
      assert.match(none.report().lastError, /ptz\.json/);
    } finally {
      failing.stop();
      none.stop();
    }
  });

  test('the runtime hands camera events to the controller and leaves the lights and telemetry alone', async () => {
    const runtime = new LightingRuntime(defaultConfig(), quiet, { save: false });
    const camera = fakeCamera();
    runtime.camera = new ptz.PtzController(camera, quiet, () => runtime.serverClockOffsetMs());
    try {
      hub.resetLightingHubForTests();
      const events = [];
      const off = hub.subscribeLighting(9, (e) => events.push(e));
      runtime.onSnapshot(hub.lightingSnapshot(9));
      hub.setCameraState(9, model.selectCamera(hub.cameraState(9), 'wheel', Date.now()));
      hub.emitCameraCommand(9, { action: 'store', preset: 4 });
      off();
      for (const event of events) assert.equal(runtime.onEvent(event), true);
      await settle();
      assert.deepEqual(camera.sent, [{ action: 'recall', preset: 1 }, { action: 'recall', preset: 3 }, { action: 'store', preset: 4 }]);
      assert.equal(runtime.liveFresh(), false);
      assert.equal(runtime.siteReport('test').camera.shot, 'wheel');
    } finally {
      runtime.camera.stop();
    }
  });
});
