// AI avatars (docs/ai-avatars.md): costs, limits and permissions, the panel's states, hearing a driver talk over the
// Coach, the session's room protocol against a stand-in room, and the routes' guards. No database, network or Runway.
// npm run test:avatars

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';

const rules = await import('../src/lib/avatars/rules.ts');
const view = await import('../src/lib/avatars/view.ts');
const { AvatarSession } = await import('../src/lib/avatars/avatarSession.ts');
const { conversationParts } = await import('../src/lib/readAloud.ts');
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const D = rules.DEFAULT_AVATAR_SETTINGS;

test('settings: bad values take the defaults, and an Admin’s slip is named rather than replaced', () => {
  assert.deepEqual(rules.parseAvatarSettings(null), D);
  const odd = rules.parseAvatarSettings({ maxConcurrent: 0, maxSessionMinutes: 31, idleSeconds: 'x', dailyLimitUsd: -1, monthlyLimitUsd: null, tiers: { Gold: 'yes' } });
  assert.deepEqual([odd.maxConcurrent, odd.maxSessionMinutes, odd.idleSeconds, odd.dailyLimitUsd, odd.monthlyLimitUsd, odd.tiers.Gold], [3, 10, 90, 10, null, true]);
  assert.deepEqual(rules.avatarSettingsProblems(D), []);
  assert.deepEqual(rules.avatarSettingsProblems({ ...D, dailyLimitUsd: -1, price: { ...D.price, intervalSeconds: 0 } }), ['dailyLimitUsd', 'price.intervalSeconds']);
});

test('cost: matches what Runway took from the balance for sessions of known length', () => {
  // 2026-12-29: 26 s and 28 s of live video took 10 credits, 24.8 s took 10, 19.5 s took 8
  for (const [seconds, credits] of [[26, 10], [28, 10], [24.8, 10], [19.5, 8], [0, 2]]) assert.equal(rules.avatarCredits(seconds, D.price), credits);
  assert.equal(rules.avatarCostUsd(60, D.price).toFixed(2), '0.22');
  assert.equal(rules.secondsFor(0.22, D.price), 60);
  assert.equal(rules.secondsFor(0.01, D.price), 0);
});

test('access: the site switch, the character’s, the configuration, then the level; Admins always', () => {
  const gold = { role: 'User', membershipLevel: 'Gold' };
  const bronze = { role: 'User', membershipLevel: 'Bronze' };
  assert.equal(rules.avatarAccess(gold, 'raceCoach', D, true), null);
  assert.equal(rules.avatarAccess(bronze, 'raceCoach', D, true), 'notIncluded');
  assert.equal(rules.avatarAccess({ ...bronze, role: 'Admin' }, 'raceCoach', D, true), null);
  assert.equal(rules.avatarAccess({ ...gold, membershipLevel: 'constructor' }, 'raceCoach', D, true), 'notIncluded');
  assert.equal(rules.avatarAccess(gold, 'raceCoach', D, false), 'notConfigured');
  assert.equal(rules.avatarAccess({ ...gold, role: 'Admin' }, 'raceCoach', { ...D, enabled: false }, true), 'off');
  assert.equal(rules.avatarAccess(gold, 'raceCoach', { ...D, characters: { raceCoach: false } }, true), 'off');
});

test('allowance: places, then the smaller budget, which also shortens a session', () => {
  const none = { open: 0, dayUsd: 0, monthUsd: 0 };
  assert.deepEqual(rules.avatarAllowance(D, none), { seconds: 600 });
  assert.deepEqual(rules.avatarAllowance(D, { ...none, open: 3 }), { refusal: 'busy' });
  assert.deepEqual(rules.avatarAllowance(D, { ...none, dayUsd: 10 }), { refusal: 'budget' });
  assert.deepEqual(rules.avatarAllowance(D, { ...none, monthUsd: 99.9 }), { refusal: 'budget' });
  const short = rules.avatarAllowance(D, { ...none, dayUsd: 9 });
  assert.ok(short.seconds < 600 && rules.avatarCostUsd(short.seconds, D.price) <= 1.0001);
  assert.deepEqual(rules.avatarAllowance({ ...D, dailyLimitUsd: null, monthlyLimitUsd: null }, { ...none, dayUsd: 1e6 }), { seconds: 600 });
});

test('the panel: every state comes from the connection or the conversation', () => {
  assert.deepEqual(['off', 'connecting', 'live', 'reconnecting', 'failed', 'refused', 'over'].map(view.linkState), ['disconnected', 'connecting', 'ready', 'reconnecting', 'error', 'error', 'disconnected']);
  assert.deepEqual(['off', 'starting', 'listening', 'thinking', 'speaking', 'interrupted'].map((t) => view.conversationState(t, false)), ['disconnected', 'connecting', 'listening', 'thinking', 'speaking', 'interrupted']);
  assert.equal(view.conversationState('listening', true), 'muted');
  assert.equal(view.conversationState('speaking', true), 'speaking');
  assert.equal(view.avatarNotice('refused', 'budget'), 'budget');
  assert.equal(view.avatarNotice('refused', 'provider'), 'unavailable');
  assert.equal(view.avatarNotice('live', null), null);
});

const chunk = (level) => Int16Array.from({ length: 1600 }, (_, i) => Math.sin(i / 5) * level * Math.SQRT2 * 32767);

test('barge-in: the driver’s voice over the Coach, not its echo, a knock or a quiet room', () => {
  const hears = (levels) => { const d = new view.BargeInDetector(); return levels.some((l) => d.push(chunk(l))); };
  assert.equal(hears(Array(50).fill(0.0005)), false);
  assert.equal(hears(Array(50).fill(0.03)), false, 'steady echo');
  assert.equal(hears([...Array(8).fill(0.002), 0.3, 0.3, ...Array(20).fill(0.002)]), false, 'a knock');
  assert.equal(hears([...Array(8).fill(0.002), 0.1, 0.1, 0.1]), true);
  assert.equal(hears([...Array(8).fill(0.02), 0.15, 0.15, 0.15]), true, 'over echo');
});

test('speech: 16-bit conversion clips, and a conversation’s first part is short', () => {
  assert.deepEqual([...view.toPcm16(new Float32Array([0, 1, -1, 2, -2]))], [0, 32767, -32768, 32767, -32768]);
  const text = 'Brake earlier here. '.repeat(60).trim();
  const parts = conversationParts(text);
  assert.ok(parts[0].length <= 180 && parts.length >= 2);
  assert.equal(parts.join(' '), text);
  assert.deepEqual(conversationParts('Brake 1.5 s later.'), ['Brake 1.5 s later.']);
  assert.deepEqual(conversationParts(' '), []);
});

// A session with a stand-in room, page elements, clock and server
function setup({ status = 200, body, connect } = {}) {
  const handlers = {}, rpc = {}, sent = [], calls = [], beacons = [];
  let now = 0;
  const element = () => ({ muted: false, volume: 1, srcObject: {}, loaded: null, addEventListener(_, fn) { this.loaded = fn; } });
  const media = { video: element(), audio: element() };
  const room = {
    disconnected: 0,
    connect: connect ?? (async () => {}),
    async disconnect() { this.disconnected++; },
    on(event, fn) { handlers[event] = fn; },
    registerRpcMethod(name, fn) { rpc[name] = fn; },
    localParticipant: {
      async streamBytes(options) { sent.push(options); return { write: async (b) => void sent.push(b.length), close: async () => void sent.push('closed') }; },
      async performRpc(options) { sent.push(options.method); return 'ok'; },
    },
  };
  const states = [];
  const session = new AvatarSession(media, () => states.push(session.link), {
    createRoom: async () => room,
    fetch: async (url, init) => {
      calls.push([url, JSON.parse(init.body)]);
      if (url !== '/api/avatars/session') return Response.json({ stop: false });
      return Response.json(body ?? { id: 'abc', connection: { url: 'wss://x', token: 't', avatarIdentity: 'avatar' }, maxSeconds: 600, idleSeconds: 90 }, { status });
    },
    beacon: (url, text) => { beacons.push([url, JSON.parse(text)]); return true; },
    now: () => now,
  });
  const live = async () => {
    await session.start('raceCoach');
    handlers.trackSubscribed({ kind: 'audio', attach: () => (media.audio.muted = false) });
    handlers.trackSubscribed({ kind: 'video', attach() {} });
    now += 7000;
    media.video.loaded();
  };
  return { session, room, handlers, rpc, sent, calls, beacons, media, states, live, tick: (ms) => (now += ms) };
}
const flush = () => new Promise((resolve) => setImmediate(resolve));
const pcm = new Int16Array(16000);

test('a session: live at its first frame, speaks, and reports once it ends', async () => {
  const s = setup();
  await s.live();
  assert.deepEqual(s.states, ['connecting', 'live']);
  assert.equal(s.media.audio.muted, true, 'quiet until it speaks');
  let started = 0;
  const said = s.session.speak(pcm, () => started++);
  await flush();
  assert.deepEqual(s.sent[0].attributes, { sample_rate: '16000', num_channels: '1' });
  assert.deepEqual(s.sent.slice(1), [32000, 'closed']);
  await s.rpc['lk.playback_started']({});
  assert.equal(s.media.audio.muted, false);
  await s.rpc['lk.playback_finished']({});
  assert.deepEqual([await said, started], [{ result: 'finished' }, 1]);
  s.session.countReply(12, 2500.4);
  s.session.stop('conversationEnded');
  s.session.stop('conversationEnded');
  await flush();
  const ends = s.calls.filter(([, b]) => b.end);
  assert.equal(ends.length, 1);
  assert.deepEqual(ends[0][1], { report: { live: true, initMs: 7000, replies: 1, interruptions: 0, lastExchangeId: 12, responseMs: [2500], errorCode: null }, end: 'conversationEnded' });
  assert.equal(s.room.disconnected, 1);
  assert.equal(s.media.video.srcObject, null);
});

test('interrupting is silent at once, and a late “finished” can’t end the next speech', async () => {
  const s = setup();
  await s.live();
  const first = s.session.speak(pcm, () => {});
  await flush();
  await s.rpc['lk.playback_started']({});
  s.session.interrupt();
  assert.equal(s.media.audio.muted, true);
  assert.ok(s.sent.includes('lk.clear_buffer'));
  assert.deepEqual(await first, { result: 'interrupted' });
  let done = false;
  const second = s.session.speak(pcm, () => {}).then((r) => { done = true; return r; });
  await flush();
  await s.rpc['lk.playback_finished']({});
  await flush();
  assert.equal(done, false);
  await s.rpc['lk.playback_started']({});
  await s.rpc['lk.playback_finished']({});
  assert.deepEqual(await second, { result: 'finished' });
  s.session.stop('user');
});

test('a character that drops out hands back how much was heard, with a reconnect possible', async () => {
  const s = setup();
  await s.live();
  const said = s.session.speak(pcm, () => {});
  await flush();
  await s.rpc['lk.playback_started']({});
  s.tick(5000);
  s.handlers.participantDisconnected({ identity: 'avatar' });
  assert.deepEqual(await said, { result: 'failed', playedSeconds: 4 });
  assert.equal(s.session.link, 'failed');
  assert.equal(s.calls.at(-1)[1].report.errorCode, 'connection');
  assert.deepEqual(await s.session.speak(pcm, () => {}), { result: 'failed', playedSeconds: 0 });
  await s.live();
  assert.equal(s.session.link, 'live');
  s.session.stop('pageClosed');
  assert.equal(s.beacons.at(-1)[1].end, 'pageClosed');
});

test('a refusal keeps its reason, and hanging up during the start still ends the session', async () => {
  const refused = setup({ status: 429, body: { reason: 'budget' } });
  await refused.session.start('raceCoach');
  assert.deepEqual([refused.session.link, refused.session.refusal], ['refused', 'budget']);
  const early = setup();
  const starting = early.session.start('raceCoach');
  early.session.stop('conversationEnded');
  await starting;
  assert.equal(early.session.link, 'off');
  assert.deepEqual(early.calls.map(([url, b]) => [url, b.end]), [['/api/avatars/session', undefined], ['/api/avatars/session/abc', 'user']]);
  const broken = setup({ connect: async () => { throw new Error('no route'); } });
  await broken.session.start('raceCoach');
  assert.equal(broken.session.link, 'failed');
  assert.equal(broken.calls.at(-1)[1].end, 'connection');
});

function files(dir) {
  return readdirSync(new URL(`../${dir}`, import.meta.url)).flatMap((name) => {
    const path = `${dir}/${name}`;
    return statSync(new URL(`../${path}`, import.meta.url)).isDirectory() ? files(path) : /\.tsx?$/.test(name) ? [path] : [];
  });
}

test('keys stay on the server: no client file reaches the provider, and no key has a public name', () => {
  for (const path of files('src')) {
    const text = read(path);
    assert.doesNotMatch(text, /NEXT_PUBLIC_(RUNWAY|LIVEKIT)/, path);
    // Types vanish when it's built
    if (/^['"]use client['"]/.test(text)) assert.doesNotMatch(text, /import (?!type)[^;]*avatars\/(provider|store)'/, path);
  }
  for (const name of ['rules', 'view', 'avatarSession']) assert.doesNotMatch(read(`src/lib/avatars/${name}.ts`), /process\.env|from '\.\/(provider|store)/);
});

test('routes: signed in, limited, size-capped, and the character’s ID never taken from a request', () => {
  const start = read('src/app/api/avatars/session/route.ts').split('export async function POST')[1];
  assert.ok(start.indexOf('getCurrentUser()') < start.indexOf('readJsonLimited'));
  assert.ok(start.indexOf("accessTo(user") < start.indexOf("aiRateLimit(request, 'aiAvatar'") && start.indexOf("aiRateLimit(request") < start.indexOf('startAvatar(user'));
  assert.doesNotMatch(start, /avatarId|characterId/);
  for (const path of files('src/app/api/avatars')) {
    assert.match(read(path), /if \(!user\) return new NextResponse\(null, \{ status: 401 \}\)/, path);
    assert.match(read(path), /readJsonLimited/, path);
  }
  const admin = read('src/app/api/admin/avatars/route.ts');
  assert.equal(admin.match(/export async function/g).length, admin.match(/notFound\(\);/g).length);
  // A session that ends any other way leaves a recording at Runway
  const provider = read('src/lib/avatars/provider.ts');
  assert.match(provider, /realtimeSessions\.delete/);
  assert.match(provider, /avatarConversations\.delete/);
  assert.doesNotMatch(provider, /personality|startScript/);
});
