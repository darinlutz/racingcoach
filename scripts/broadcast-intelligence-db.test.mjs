// The Broadcast Intelligence Engine's storage against a real database: npm run test:broadcast-intelligence
//
// Runs src/lib/broadcastIntel/store.ts against a disposable local Postgres, e.g.
//   docker run -d --rm --name rc-broadcast-test -e POSTGRES_PASSWORD=test -e POSTGRES_DB=rctest -p 127.0.0.1:55460:5432 postgres:17
//   BROADCAST_INTEL_TEST_DATABASE_URL=postgres://postgres:test@127.0.0.1:55460/rctest npm run test:broadcast-intelligence
// Skipped without BROADCAST_INTEL_TEST_DATABASE_URL. It drops and recreates the racingcoach schema, so it refuses any
// database that isn't on this computer. No model or speech is called.

import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import pg from 'pg';

const url = process.env.BROADCAST_INTEL_TEST_DATABASE_URL;
const local = url && ['localhost', '127.0.0.1', '::1', '[::1]'].includes(new URL(url).hostname);
const skip = !url ? 'BROADCAST_INTEL_TEST_DATABASE_URL is not set' : !local ? 'refusing a database that is not local' : false;

describe('broadcast intelligence database', { skip }, () => {
  let client, store, seed;

  before(async () => {
    process.env.DATABASE_URL = url;
    client = new pg.Client({ connectionString: url });
    await client.connect();
    await client.query('DROP SCHEMA IF EXISTS racingcoach CASCADE');
    register(new URL('./ts-resolve-hooks.mjs', import.meta.url));
    const src = new URL('../src/lib/broadcastIntel/', import.meta.url);
    store = await import(new URL('store.ts', src).href);
    seed = await import(new URL('vocabulary/index.ts', src).href);
  });

  after(async () => {
    await client?.end();
    await globalThis.pgPool?.end();
  });

  const reseed = async () => {
    await client.query(`DELETE FROM racingcoach."SiteSettings" WHERE key = 'broadcast_vocabulary_seed'`);
    globalThis.broadcastIntelStore.ready = null;
    globalThis.broadcastIntelStore.cache = null;
    await store.ensureBroadcastIntelSchema();
  };

  test('the seed is written once, whole', async () => {
    const entries = await store.loadVocabulary();
    assert.equal(entries.length, seed.seedVocabulary().length);
    const { rows } = await client.query(`SELECT value FROM racingcoach."SiteSettings" WHERE key = 'broadcast_vocabulary_seed'`);
    assert.equal(Number(rows[0].value), seed.SEED_VERSION);
    const stats = await store.vocabularyStats();
    assert.equal(stats.total, entries.length);
    assert.ok(stats.byLanguage.en > 400 && stats.byLanguage.it > 200);
  });

  test('an Admin edit and a disabled seed entry survive a reseed; a new Admin entry is kept', async () => {
    const [first, second] = (await store.loadVocabulary()).filter((e) => e.language === 'en');
    await store.saveEntry({ ...first, definition: 'Edited by an Admin', source: 'admin' });
    assert.ok(await store.setEntryEnabled(second.id, false));
    const v = store.validateEntry({ language: 'de', category: 'overtaking', phrase: 'schnappt ihn sich in der Schikane', definition: 'überholt in der Schikane' }, 'admin');
    assert.ok(!('error' in v));
    await store.saveEntry(v.entry);
    await reseed();
    const all = await store.loadVocabulary();
    assert.equal(all.find((e) => e.id === first.id).definition, 'Edited by an Admin');
    assert.equal(all.find((e) => e.id === second.id).enabled, false);
    assert.ok(all.some((e) => e.id === v.entry.id));
  });

  test('search, filters and paging', async () => {
    const r = await store.searchVocabulary({ language: 'en', category: 'overtaking', pageSize: 5 });
    assert.equal(r.entries.length, 5);
    assert.ok(r.total >= 10 && r.entries.every((e) => e.language === 'en' && e.category === 'overtaking'));
    const s = await store.searchVocabulary({ search: 'stick' });
    assert.ok(s.entries.some((e) => e.phrase.includes('stick')));
    const i = await store.searchVocabulary({ intensity: 10, language: 'en' });
    assert.ok(i.entries.every((e) => e.minIntensity <= 10 && e.maxIntensity >= 10));
  });

  test('usage is counted in memory and written in one statement', async () => {
    const [a] = await store.loadVocabulary();
    store.recordUsage([a.id, a.id, 'not-an-entry']);
    await store.flushUsage();
    const { rows } = await client.query(`SELECT usage_count, last_used_at FROM racingcoach."BroadcastVocabulary" WHERE id = $1`, [a.id]);
    assert.equal(Number(rows[0].usage_count), 2);
    assert.ok(rows[0].last_used_at);
  });

  test('import, refusal of bad rows, export and duplicates', async () => {
    const result = await store.importEntries([
      { id: 'en.overtaking.import-test', language: 'en', category: 'overtaking', phrase: 'Makes the move stick', evidence: 'positionChange|position', minIntensity: '4' },
      { language: 'xx', category: 'overtaking', phrase: 'nope' },
      { language: 'en', category: 'notACategory', phrase: 'nope' },
    ]);
    assert.equal(result.written, 1);
    assert.deepEqual(result.refused.map((r) => r.error), ['language', 'category']);
    const exported = await store.exportVocabulary();
    const imported = exported.find((e) => e.id === 'en.overtaking.import-test');
    assert.deepEqual(imported.evidence, ['positionChange', 'position']);
    assert.equal(imported.minIntensity, 4);
    const groups = await store.duplicateGroups();
    assert.ok(groups.some((g) => g.ids.includes('en.overtaking.import-test')), 'the imported phrase duplicates the seed one');
    assert.ok(await store.deleteEntry('en.overtaking.import-test'));
  });

  test('settings are saved checked and read back', async () => {
    const saved = await store.setIntelSettings({ rollout: 'admins', repetition: { similarityThreshold: 0.7 }, personalities: { lead: { extraPrompt: 'x'.repeat(3000) } } }, null);
    assert.equal(saved.rollout, 'admins');
    globalThis.broadcastIntelStore.settings = null;
    const read = await store.getIntelSettings();
    assert.equal(read.repetition.similarityThreshold, 0.7);
    assert.equal(read.personalities.lead.extraPrompt.length, 2000);
  });

  test('Testing Lab runs are kept, newest first', async () => {
    await store.saveQualityRun({ scenario: 'leadBattle', language: 'en', model: null, engine: 'intel', metrics: { scores: { overall: 90 } }, lines: [] });
    await store.saveQualityRun({ scenario: 'quiet', language: 'de', model: 'gpt-4o-mini', engine: 'legacy', metrics: { scores: { overall: 80 } }, lines: [] });
    const runs = await store.recentQualityRuns(5);
    assert.equal(runs[0].scenario, 'quiet');
    assert.equal(runs[1].metrics.scores.overall, 90);
  });
});
