// AI Race Director's races against a real database: npm run test:race-director
//
//   createdb -h 127.0.0.1 rc_racedirector_test
//   RACE_DIRECTOR_TEST_DATABASE_URL=postgres://127.0.0.1:5432/rc_racedirector_test npm run test:race-director
// Skipped without it. It drops and recreates the racingcoach schema, so it refuses any database not on this computer.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { register } from 'node:module';
import { gzipSync } from 'node:zlib';
import pg from 'pg';
import { contextOf, simulate } from './lib/simulatedRace.mjs';

const url = process.env.RACE_DIRECTOR_TEST_DATABASE_URL;
const local = url && ['localhost', '127.0.0.1', '::1', '[::1]'].includes(new URL(url).hostname);
const skip = !url ? 'RACE_DIRECTOR_TEST_DATABASE_URL is not set' : !local ? 'refusing a database that is not local' : false;

let videos, videoStorage, store, storage, erasure, cleanup, access, schemas, commentary, reviews, renders, metrics, client;
const q = async (sql, params) => (await client.query(sql, params)).rows;
async function makeUser(role = 'Admin', level = 'Bronze') {
  const [row] = await q(`INSERT INTO racingcoach."Users" (user_name, email_address, password, role, membership_level) VALUES ('Test Driver', $1, 'x', $2, $3) RETURNING id`, [`${randomUUID()}@example.test`, role, level]);
  return Number(row.id);
}

const cars = [{ idx: 0, grid: 0.012, lap: 90 }, { idx: 1, grid: 0.002, lap: 92 }, { idx: 2, grid: 0.004, lap: 96 }];
const { drivers } = contextOf(cars);
let key = 100;
// Lately, whenever this runs: races from a fixed day grow old enough to be purged
const raced = new Date(Date.now() - 2 * 86_400_000).toISOString().replace('Z', '+00:00');
const metaOf = (extra = {}) => schemas.raceMetaSchema.parse({ raceKey: `sub-${++key}-s2`, subSessionId: key, sessionNum: 2, startedAt: raced, track: 'Road Atlanta', trackKey: 'roadatlanta full', trackLengthM: 5000, playerCarIdx: 0, drivers, ...extra });
const sha = (b) => createHash('sha256').update(b).digest('hex');
const chunksOf = () => [simulate({ cars, laps: 4, until: 180 }), simulate({ cars, laps: 4, from: 180 })].map((b) => gzipSync(b));
async function upload(userId, meta, chunks = chunksOf()) {
  const { raceId } = await store.beginRace(userId, meta);
  for (const [i, c] of chunks.entries()) await store.saveChunk(userId, raceId, i + 1, sha(c), c);
  return { raceId, counts: await store.finalizeRace(userId, raceId, chunks.length, true) };
}
// Google's voices, as far as this needs them: an MP3 of a second and a bit (48 silent frames of 24 ms, 48 kHz 64 kbit/s)
const mp3 = Buffer.concat(Array.from({ length: 48 }, () => Buffer.concat([Buffer.from([0xff, 0xfb, 0x54, 0xc4]), Buffer.alloc(188)])));
async function withVoices(run) {
  const [real, key] = [globalThis.fetch, process.env.GOOGLE_TTS_API_KEY];
  const said = [];
  process.env.GOOGLE_TTS_API_KEY = 'test';
  globalThis.fetch = async (url, init) => {
    assert.match(String(url), /^https:\/\/texttospeech\.googleapis\.com\//);
    said.push(JSON.parse(init.body).input.text);
    return Response.json({ audioContent: mp3.toString('base64') });
  };
  try {
    await run(said);
  } finally {
    globalThis.fetch = real;
    if (key === undefined) delete process.env.GOOGLE_TTS_API_KEY;
    else process.env.GOOGLE_TTS_API_KEY = key;
  }
}
// An AI that answers these, one after another, and keeps what it was asked
async function withAi(answers, run) {
  const [real, key] = [globalThis.fetch, process.env.OPENAI_API_KEY];
  const asked = [];
  process.env.OPENAI_API_KEY = 'test';
  globalThis.fetch = async (url, init) => {
    assert.match(String(url), /^https:\/\/api\.openai\.com\/v1\//);
    const body = JSON.parse(typeof init.body === 'string' ? init.body : Buffer.from(init.body).toString());
    asked.push(body);
    const text = JSON.stringify(answers[Math.min(asked.length, answers.length) - 1]);
    return Response.json(
      String(url).endsWith('/responses')
        ? { id: 'r', object: 'response', created_at: 1, model: body.model, status: 'completed', output: [{ type: 'message', id: 'm', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] }], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } }
        : { id: 'c', object: 'chat.completion', created: 1, model: body.model, choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: text } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }
    );
  };
  try {
    return await run(asked);
  } finally {
    globalThis.fetch = real;
    if (key === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = key;
  }
}
const opinion = { developed: 'You were running on your own when it went wrong.', overlap: '', braking: '', factors: ['The gap ahead may have drawn your attention.'], avoidable: 'perhaps', avoidableWhy: 'You may have had time to lift.', alternatives: ['Lift a little earlier.'], advice: ['Look further ahead.'], doubts: ['How far apart the cars were across the track.'] };
// A saved storyboard with two lines the driver wrote themselves
async function spokenStoryboard(userId, raceId) {
  const { optionsFor } = await import('../src/lib/raceDirector/highlights.ts');
  const { sceneKey } = await import('../src/lib/raceDirector/commentary.ts');
  const options = optionsFor('myRace');
  const { scenes } = await store.planHighlights(userId, raceId, options);
  const production = await store.saveProduction(userId, raceId, { id: null, name: 'Spoken', options, scenes, revision: null });
  const me = { id: userId, role: 'Admin', membershipLevel: 'Bronze' };
  const line = (n, scene, text) => ({ id: `mine-${n}`, scene: scene.id, key: sceneKey(scene), speaker: 'lead', text, spoken: null, at: 0.5, intensity: 3, edited: true });
  const segments = [line(1, scenes[0], 'Here we go.'), line(2, scenes.at(-1), 'What a race.')];
  const view = await commentary.saveCommentary(me, raceId, production.id, 'en', { enabled: true, color: true, reporter: true, segments, revision: 0 });
  assert.equal(view.segments.length, 2, JSON.stringify(view));
  return { me, production, scenes, view, save: (change) => commentary.saveCommentary(me, raceId, production.id, 'en', { enabled: true, color: true, reporter: true, segments, revision: view.revision, ...change }) };
}
const render = (extra = {}) => schemas.renderSchema.parse({ jobId: randomUUID(), raceId: randomUUID(), state: 'filming', scenes: 3, filmed: 0, ...extra });
// Changes some settings for one test
async function withSettings(change, run) {
  const was = await access.readRaceDirectorSettings();
  await access.saveRaceDirectorSettings({ ...was, ...change }, null);
  try {
    await run();
  } finally {
    await access.saveRaceDirectorSettings(was, null);
  }
}
const refused = (reason) => (error) => error.reason === reason;

const drawing = { words: { lap: 'LAP {lap}', lapOf: '{lap}/{total}', lapsDown: '+{n} LAP', seconds: '{n} s', cars: '{n} cars', laps: '{n} laps' }, names: (type) => type, locale: 'en', units: 'metric' };

describe('AI Race Director store', { skip }, () => {
  before(async () => {
    process.env.DATABASE_URL = url;
    client = new pg.Client({ connectionString: url });
    await client.connect();
    await client.query('DROP SCHEMA IF EXISTS racingcoach CASCADE');
    register(new URL('./ts-resolve-hooks.mjs', import.meta.url));
    const load = (path) => import(new URL(`../src/lib/${path}`, import.meta.url).href);
    await (await load('users.ts')).ensureUserSchema();
    [store, storage, erasure, cleanup, access, schemas, commentary, reviews] = await Promise.all(['raceDirector/store.ts', 'telemetryStorage.ts', 'dataErasure.ts', 'telemetryCleanup.ts', 'raceDirector/access.ts', 'raceDirector/schemas.ts', 'raceDirector/commentaryStore.ts', 'raceDirector/reviewStore.ts'].map(load));
    [videos, videoStorage] = await Promise.all(['raceDirector/videoStore.ts', 'raceDirector/videoStorage.ts'].map(load));
    [renders, metrics] = await Promise.all(['raceDirector/renderStore.ts', 'raceDirector/metrics.ts'].map(load));
    storage.setTelemetryStoreForTests(null);
  });
  after(async () => {
    await client?.end();
    await globalThis.pgPool?.end();
  });

  test('a race goes up in chunks, is analyzed, listed and read; sending it again changes nothing', async () => {
    const user = await makeUser();
    const meta = metaOf();
    const chunks = chunksOf();
    const { raceId, counts } = await upload(user, meta, chunks);
    assert.ok(counts.events > 5 && counts.overtakes >= 1);
    const again = await store.beginRace(user, meta);
    assert.equal(again.raceId, raceId);
    assert.deepEqual(again.have.map((h) => h.sha256), chunks.map(sha));
    assert.deepEqual(await store.saveChunk(user, raceId, 1, sha(chunks[0]), chunks[0]), { stored: false });
    const [listed] = await store.listRaces(user);
    assert.equal(listed.status, 'ready');
    assert.equal(listed.finish, 1);
    assert.equal(listed.overtakes, counts.overtakes);
    const race = await store.readRace(user, raceId);
    assert.equal(race.events.length, counts.events);
    assert.equal(race.summary.progress.cars.length, 3);
    const field = await store.readField(user, raceId, 100);
    assert.equal(field.length, 3);
    assert.ok(field.every((c) => c.pct >= 0 && c.pct < 1));
  });

  test('bad chunks and incomplete races are refused', async () => {
    const user = await makeUser();
    const { raceId } = await store.beginRace(user, metaOf());
    const [chunk] = chunksOf();
    await assert.rejects(store.saveChunk(user, raceId, 1, sha(Buffer.from('x')), chunk), refused('invalid'));
    for (const bad of [Buffer.from('not gzip'), gzipSync(Buffer.from('RDT1')), gzipSync(Buffer.alloc(5 * 1024 * 1024))])
      await assert.rejects(store.saveChunk(user, raceId, 1, sha(bad), bad), refused('invalid'));
    await assert.rejects(store.saveChunk(user, raceId, 5000, sha(chunk), chunk), refused('invalid'));
    await store.saveChunk(user, raceId, 1, sha(chunk), chunk);
    await assert.rejects(store.finalizeRace(user, raceId, 2, true), refused('chunksMissing'));
    assert.throws(() => metaOf({ raceKey: '../../etc' }));
    assert.throws(() => metaOf({ simulator: 'acc' }));
    assert.throws(() => metaOf({ drivers: Array.from({ length: 200 }, () => drivers[0]) }));
    assert.equal(metaOf({ track: 'Lime‮ Rock\u0000' }).track, 'Lime Rock');
  });

  test("graphics have the driver's own laps of that session, and nobody else's", async () => {
    const [mine, other] = [await makeUser(), await makeUser()];
    const meta = metaOf();
    const { raceId } = await upload(mine, meta);
    const scenes = [{ id: 'a', type: 'battle', start: 60, end: 70, car: 0 }];
    // The simulated car's own lap, from the timeline it is checked against
    const { pctAt } = await import('../src/lib/raceDirector/graphics.ts');
    const { read } = await import('./lib/simulatedRace.mjs');
    const track = read(simulate({ cars, laps: 4, until: 180 })).cars.get(0);
    const rows = Array.from({ length: 1800 }, (_, i) => 50 + i / 60).map((t) => [pctAt(track, t * 1000), 0.5, 0.25, 50, 0, 7000, 4, t].join(','));
    const csv = gzipSync(['LapDistPct,Brake,Throttle,Speed,SteeringWheelAngle,RPM,Gear,SessionTime', ...rows].join('\n'));
    const addLap = (user, subsession) =>
      q(
        `INSERT INTO racingcoach."CollectorLaps" (user_id, client_lap_id, track, car, driver, iracing_session_id, iracing_subsession_id, session_num, session_type, lap_number, lap_time_seconds, sample_count, missing_samples, incidents, pit_road, off_track, recorded_at, completed_at, expires_at, csv_bytes, csv_gzip)
         VALUES ($1, $2, 'Road Atlanta', 'x', 'x', 1, $3, $4, 'Race', 1, 90, 1800, 0, 0, false, false, now(), now(), now() + interval '1 day', 1000, $5)`,
        [user, randomUUID(), subsession, meta.sessionNum, csv]
      );
    const inputs = async () => (await store.readRaceGraphics(mine, raceId, scenes, null, drawing)).scenes[0].inputs;
    await addLap(other, meta.subSessionId);
    await addLap(mine, meta.subSessionId + 1);
    assert.equal(await inputs(), null);
    await addLap(mine, meta.subSessionId);
    assert.deepEqual((await inputs()).rows[5], [180, 4, 7000, 25, 50, 0]);
    const all = await store.readRaceGraphics(mine, raceId, [...scenes, { ...scenes[0], id: 'b', car: 1 }], null, drawing);
    assert.equal(all.scenes[1].inputs, null);
    assert.equal(all.scenes[0].order[0].cars.length, 3);
  });

  test("nobody reaches another driver's race", async () => {
    const [mine, other] = [await makeUser(), await makeUser()];
    const { raceId } = await upload(mine, metaOf());
    const [chunk] = chunksOf();
    const race = await store.readRace(mine, raceId);
    const event = race.events[0].id;
    assert.deepEqual(await store.listRaces(other), []);
    assert.equal(await store.readRace(other, raceId), null);
    assert.equal(await store.readField(other, raceId, 100), null);
    assert.equal(await store.editEvent(other, raceId, event, { notes: 'x' }), null);
    assert.equal(await store.addEvent(other, raceId, { type: 'custom', t: 50, start: 45, end: 55, car: null }), null);
    assert.equal(await store.removeEvent(other, raceId, event), false);
    assert.equal(await store.planHighlights(other, raceId, {}), null);
    assert.equal(await store.readRaceGraphics(other, raceId, [{ id: 'a', type: 'battle', start: 60, end: 70, car: 0 }], null, drawing), null);
    assert.equal(await store.saveProduction(other, raceId, { id: null, name: 'x', options: {}, scenes: [], revision: null }), null);
    assert.equal(await store.deleteRace(other, raceId), false);
    await assert.rejects(store.saveChunk(other, raceId, 3, sha(chunk), chunk), refused('notFound'));
    await assert.rejects(store.finalizeRace(other, raceId, 1, true), refused('notFound'));
    await assert.rejects(store.analyzeRace(other, raceId), refused('notFound'));
    // The same online race recorded by two drivers is two races
    const meta = metaOf();
    assert.notEqual((await store.beginRace(mine, meta)).raceId, (await store.beginRace(other, meta)).raceId);
  });

  test('the collector finds the race a replay is of, its cars at a few moments, and saves the match', async () => {
    const [user, other] = [await makeUser(), await makeUser()];
    const meta = metaOf();
    const { raceId } = await upload(user, meta);
    const [race] = await store.racesForReplay(user, meta.subSessionId);
    assert.equal(race.id, raceId);
    assert.ok(race.ready && race.events > 5 && race.drivers.length === 3 && race.to > race.from);
    assert.equal((await store.racesForReplay(user, null)).length, 0); // offline ones only
    assert.equal((await store.racesForReplay(other, meta.subSessionId)).length, 0);
    const { windows } = await store.readCalibration(user, raceId);
    assert.equal(windows.length, 4);
    for (const w of windows) {
      const field = await store.readField(user, raceId, w.at);
      for (const { car, pcts } of w.cars) {
        assert.equal(pcts.length, 121);
        const there = field.find((c) => c.car === car);
        const here = pcts[Math.round((w.at - w.from) / w.step)];
        if (there && here >= 0) assert.ok(Math.abs(there.pct - here) < 0.001, `${car} at ${w.at}: ${here}, ${there.pct}`);
      }
    }
    assert.equal(await store.readCalibration(other, raceId), null);
    const scenes = await store.readPreviewScenes(user, raceId, (type) => type);
    assert.ok(scenes.moments.length > 3 && scenes.moments.every((m, i, all) => m.end > m.start && m.car != null && m.label.startsWith(m.type) && (i === 0 || m.start >= all[i - 1].start - 60)));
    assert.deepEqual(scenes.storyboards, []);
    assert.equal(await store.readPreviewScenes(other, raceId, (type) => type), null);
    assert.equal(await store.saveReplayMatch(other, raceId, { status: 'matched', offsetSeconds: 0, errorSeconds: 0 }), false);
    assert.equal(await store.saveReplayMatch(user, raceId, schemas.replayMatchSchema.parse({ status: 'matched', offsetSeconds: 0.12, errorSeconds: 0.05 })), true);
    assert.equal((await store.listRaces(user))[0].replay, 'matched');
    assert.equal(schemas.replayMatchSchema.safeParse({ status: 'maybe', offsetSeconds: 0 }).success, false);
  });

  test("a race's replay never replaces its own timeline, and a deleted race may be analyzed again from its replay", async () => {
    const user = await makeUser();
    const meta = metaOf();
    const { raceId } = await upload(user, meta);
    await assert.rejects(store.beginRace(user, { ...meta, source: 'replay' }), refused('invalid'));
    await store.deleteRace(user, raceId);
    await assert.rejects(store.beginRace(user, meta), refused('deleted'));
    await upload(user, { ...meta, source: 'replay' });
    assert.equal((await store.listRaces(user))[0].fromReplay, true);
  });

  test("the driver's changes survive another analysis", async () => {
    const user = await makeUser();
    const { raceId } = await upload(user, metaOf());
    const before = await store.readRace(user, raceId);
    const pass = before.events.find((e) => e.type === 'overtake');
    const edited = await store.editEvent(user, raceId, pass.id, { bookmarked: true, highlight: 'include', notes: ' Great\u0007 move ', start: pass.t - 12, end: pass.t + 9, preferredCar: 1, verdict: 'right' });
    assert.equal(edited.edits.notes, 'Great move');
    assert.equal(edited.clip.end, Math.round((pass.t + 9) * 10) / 10);
    assert.deepEqual(await store.editEvent(user, raceId, pass.id, { type: 'nonsense' }), { invalid: 'type' });
    assert.deepEqual(await store.editEvent(user, raceId, pass.id, { preferredCar: 77 }), { invalid: 'preferredCar' });
    assert.deepEqual(await store.editEvent(user, raceId, pass.id, { start: pass.t + 20 }), { invalid: 'end' });
    const other = before.events.find((e) => e.type === 'raceStart');
    assert.equal((await store.editEvent(user, raceId, other.id, { type: 'possibleContact' })).type, 'possibleContact');
    const added = await store.addEvent(user, raceId, { type: 'custom', t: 60, start: 55, end: 65, car: 0, notes: 'My favourite' });
    assert.ok(added.custom && added.involvesUser && added.pct != null);
    // Pretend one the driver changed is no longer found
    await q(`UPDATE racingcoach."RaceDirectorEvents" SET detected = jsonb_set(detected, '{t}', '1') WHERE id = $1`, [other.id]);
    await store.analyzeRace(user, raceId);
    const after = await store.readRace(user, raceId);
    assert.deepEqual(after.events.find((e) => e.id === pass.id).edits, edited.edits);
    assert.ok(after.events.some((e) => e.id === added.id));
    const gone = after.events.find((e) => e.id === other.id);
    assert.ok(gone.gone && gone.type === 'possibleContact');
    assert.equal(after.events.filter((e) => e.type === 'raceStart').length, 1);
    assert.equal(after.events.length, before.events.length + 2);
    assert.equal(await store.removeEvent(user, raceId, pass.id), false); // detected ones stay
    assert.equal(await store.removeEvent(user, raceId, added.id), true);
  });

  test('later details win without losing the grid, final results or who has left', async () => {
    const user = await makeUser();
    const meta = metaOf({ grid: [{ carIdx: 0, position: 3, classPosition: 3 }], results: [{ carIdx: 0, position: 2, classPosition: 2, incidents: 4 }], resultsOfficial: true });
    const { raceId } = await upload(user, meta);
    await store.beginRace(user, { ...meta, grid: [], drivers: drivers.slice(0, 2), results: [{ ...meta.results[0], position: 5 }], resultsOfficial: false });
    await store.analyzeRace(user, raceId);
    const race = await store.readRace(user, raceId);
    assert.equal(race.meta.drivers.length, 3);
    assert.equal(race.summary.finishPosition.overall, 2);
    assert.equal(race.summary.gridPosition.inClass, 3);
    assert.equal(race.race.incidents, 4);
  });

  test('storyboards: planned, saved, changed, and never lost to a stale save', async () => {
    const user = await makeUser();
    const { raceId } = await upload(user, metaOf());
    const { optionsFor } = await import('../src/lib/raceDirector/highlights.ts');
    const options = optionsFor('myRace');
    const plan = await store.planHighlights(user, raceId, options);
    assert.ok(plan.scenes.length > 0);
    assert.deepEqual(await store.planHighlights(user, raceId, { ...options, targetSeconds: 1e9 }), { invalid: 'targetSeconds' });
    const saved = await store.saveProduction(user, raceId, { id: null, name: 'My video', options, scenes: plan.scenes, revision: null });
    const changed = await store.saveProduction(user, raceId, { id: saved.id, name: 'Renamed', options, scenes: plan.scenes.slice(1), revision: saved.revision });
    assert.equal(changed.revision, 2);
    assert.equal(await store.saveProduction(user, raceId, { id: saved.id, name: 'Late', options, scenes: [], revision: saved.revision }), 'stale');
    assert.deepEqual(await store.saveProduction(user, raceId, { id: null, name: 'Bad', options, scenes: [{ ...plan.scenes[0], camera: 'rm -rf' }], revision: null }), { invalid: 'camera' });
    assert.equal((await store.listProductions(user, raceId)).length, 1);
    assert.equal(await store.deleteProduction(user, raceId, saved.id), true);
  });

  test('commentary: saved, spoken once, sent to the collector, and private to its driver', async () => {
    const memory = storage.memoryTelemetryStore();
    storage.setTelemetryStoreForTests(memory);
    try {
      const [user, other] = [await makeUser(), await makeUser()];
      const { raceId } = await upload(user, metaOf());
      const { me, production, scenes, view, save } = await spokenStoryboard(user, raceId);
      const you = { ...me, id: other };
      assert.equal(await commentary.readCommentary(you, raceId, production.id, 'en'), null);
      assert.equal(await commentary.saveCommentary(you, raceId, production.id, 'en', {}), null);
      assert.equal(await commentary.missingClips(you, raceId, production.id, 'en'), null);
      assert.equal(await commentary.deleteCommentary(other, production.id), false);
      await withVoices(async (said) => {
        const { missing } = await commentary.missingClips(me, raceId, production.id, 'en');
        assert.equal(missing.length, 2);
        assert.equal((await commentary.videoCommentary(user, raceId, 'en')).get(production.id).missing, 2);
        assert.equal(await commentary.makeClips(user, raceId, missing), 2);
        assert.deepEqual(said.sort(), ['Here we go.', 'What a race.']);
        const made = await commentary.readCommentary(me, raceId, production.id, 'en');
        assert.equal(Object.keys(made.voices).length, 2);
        const clip = made.voices['mine-1'];
        assert.ok(Math.abs(clip.seconds - 1.152) < 0.01, String(clip.seconds));
        assert.deepEqual(await commentary.readClip(user, clip.id), mp3);
        assert.equal(await commentary.readClip(other, clip.id), null);
        const sent = (await commentary.videoCommentary(user, raceId, 'en')).get(production.id);
        assert.deepEqual([sent.missing, sent.clips.length, sent.clips[0].scene, sent.clips[0].id], [0, 2, scenes[0].id, clip.id]);
        assert.equal((await commentary.videoCommentary(other, raceId, 'en')).size, 0);
        // Changed words need a voice again, the rest don't
        const changed = await save({ segments: [{ ...view.segments[0], text: 'Off we go.' }, view.segments[1]] });
        assert.deepEqual(Object.keys(changed.voices), ['mine-2']);
        assert.equal(await save({}), 'stale');
        assert.deepEqual(await save({ enabled: 'yes', revision: changed.revision }), { invalid: 'enabled' });
        assert.equal((await commentary.missingClips(me, raceId, production.id, 'en')).missing.length, 1);
        // Turned off: nothing for the video, and nothing lost
        await save({ enabled: false, revision: changed.revision });
        assert.equal((await commentary.videoCommentary(user, raceId, 'en')).size, 0);
        assert.equal((await commentary.readCommentary(me, raceId, production.id, 'en')).segments.length, 2);
      });
      // Every clip's file goes with the race
      const keys = (await q('SELECT storage_key FROM racingcoach."RaceDirectorSpeech" WHERE race_id = $1', [raceId])).map((r) => r.storage_key);
      assert.ok(keys.length === 2 && keys.every((k) => k.startsWith(`race-commentary/u${user}/`)));
      await q('UPDATE racingcoach."TelemetryObjectCleanup" SET not_before = now()');
      await cleanup.runTelemetryCleanup();
      for (const key of keys) assert.ok(await memory.headObject(key));
      assert.equal(await store.deleteRace(user, raceId), true);
      await cleanup.runTelemetryCleanup();
      for (const key of keys) assert.equal(await memory.headObject(key), null);
    } finally {
      storage.setTelemetryStoreForTests(null);
    }
  });

  test("an incident's review: measured, assessed when asked, kept with its event, and private to its driver", async () => {
    const [user, other] = [await makeUser(), await makeUser()];
    const [me, them] = [{ id: user, role: 'Admin', membershipLevel: 'Bronze' }, { id: other, role: 'Admin', membershipLevel: 'Bronze' }];
    const { raceId } = await upload(user, metaOf());
    const { events } = await store.readRace(user, raceId);
    const event = await store.addEvent(user, raceId, { type: 'custom', t: 60, start: 55, end: 65, car: 0 });
    const view = await reviews.readReview(me, raceId, event.id, 'metric', null);
    assert.deepEqual([view.review.subject, view.review.own, view.saved, view.unavailable], [0, true, null, null]);
    assert.ok(view.review.missing.includes('ownInputs'));
    assert.equal(await reviews.readReview(them, raceId, event.id, 'metric', null), null);
    assert.equal(await reviews.readReview(me, raceId, events.find((e) => e.type === 'raceStart').id, 'metric', null), null, 'not an incident');

    // What rules on fault is asked for again, and never kept
    await withAi([{ ...opinion, factors: ['It was the other driver’s fault.'] }, opinion], async (asked) => {
      const saved = await reviews.assessIncident(me, raceId, event.id, 'metric', 'en', null);
      assert.equal(asked.length, 2);
      assert.match(JSON.stringify(asked[1]), /at fault/);
      assert.ok(JSON.stringify(asked[0]).length < 25_000, 'a few facts, no telemetry');
      assert.deepEqual(saved.assessment.factors, opinion.factors);
      assert.deepEqual([saved.assessment.avoidable, saved.outdated], ['cannotTell', false], 'no pedals to judge by');
      assert.equal(await reviews.assessIncident(them, raceId, event.id, 'metric', 'en', null), null);
      assert.equal(asked.length, 2);
    });
    await withAi([{ ...opinion, developed: 'You are to blame.' }], async () => assert.deepEqual(await reviews.assessIncident(me, raceId, event.id, 'metric', 'en', null), { failed: true }));
    assert.equal((await reviews.readReview(me, raceId, event.id, 'metric', null)).saved.assessment.developed, opinion.developed, 'the earlier one is still there');
    await store.editEvent(user, raceId, event.id, { type: 'offTrack' });
    assert.equal((await reviews.readReview(me, raceId, event.id, 'metric', null)).saved.outdated, true);
    assert.equal(await reviews.deleteAssessment(other, raceId, event.id), false);
    // A detected event with an assessment stays when another analysis doesn't find it
    const found = events.find((e) => e.type === 'raceStart').id;
    await q(`INSERT INTO racingcoach."RaceDirectorReviews" (event_id, race_id, user_id, language, basis, assessment) VALUES ($1, $2, $3, 'en', 'x', '{}')`, [found, raceId, user]);
    await q(`UPDATE racingcoach."RaceDirectorEvents" SET detected = jsonb_set(detected, '{t}', '1') WHERE id = $1`, [found]);
    await store.analyzeRace(user, raceId);
    assert.equal((await store.readRace(user, raceId)).events.find((e) => e.id === found)?.gone, true);

    // Its viewpoints as a storyboard, and what the collector draws over them
    const { reviewOptions, reviewScenes, VIEWPOINTS } = await import('../src/lib/raceDirector/incidentReview.ts');
    const scenes = reviewScenes(event, view.review, VIEWPOINTS);
    const production = await store.saveProduction(user, raceId, { id: null, name: 'Look', options: reviewOptions(scenes), scenes, revision: null });
    assert.ok(production.id, JSON.stringify(production));
    assert.deepEqual(await store.planHighlights(user, raceId, reviewOptions(scenes)), { invalid: 'preset' });
    const words = { ...drawing, words: { ...drawing.words, review: 'REVIEW', reviewNote: 'Not a ruling' }, angle: (s, driver) => `${s.camera} ${driver}` };
    const drawn = await store.readRaceGraphics(user, raceId, scenes, production.id, words);
    assert.deepEqual([drawn.review.title, drawn.review.note, drawn.review.at, drawn.review.angles.length], ['REVIEW', 'Not a ruling', 60, scenes.length]);
    assert.equal((await store.readRaceGraphics(user, raceId, scenes, null, words)).review, null);
    assert.equal(await reviews.deleteAssessment(user, raceId, event.id), true);
  });

  test('timelines in the bucket: read back, and queued for deletion with the race; Postgres when it fails', async () => {
    const memory = storage.memoryTelemetryStore();
    storage.setTelemetryStoreForTests(memory);
    try {
      const user = await makeUser();
      const meta = metaOf();
      const { raceId } = await upload(user, meta);
      const rows = await q('SELECT storage_provider, storage_key, data FROM racingcoach."RaceDirectorChunks" WHERE race_id = $1', [raceId]);
      assert.ok(rows.length === 2 && rows.every((r) => r.storage_provider === 'r2' && r.data === null && r.storage_key.startsWith(`race-director/u${user}/${raceId}/`)));
      assert.equal((await q(`SELECT 1 FROM racingcoach."TelemetryObjectCleanup" WHERE user_id = $1`, [user])).length, 0);
      // Still referenced: a stray entry doesn't delete it
      await q(`INSERT INTO racingcoach."TelemetryObjectCleanup" (storage_provider, storage_bucket, storage_key, user_id, reason) VALUES ('r2', $1, $2, $3, 'pending')`, [memory.bucket, rows[0].storage_key, user]);
      await q('UPDATE racingcoach."TelemetryObjectCleanup" SET not_before = now()');
      await cleanup.runTelemetryCleanup();
      assert.ok(await memory.headObject(rows[0].storage_key));
      assert.equal(await store.deleteRace(user, raceId), true);
      await cleanup.runTelemetryCleanup();
      for (const r of rows) assert.equal(await memory.headObject(r.storage_key), null);
      await assert.rejects(store.beginRace(user, meta), refused('deleted'));

      storage.setTelemetryStoreForTests({ ...memory, provider: 'r2', bucket: memory.bucket, putObject: async () => { throw new Error('down'); } });
      const { raceId: inline } = await upload(user, metaOf());
      assert.ok((await q('SELECT storage_provider FROM racingcoach."RaceDirectorChunks" WHERE race_id = $1', [inline])).every((r) => r.storage_provider === 'postgres'));
    } finally {
      storage.setTelemetryStoreForTests(null);
    }
  });

  test('erasure and account deletion take everything; retention only when an Admin sets a period', async () => {
    const user = await makeUser();
    const meta = metaOf();
    const { raceId } = await upload(user, meta);
    assert.equal(await store.purgeOldRaces(null), 0);
    await q(`UPDATE racingcoach."RaceDirectorRaces" SET started_at = now() - interval '40 days' WHERE id = $1`, [raceId]);
    assert.equal(await store.purgeOldRaces(60), 0);
    assert.equal(await store.purgeOldRaces(30), 1);
    await upload(user, metaOf());
    await erasure.eraseUserData?.(user, ['raceResults']);
    if (!erasure.eraseUserData) await q('DELETE FROM racingcoach."RaceDirectorRaces" WHERE user_id = $1', [user]);
    assert.equal((await store.listRaces(user)).length, 0);
    const { raceId: last } = await upload(user, metaOf());
    await withVoices(async () => {
      const { me, production } = await spokenStoryboard(user, last);
      await commentary.makeClips(user, last, (await commentary.missingClips(me, last, production.id, 'en')).missing);
    });
    const { events: found } = await store.readRace(user, last);
    await q(`INSERT INTO racingcoach."RaceDirectorReviews" (event_id, race_id, user_id, language, basis, assessment) VALUES ($1, $2, $3, 'en', 'x', '{}')`, [found[0].id, last, user]);
    await renders.recordRender(user, render({ raceId: last }));
    for (const table of ['Scripts', 'Speech', 'Reviews', 'Renders']) assert.ok((await q(`SELECT 1 FROM racingcoach."RaceDirector${table}" WHERE user_id = $1`, [user])).length > 0);
    await q('DELETE FROM racingcoach."Users" WHERE id = $1', [user]);
    for (const table of ['Races', 'Chunks', 'Events', 'Productions', 'Deleted', 'Scripts', 'Speech', 'Reviews', 'Renders'])
      assert.equal((await q(`SELECT 1 FROM racingcoach."RaceDirector${table}" WHERE user_id = $1`, [user])).length, 0, table);
  });

  // An MP4 of this many bytes, as far as the site looks, never the same twice
  let made = 0;
  const film = (bytes) => { const b = Buffer.alloc(bytes, ++made % 251); b.write('\0\0\0\x18ftypmp42', 0, 'latin1'); b.writeUInt32BE(made, 20); return b; };
  const told = (body, extra = {}) => ({ name: 'My race', bytes: body.length, sha256: sha(body), seconds: 60, width: 1920, height: 1080, fps: 60, raceId: null, productionId: null, target: 'youtube', ...extra });
  const parts = (all) => (bytes) => (all.every((p) => p <= Math.ceil(bytes / (16 * 1024 * 1024))) ? all : null);
  async function send(memory, user, body, extra, only) {
    const begun = await videos.beginVideo(user, told(body, extra));
    const wanted = Array.from({ length: begun.parts }, (_, i) => i + 1).filter((p) => !begun.have.includes(p) && (!only || only.includes(p)));
    for (const { part, url } of await videos.videoPartUrls(user, begun.id, parts(wanted))) memory.put(url, body.subarray((part - 1) * begun.partBytes, part * begun.partBytes));
    return begun;
  }
  async function withVideos(run) {
    const memory = videoStorage.memoryVideoStorage();
    videoStorage.setVideoStorageForTests(memory);
    storage.setTelemetryStoreForTests(storage.memoryTelemetryStore());
    try {
      await run(memory);
    } finally {
      videoStorage.setVideoStorageForTests(undefined);
      storage.setTelemetryStoreForTests(null);
      await q(`DELETE FROM racingcoach."SiteSettings" WHERE key = 'race_director'`);
    }
  }

  test('videos: sent in parts, carried on after a stop, taken only whole, and private to their driver', () => withVideos(async (memory) => {
    const [user, other] = [await makeUser(), await makeUser()];
    const { raceId } = await upload(user, metaOf());
    const body = film(20 * 1024 * 1024);
    const begun = await send(memory, user, body, { raceId }, [1]);
    assert.deepEqual([begun.parts, begun.ready, begun.have], [2, false, []]);
    assert.equal(await videos.finishVideo(user, begun.id), 'missing');
    assert.equal((await videos.readLibrary(user)).videos.length, 0);
    assert.equal(await videos.videoUrl(user, begun.id, false), null);
    // The collector started again: the same upload, with what's there already
    const again = await send(memory, user, body, { raceId });
    assert.deepEqual([again.id, again.have], [begun.id, [1]]);
    for (const nobody of [videos.videoPartUrls(other, begun.id, parts([1])), videos.finishVideo(other, begun.id)]) assert.equal(await nobody, null);
    assert.equal(await videos.cancelUpload(other, begun.id), false);
    assert.deepEqual(await videos.finishVideo(user, begun.id), { id: begun.id });
    assert.deepEqual(await videos.finishVideo(user, begun.id), { id: begun.id }); // its answer got lost
    assert.equal((await videos.beginVideo(user, told(body))).ready, true); // the same file isn't sent twice
    const { videos: [video], usedBytes } = await videos.readLibrary(user);
    assert.deepEqual([video.track, video.raceId, video.share, usedBytes], ['Road Atlanta', raceId, null, body.length]);
    assert.ok(memory.objects.has(`race-videos/u${user}/${video.id}.mp4`));
    assert.match(await videos.videoUrl(user, video.id, true), /expires=900&as=attachment/);
    // Another Admin can do nothing with it
    assert.equal((await videos.readLibrary(other)).videos.length, 0);
    const choice = { days: 7, download: true };
    for (const nothing of [videos.videoUrl(other, video.id, false), videos.renameVideo(other, video.id, 'Mine'), videos.shareVideo(other, video.id, choice, false), videos.unshareVideo(other, video.id)]) assert.equal(await nothing, null);
    assert.equal(await videos.deleteVideo(other, video.id), false);
    // Someone else's race isn't tied to a video
    const theirs = await send(memory, other, film(5000), { raceId });
    await videos.finishVideo(other, theirs.id);
    assert.deepEqual((await videos.readLibrary(other)).videos.map((v) => [v.raceId, v.track]), [[null, null]]);
    assert.equal((await videos.renameVideo(user, video.id, 'Road Atlanta, the win')).name, 'Road Atlanta, the win');
    assert.deepEqual(await videos.renameVideo(user, video.id, ' \n'), { invalid: 'name' });
    // It outlives its race
    await store.deleteRace(user, raceId);
    assert.deepEqual((await videos.readLibrary(user)).videos.map((v) => [v.raceId, v.track]), [[null, 'Road Atlanta']]);
    assert.equal(await videos.deleteVideo(user, video.id), true);
    await cleanup.runTelemetryCleanup();
    assert.ok(!memory.objects.has(`race-videos/u${user}/${video.id}.mp4`));
    assert.equal(memory.objects.size, 1); // the other driver's
    // Not an MP4: refused, and its file goes
    const fake = Buffer.alloc(3000, 7);
    const bad = await send(memory, user, fake);
    await assert.rejects(videos.finishVideo(user, bad.id), refused('invalid'));
    await cleanup.runTelemetryCleanup();
    assert.equal(memory.objects.size, 1);
  }));

  test('videos: the size and space an Admin set, uploads nobody finished, and the period', () => withVideos(async (memory) => {
    const user = await makeUser();
    const settings = await access.readRaceDirectorSettings();
    await access.saveRaceDirectorSettings({ ...settings, videoQuotaGb: 1, videoMaxMb: 600 }, user);
    const claim = (mb, n) => videos.beginVideo(user, told(film(1000), { bytes: mb * 1e6, sha256: String(n).repeat(64) }));
    await assert.rejects(claim(601, 1), refused('videoTooLarge'));
    // Two at once can't both take the last of the space
    const both = await Promise.allSettled([claim(600, 2), claim(600, 3)]);
    assert.deepEqual(both.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
    const { id } = both.find((r) => r.status === 'fulfilled').value;
    assert.equal(await videos.sweepVideos(null), 0);
    await q(`UPDATE racingcoach."RaceDirectorVideos" SET created_at = now() - interval '3 days' WHERE id = $1`, [id]);
    assert.equal(await videos.sweepVideos(null), 1);
    assert.deepEqual([memory.uploads.size, (await videos.readLibrary(user)).usedBytes], [0, 0]);
    const { id: kept } = await send(memory, user, film(5000));
    await videos.finishVideo(user, kept);
    await q(`UPDATE racingcoach."RaceDirectorVideos" SET created_at = now() - interval '400 days', uploaded_at = now() - interval '400 days' WHERE id = $1`, [kept]);
    assert.equal(await videos.sweepVideos(null), 0); // kept until its driver deletes it, unless an Admin says otherwise
    assert.equal(await videos.sweepVideos(365), 1);
    videoStorage.setVideoStorageForTests(null);
    await assert.rejects(videos.beginVideo(user, told(film(5000))), refused('unavailable'));
    assert.equal((await videos.readLibrary(user)).available, false);
  }));

  test('links: only while on, never whose it is, and gone with the video, the account or the owner\'s access', () => withVideos(async (memory) => {
    const user = await makeUser();
    const make = async () => { const { id } = await send(memory, user, film(5000)); await videos.finishVideo(user, id); return id; };
    const id = await make();
    const { share } = await videos.shareVideo(user, id, { days: 7, download: false }, false);
    assert.match(share.token, /^[\w-]{43}$/);
    assert.deepEqual(await videos.readShared(share.token, true), { name: 'My race', seconds: 60, width: 1920, height: 1080, download: false });
    assert.match(await videos.sharedVideoUrl(share.token, false), /expires=900$/);
    assert.equal(await videos.sharedVideoUrl(share.token, true), null); // its driver didn't allow it
    for (const wrong of ['', 'x'.repeat(43), share.token.slice(1), id]) assert.equal(await videos.readShared(wrong), null);
    // Changed: the same address, still counted. Fresh: another
    const changed = (await videos.shareVideo(user, id, { days: null, download: true }, false)).share;
    assert.deepEqual(changed, { token: share.token, download: true, expiresAt: null, opened: 1 });
    assert.match(await videos.sharedVideoUrl(share.token, true), /as=attachment/);
    const fresh = (await videos.shareVideo(user, id, { days: 30, download: true }, true)).share;
    assert.ok(fresh.token !== share.token && fresh.opened === 0);
    assert.equal(await videos.readShared(share.token), null);
    // Run out, before the sweep and after
    await q(`UPDATE racingcoach."RaceDirectorShares" SET expires_at = now() - interval '1 minute' WHERE video_id = $1`, [id]);
    assert.equal(await videos.readShared(fresh.token), null);
    assert.equal((await videos.readLibrary(user)).videos[0].share, null);
    const renewed = (await videos.shareVideo(user, id, { days: 7, download: true }, false)).share;
    assert.notEqual(renewed.token, fresh.token); // one that ran out never works again
    // Its driver no longer has AI Race Director
    await q(`UPDATE racingcoach."Users" SET role = 'User' WHERE id = $1`, [user]);
    assert.equal(await videos.readShared(renewed.token), null);
    await q(`UPDATE racingcoach."Users" SET role = 'Admin' WHERE id = $1`, [user]);
    assert.ok(await videos.readShared(renewed.token));
    assert.equal((await videos.unshareVideo(user, id)).share, null);
    assert.equal(await videos.sharedVideoUrl(renewed.token, false), null);
    const last = (await videos.shareVideo(user, id, { days: 7, download: true }, false)).share.token;
    const mine = () => [...memory.objects.keys()].filter((key) => key.startsWith(`race-videos/u${user}/`)).length;
    await videos.deleteVideo(user, id);
    assert.equal(await videos.readShared(last), null);
    await make();
    assert.ok((await erasure.eraseCategory(client, user, 'raceResults')) > 0);
    assert.equal((await videos.readLibrary(user)).videos.length, 0);
    await make();
    await q('DELETE FROM racingcoach."Users" WHERE id = $1', [user]);
    await cleanup.runTelemetryCleanup();
    assert.equal(mine(), 0);
  }));

  test('videos: a part\'s signed address takes that many bytes and no more', async () => {
    const { createS3Client } = await import(new URL('../src/lib/s3Client.ts', import.meta.url).href);
    const real = videoStorage.s3VideoStorage({ client: createS3Client({ endpoint: 'https://store.example', region: 'auto', accessKeyId: 'a', secretAccessKey: 'b' }), bucket: 'videos' });
    const part = new URL(await real.signPart('race-videos/u1/x.mp4', 'up', 2, 1234));
    assert.deepEqual([part.pathname, part.searchParams.get('partNumber'), part.searchParams.get('uploadId')], ['/videos/race-videos/u1/x.mp4', '2', 'up']);
    assert.equal(part.searchParams.get('X-Amz-SignedHeaders'), 'content-length;host');
    assert.ok(![...part.searchParams.keys()].some((k) => /checksum/i.test(k)));
    const get = new URL(await real.signGet('race-videos/u1/x.mp4', 900, 'attachment; filename="a.mp4"'));
    assert.deepEqual([get.searchParams.get('X-Amz-Expires'), get.searchParams.get('response-content-disposition')], ['900', 'attachment; filename="a.mp4"']);
  });

  test('recording off: no new race, but one begun goes on and a replay can be analyzed; and the space for timelines', async () => {
    const user = await makeUser();
    const begun = metaOf();
    const { raceId } = await store.beginRace(user, begun);
    await withSettings({ recording: false }, async () => {
      await assert.rejects(store.beginRace(user, metaOf()), refused('recordingOff'));
      assert.equal((await store.beginRace(user, begun)).raceId, raceId);
      assert.ok((await store.beginRace(user, metaOf({ source: 'replay' }))).raceId);
    });
    const [chunk] = chunksOf();
    await store.saveChunk(user, raceId, 1, sha(chunk), chunk);
    await withSettings({ timelineQuotaGb: 1 }, async () => {
      await q('UPDATE racingcoach."RaceDirectorChunks" SET bytes = 1000000000 WHERE race_id = $1', [raceId]);
      await assert.rejects(store.beginRace(user, metaOf()), refused('full'));
    });
    assert.ok((await store.beginRace(user, metaOf())).raceId); // two by default
  });

  test('a storyboard or video longer, or sharper, than an Admin allows is refused', () => withVideos(async () => {
    const { optionsFor } = await import('../src/lib/raceDirector/highlights.ts');
    const user = await makeUser();
    const { raceId } = await upload(user, metaOf());
    const options = { ...optionsFor('fullRace'), targetSeconds: 200 };
    const { scenes } = await store.planHighlights(user, raceId, options);
    await withSettings({ maxMinutes: 1, maxLines: 720 }, async () => {
      assert.deepEqual(await store.planHighlights(user, raceId, options), { invalid: 'tooLong' });
      const save = (list) => store.saveProduction(user, raceId, { id: null, name: 'Long', options, scenes: list, revision: null });
      assert.deepEqual(await save([{ ...scenes[0], start: 10, end: 80, speed: 1 }]), { invalid: 'tooLong' });
      assert.ok((await save([{ ...scenes[0], start: 10, end: 70, speed: 1 }])).id);
      await assert.rejects(videos.beginVideo(user, told(film(1000), { seconds: 100 })), refused('videoTooLong'));
      await assert.rejects(videos.beginVideo(user, told(film(1000))), refused('videoTooSharp'));
      assert.ok((await videos.beginVideo(user, told(film(1000), { width: 720, height: 1280 }))).id);
    });
  }));

  test('commentary, voices and assessments: an Admin can turn each off, and what was made is kept', () => withVoices(async (said) => {
    const user = await makeUser();
    const { raceId } = await upload(user, metaOf());
    const { me, production } = await spokenStoryboard(user, raceId);
    await commentary.makeClips(user, raceId, (await commentary.missingClips(me, raceId, production.id, 'en')).missing);
    const read = () => commentary.readCommentary(me, raceId, production.id, 'en');
    await withSettings({ voices: 'off' }, async () => {
      const view = await read();
      assert.deepEqual([view.voicesOff, view.unavailable, Object.keys(view.voices).length], [true, null, 2]);
      assert.equal((await commentary.videoCommentary(user, raceId, 'en')).get(production.id).clips.length, 2);
    });
    await withSettings({ commentary: false }, async () => {
      const view = await read();
      assert.deepEqual([view.unavailable, view.segments.length], ['commentaryOff', 2]);
      assert.equal((await commentary.videoCommentary(user, raceId, 'en')).size, 0);
    });
    await withSettings({ assessment: false }, async () => assert.equal(await reviews.reviewUnavailable(me), 'assessmentOff'));
    assert.equal(await reviews.reviewUnavailable(me), null);
    assert.equal(said.length, 2);
  }));

  test("ElevenLabs' voices are left out when an Admin says so", () => withVoices(async () => {
    const user = await makeUser();
    const { raceId } = await upload(user, metaOf());
    const { me, production } = await spokenStoryboard(user, raceId);
    const eleven = await import(new URL('../src/lib/elevenLabsVoices.ts', import.meta.url).href);
    const key = process.env.ELEVENLABS_API_KEY;
    process.env.ELEVENLABS_API_KEY = 'test';
    await eleven.createElevenLabsVoice({ name: 'Lead', voiceId: 'abcdefghijklmnopqrst', role: 'leadAnnouncer', language: 'en', enabled: true, notes: '' }, null, user);
    await eleven.loadElevenLabsVoices(true);
    const providers = async () => (await commentary.missingClips(me, raceId, production.id, 'en')).missing.map((c) => c.provider);
    assert.deepEqual(await providers(), ['elevenlabs', 'elevenlabs']);
    await withSettings({ voices: 'standard' }, async () => assert.deepEqual(await providers(), ['chirp', 'chirp']));
    await q('DELETE FROM racingcoach."ElevenLabsVoices"');
    await eleven.loadElevenLabsVoices(true);
    if (key === undefined) delete process.env.ELEVENLABS_API_KEY;
    else process.env.ELEVENLABS_API_KEY = key;
  }));

  test('videos made on the PC: as last reported, counted against the limit once filming, and never another driver\'s', async () => {
    const [user, other] = [await makeUser(), await makeUser()];
    const { raceId } = await upload(user, metaOf());
    const first = { jobId: randomUUID(), raceId };
    await withSettings({ videosPerMonth: 2 }, async () => {
      await renders.recordRender(user, render(first));
      await renders.recordRender(user, render({ ...first, state: 'unfilmed', problem: 'captureOff' })); // nothing was filmed, so it doesn't count
      const second = render({ raceId });
      await renders.recordRender(user, second);
      await renders.recordRender(user, render({ raceId }));
      await assert.rejects(renders.recordRender(user, render({ raceId })), refused('productionLimit'));
      // Ones already begun go on, and other drivers have their own
      await renders.recordRender(user, second);
      await renders.recordRender(user, render({ ...second, state: 'done', filmed: 3, seconds: 60, width: 1920, height: 1080, bytes: 5e7, filmMs: 90_000, editMs: 20_000, graphics: true, branded: false, version: '1.152.0' }));
      await renders.recordRender(other, render({ raceId }));
      const rows = await q('SELECT state, race_id, edit_ms FROM racingcoach."RaceDirectorRenders" WHERE user_id = $1 ORDER BY created_at', [user]);
      assert.deepEqual(rows.map((r) => r.state), ['unfilmed', 'done', 'filming']);
      assert.deepEqual([rows[1].race_id, rows[1].edit_ms], [raceId, 20_000]);
      assert.equal((await q('SELECT race_id FROM racingcoach."RaceDirectorRenders" WHERE user_id = $1', [other]))[0].race_id, null);
      await q(`UPDATE racingcoach."RaceDirectorRenders" SET created_at = now() - interval '31 days' WHERE user_id = $1 AND state = 'done'`, [user]);
      await renders.recordRender(user, render({ raceId }));
    });
    for (const bad of [{ state: 'editing' }, { problem: 'it broke <b>' }, { scenes: 0 }, { jobId: '../x' }]) assert.throws(() => render(bad), undefined, JSON.stringify(bad));
  });

  test("the Admin page's figures: what was stored, refused, matched, written and made", async () => {
    const before = await metrics.readMetrics();
    const user = await makeUser();
    const { raceId, counts } = await upload(user, metaOf());
    for (const metric of ['refused:full', 'refused:full', 'refused:deleted', 'match:ok', 'match:failed']) metrics.count(metric);
    await renders.recordRender(user, render({ raceId, state: 'failed', problem: 'edit', filmed: 3 }));
    await renders.recordRender(user, render({ raceId, state: 'done', filmed: 3, seconds: 100, filmMs: 1000, editMs: 1000, branded: false }));
    await q(`INSERT INTO racingcoach."AiUsage" (user_id, feature, tier, weight, allowed, input_tokens, output_tokens, model) VALUES ($1, 'raceDirectorCommentary', 'Admin', 1, true, 1000, 500, 'gpt-6-luna'), ($1, 'raceDirectorCommentary', 'Admin', 1, false, 0, 0, NULL), ($1, 'speech', 'Admin', 1, true, 9, 9, 'gpt-6-luna')`, [user]);
    await new Promise((resolve) => setTimeout(resolve, 300)); // counting doesn't hold anything up
    const after = await metrics.readMetrics();
    const up = (of) => of(after) - of(before);
    assert.deepEqual([up((m) => m.races), up((m) => m.events), up((m) => m.matched), up((m) => m.unmatched)], [1, counts.events, 1, 1]);
    const full = (m) => m.refusals.find((r) => r.name === 'full')?.n ?? 0;
    assert.equal(up(full), 2);
    assert.ok(!after.refusals.some((r) => r.name === 'deleted'));
    assert.deepEqual([up((m) => m.videos.started), up((m) => m.videos.done), up((m) => m.videos.failed), up((m) => m.videos.seconds), up((m) => m.videos.unbranded)], [2, 1, 1, 100, 1]);
    assert.ok(after.videos.problems.some((p) => p.name === 'edit'));
    const written = (key) => (m) => m.ai.find((a) => a.feature === 'raceDirectorCommentary')[key];
    assert.deepEqual([up(written('calls')), up(written('refused')), up(written('inputTokens')), up(written('outputTokens'))], [1, 1, 1000, 500]);
    assert.ok(up(written('usd')) > 0);
  });

  test('who has it: Admins by default, Gold when an Admin says so, nobody when off', async () => {
    const [admin, gold, silver] = [{ role: 'Admin', membershipLevel: 'Bronze' }, { role: 'User', membershipLevel: 'Gold' }, { role: 'User', membershipLevel: 'Silver' }];
    const who = async () => Promise.all([admin, gold, silver, null].map((u) => access.canUseRaceDirector(u)));
    assert.deepEqual(await who(), [true, false, false, false]);
    const actor = await makeUser();
    const settings = await access.readRaceDirectorSettings();
    await access.saveRaceDirectorSettings({ ...settings, access: 'gold' }, actor);
    assert.deepEqual(await who(), [true, true, false, false]);
    await access.saveRaceDirectorSettings({ ...settings, access: 'off', retentionDays: 90 }, actor);
    assert.deepEqual(await who(), [false, false, false, false]);
    assert.equal((await access.readRaceDirectorSettings()).retentionDays, 90);
  });
});
