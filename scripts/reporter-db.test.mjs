// The Trackside & Pit Lane Reporter's database parts (src/lib/reporter/store.ts) against a real Postgres: the
// vocabulary seed, an Admin's phrases, the settings, the Account page's reporter voice column and the ElevenLabs
// pitReporter role. Drops and recreates the racingcoach schema, so it refuses a database that isn't on this computer:
//   createdb -h 127.0.0.1 racingcoach_reporter_test
//   REPORTER_TEST_DATABASE_URL=postgres://localhost/racingcoach_reporter_test npm run test:reporter

import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import pg from 'pg';

const url = process.env.REPORTER_TEST_DATABASE_URL;
const local = url && ['localhost', '127.0.0.1', '::1', '[::1]'].includes(new URL(url).hostname);
const skip = !url ? 'REPORTER_TEST_DATABASE_URL is not set' : !local ? 'refusing a database that is not local' : false;

describe('trackside reporter database', { skip }, () => {
  let client, store, vocabulary, voices;

  before(async () => {
    process.env.DATABASE_URL = url;
    client = new pg.Client({ connectionString: url });
    await client.connect();
    await client.query('DROP SCHEMA IF EXISTS racingcoach CASCADE');
    register(new URL('./ts-resolve-hooks.mjs', import.meta.url));
    const src = new URL('../src/lib/', import.meta.url);
    store = await import(new URL('reporter/store.ts', src).href);
    vocabulary = await import(new URL('reporter/vocabulary.ts', src).href);
    voices = await import(new URL('elevenLabsVoices.ts', src).href);
  });

  after(async () => {
    await client?.end();
    await globalThis.pgPool?.end();
  });

  test('the seed is written once', async () => {
    const entries = await store.loadReporterVocabulary();
    assert.equal(entries.length, vocabulary.seedReporterVocabulary().length);
    const { rows } = await client.query(`SELECT value FROM racingcoach."SiteSettings" WHERE key = 'reporter_vocabulary_seed'`);
    assert.equal(Number(rows[0].value), vocabulary.SEED_VERSION);
  });

  test('phrases are added once, edited, disabled and deleted', async () => {
    const p = store.validatePhrase({ category: 'fuel', phrase: '  they will be  nursing it home ' });
    assert.equal(p.phrase, 'they will be nursing it home');
    assert.equal(store.validatePhrase({ category: 'nope', phrase: 'x' }), null);
    assert.equal(await store.addPhrases([p, p], 'admin'), 1);
    const [row] = await store.searchReporterVocabulary({ search: 'nursing it home' });
    assert.equal(row.source, 'admin');
    assert.ok(await store.updatePhrase(row.id, { enabled: false }));
    assert.equal((await store.searchReporterVocabulary({ search: 'nursing', enabled: false })).length, 1);
    assert.ok(await store.deletePhrase(row.id));
    assert.equal(await store.deletePhrase(row.id), false);
  });

  test('settings are saved parsed', async () => {
    const saved = await store.setReporterSettings({ rollout: 'everyone', temperature: 5, displayName: 'Pit Reporter' }, null);
    assert.equal(saved.rollout, 'everyone');
    assert.equal(saved.temperature, 1.2);
    globalThis.reporterStore.settings = null;
    assert.equal((await store.getReporterSettings()).displayName, 'Pit Reporter');
    assert.equal(await store.reporterNameFor({ role: 'User' }), 'Pit Reporter');
  });

  test('the reporter voice column and the ElevenLabs pitReporter role exist', async () => {
    await voices.ensureElevenLabsVoiceSchema();
    const col = await client.query(
      `SELECT 1 FROM information_schema.columns WHERE table_schema = 'racingcoach' AND table_name = 'Users' AND column_name = 'announcer_reporter_voice'`
    );
    assert.equal(col.rowCount, 1);
    await client.query(`INSERT INTO racingcoach."ElevenLabsVoices" (name, voice_id, role, language) VALUES ('Reporter', 'abc', 'pitReporter', 'en')`);
  });
});
