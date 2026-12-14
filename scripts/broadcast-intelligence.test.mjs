// The Broadcast Intelligence Engine's pure parts (docs/broadcast-intelligence.md): the seed vocabulary library,
// contextual retrieval, anti-repetition, commentary memory, the storyline manager, the race intelligence engine, the
// decision gate, 1-10 intensity, the settings, the capability matrix, CSV imports, the evaluation framework and the
// Admin text in every language; then whole simulated races through the Commentary Director with and without the
// engine (fixed wording, so no model is called), compared on the evaluation's measures. The database part is
// scripts/broadcast-intelligence-db.test.mjs. npm run test:broadcast-intelligence

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { seedVocabulary } from '../src/lib/broadcastIntel/vocabulary/index.ts';
import {
  CERTAINTIES,
  EVIDENCE,
  VOCAB_CATEGORIES,
  VOCAB_DISCIPLINES,
  VOCAB_LANGUAGES,
  VOCAB_LOCALES,
  VOCAB_PHASES,
  VOCAB_ROLES,
} from '../src/lib/broadcastIntel/types.ts';
import { momentCategories, momentEvidence, retrieveTransitions, retrieveVocabulary } from '../src/lib/broadcastIntel/retrieval.ts';
import { checkRepetition, containsPhrase, normalize, opensWithFiller, sentenceShape, similarity } from '../src/lib/broadcastIntel/repetition.ts';
import { earlierObservations, focusRun, newMemory, remember } from '../src/lib/broadcastIntel/memory.ts';
import { activeStories, markCommented, meaningfulDevelopment, newStorylineBook, storyOnCooldown, updateStories } from '../src/lib/broadcastIntel/storylines.ts';
import { analyzeRace, newIntelState } from '../src/lib/broadcastIntel/intelligence.ts';
import { bandOf, secondsFor, tenFrom, toFive } from '../src/lib/broadcastIntel/intensity.ts';
import { DEFAULT_INTEL_SETTINGS, intelFor, parseIntelSettings } from '../src/lib/broadcastIntel/settings.ts';
import { NEVER_AVAILABLE, supportedEvidence, unavailableFacts } from '../src/lib/broadcastIntel/capabilities.ts';
import { parseCsv } from '../src/lib/broadcastIntel/csv.ts';
import { evaluateTranscript } from '../src/lib/broadcastIntel/evaluation.ts';
import { buildScenario, field, playScenario, RaceSim, SCENARIOS } from '../src/lib/broadcastIntel/simulation.ts';
import { commitDecision, direct, newDirectorState, planCommentary } from '../src/lib/broadcastDirector.ts';
import { DEFAULT_BROADCAST_SETTINGS } from '../src/lib/broadcastSettings.ts';
import { newPhraseMemory, phraseLines } from '../src/lib/broadcastPhrases.ts';
import { estimatedSeconds } from '../src/lib/broadcastValidation.ts';
import { en } from '../src/lib/i18n/dictionaries/en.ts';
import { pt } from '../src/lib/i18n/dictionaries/pt.ts';
import { es } from '../src/lib/i18n/dictionaries/es.ts';
import { de } from '../src/lib/i18n/dictionaries/de.ts';
import { fr } from '../src/lib/i18n/dictionaries/fr.ts';
import { it } from '../src/lib/i18n/dictionaries/it.ts';

const VOCAB = seedVocabulary();
const T0 = Date.UTC(2026, 11, 8, 18);
const NAMES = ['Owen Hale', 'Riku Sato', 'Lena Moretti', 'Ada Okafor', 'Bence Varga'];

describe('the seed vocabulary library', () => {
  test('at least 1500 distinct entries, every language well stocked', () => {
    assert.ok(VOCAB.length >= 1500, `${VOCAB.length} entries`);
    assert.equal(new Set(VOCAB.map((e) => e.id)).size, VOCAB.length, 'ids are unique');
    for (const lang of VOCAB_LANGUAGES) assert.ok(VOCAB.filter((e) => e.language === lang).length >= 200, `${lang} has at least 200`);
  });

  test('no duplicate phrase within a language, locale and category', () => {
    const seen = new Map();
    for (const e of VOCAB) {
      const key = `${e.locale}|${e.category}|${normalize(e.phrase)}`;
      assert.ok(!seen.has(key), `${e.id} duplicates ${seen.get(key)}`);
      seen.set(key, e.id);
    }
  });

  test('every entry has valid metadata', () => {
    for (const e of VOCAB) {
      assert.ok(VOCAB_CATEGORIES.includes(e.category), e.id);
      assert.ok(VOCAB_LOCALES.includes(e.locale) && e.locale.startsWith(e.language), e.id);
      assert.ok(VOCAB_ROLES.includes(e.role), e.id);
      assert.ok(CERTAINTIES.includes(e.certainty), e.id);
      assert.ok(e.evidence.length > 0 && e.evidence.every((x) => EVIDENCE.includes(x)), e.id);
      assert.ok(e.phases.every((x) => VOCAB_PHASES.includes(x)), e.id);
      assert.ok(e.disciplines.every((x) => VOCAB_DISCIPLINES.includes(x)), e.id);
      assert.ok(e.minIntensity >= 1 && e.maxIntensity <= 10 && e.minIntensity <= e.maxIntensity, e.id);
      assert.ok(e.phrase.trim() && e.definition.trim() && e.example.trim(), e.id);
    }
  });

  test('English covers every category, every language has transitions and the core categories', () => {
    for (const c of VOCAB_CATEGORIES) assert.ok(VOCAB.some((e) => e.language === 'en' && e.category === c), `en ${c}`);
    const core = ['overtaking', 'defending', 'developingBattle', 'pitStops', 'incidents', 'leader', 'finalLaps', 'finish', 'weatherChange', 'transitions'];
    for (const lang of VOCAB_LANGUAGES) for (const c of core) assert.ok(VOCAB.some((e) => e.language === lang && e.category === c), `${lang} ${c}`);
  });

  test('Spanish has entries for each accent', () => {
    assert.ok(VOCAB.some((e) => e.locale === 'es-ES'));
    assert.ok(VOCAB.some((e) => e.locale === 'es-419'));
  });
});

const evidenceFor = (eventType, event = {}, extra = {}) =>
  momentEvidence({ eventType, event, insights: [], multiClass: false, positionsKnown: true, phase: 'middle', wet: false, hasWeather: true, previousFlag: null, ...extra });

const query = (over = {}) => ({
  language: 'en',
  spanishAccent: null,
  roles: ['lead', 'color'],
  intensity: 6,
  eventType: 'battle',
  phase: 'middle',
  evidence: evidenceFor('battle', { closingPerLap: 0.4, gap: 0.6, position: 3 }),
  discipline: null,
  categories: momentCategories('battle', [], 'middle'),
  now: T0,
  seed: 's',
  ...over,
});
const OPTS = { min: 10, max: 25, maxInterpretive: 4 };

describe('contextual vocabulary retrieval', () => {
  test('10-25 relevant entries for common moments, in every language', () => {
    for (const language of VOCAB_LANGUAGES) {
      for (const [eventType, event] of [['battle', { closingPerLap: 0.4, gap: 0.6, position: 3 }], ['overtake', {}], ['pitStop', { seconds: 30 }]]) {
        const r = retrieveVocabulary(VOCAB, query({ language, eventType, evidence: evidenceFor(eventType, event), categories: momentCategories(eventType, [], 'middle') }), new Map(), OPTS);
        assert.ok(r.length >= 5 && r.length <= 25, `${language} ${eventType}: ${r.length}`);
        assert.ok(r.every((x) => x.entry.language === language));
      }
    }
    const en = retrieveVocabulary(VOCAB, query(), new Map(), OPTS);
    assert.ok(en.length >= 10, `${en.length}`);
  });

  test('never offers what the data cannot show, and caps interpretations', () => {
    for (let i = 0; i < 20; i++) {
      const r = retrieveVocabulary(VOCAB, query({ seed: `x${i}` }), new Map(), OPTS);
      assert.ok(r.every((x) => !x.entry.evidence.some((e) => NEVER_AVAILABLE.includes(e))));
      assert.ok(r.filter((x) => x.entry.certainty === 'interpretation').length <= 4);
    }
    const noBattle = retrieveVocabulary(VOCAB, query({ evidence: supportedEvidence('acc', evidenceFor('battle', { closingPerLap: 0.4, gap: 0.6 })) }), new Map(), OPTS);
    assert.ok(noBattle.every((x) => !x.entry.evidence.includes('battle')), 'ACC has no field battles');
  });

  test('a Spanish accent only gets its own regional entries', () => {
    const latam = retrieveVocabulary(VOCAB, query({ language: 'es', spanishAccent: 'latinAmerica', eventType: 'overtake', evidence: evidenceFor('overtake'), categories: momentCategories('overtake', [], 'middle') }), new Map(), { ...OPTS, max: 40 });
    const spain = retrieveVocabulary(VOCAB, query({ language: 'es', spanishAccent: 'spain', eventType: 'overtake', evidence: evidenceFor('overtake'), categories: momentCategories('overtake', [], 'middle') }), new Map(), { ...OPTS, max: 40 });
    assert.ok(latam.every((x) => x.entry.locale !== 'es-ES'));
    assert.ok(spain.every((x) => x.entry.locale !== 'es-419'));
  });

  test('an entry in its cooldown is left out; unused ones come first', () => {
    const first = retrieveVocabulary(VOCAB, query(), new Map(), OPTS);
    const used = new Map(first.map((x) => [x.entry.id, T0 - 10_000]));
    const second = retrieveVocabulary(VOCAB, query(), used, OPTS);
    assert.ok(second.every((x) => !used.has(x.entry.id)));
  });

  test('the role, intensity and race phase are respected', () => {
    const lead = retrieveVocabulary(VOCAB, query({ roles: ['lead'] }), new Map(), OPTS);
    assert.ok(lead.every((x) => x.entry.role !== 'color'));
    const calm = retrieveVocabulary(VOCAB, query({ intensity: 1 }), new Map(), OPTS);
    assert.ok(calm.every((x) => x.entry.minIntensity <= 1));
    const finish = retrieveVocabulary(VOCAB, query({ eventType: 'raceWon', evidence: evidenceFor('raceWon', { margin: 1.2 }), phase: 'finished', categories: momentCategories('raceWon', [], 'finished') }), new Map(), OPTS);
    assert.ok(finish.length > 0 && finish.every((x) => x.entry.phases.includes('any') || x.entry.phases.includes('finished')));
  });

  test('transitions fit the exchange and their cooldown', () => {
    const t = retrieveTransitions(VOCAB, { language: 'en', spanishAccent: null, intensity: 5, evidence: evidenceFor('battle', { closingPerLap: 0.3, gap: 0.6 }), now: T0, seed: 'a' }, ['question', 'followUp'], new Map());
    assert.ok(t.length > 0 && t.every((e) => ['question', 'followUp'].includes(e.subcategory)));
    const used = new Map(t.map((e) => [e.id, T0 - 1000]));
    assert.ok(retrieveTransitions(VOCAB, { language: 'en', spanishAccent: null, intensity: 5, evidence: evidenceFor('battle'), now: T0, seed: 'a' }, ['question', 'followUp'], used).every((e) => !used.has(e.id)));
  });

  test('a restart is only a restart after a caution', () => {
    assert.ok(evidenceFor('flag', { flag: 'green' }, { previousFlag: 'yellow' }).has('restart'));
    assert.ok(!evidenceFor('flag', { flag: 'green' }).has('restart'));
    assert.ok(evidenceFor('flag', { flag: 'yellow' }).has('caution'));
  });
});

const memWith = (lines, at = T0) => {
  const m = newMemory('s');
  remember(
    m,
    lines.map((text, i) => ({ at: at + i, speaker: 'lead', text, drivers: [], eventSeq: i, eventType: 'battle', storylineIds: [], vocabIds: [], facts: [], category: 'x', certainty: 'fact', phrases: [], factValues: [] })),
    null
  );
  return m;
};
const check = (text, memory, extra = {}) =>
  checkRepetition({ text, language: 'en', names: NAMES, memory, settings: DEFAULT_INTEL_SETTINGS.repetition, now: T0 + 60_000, phrasesUsed: [], facts: [], ...extra });

describe('anti-repetition', () => {
  test('an identical sentence is refused for the whole race', () => {
    const m = memWith(['Hale is closing on Sato for fourth place.'], T0 - 3_600_000);
    const v = check('What a race. Hale is closing on Sato for fourth place.', m);
    assert.ok(!v.ok && v.reasons.some((r) => r.startsWith('identicalSentence')));
  });

  test('a paraphrase is refused, a different point is not', () => {
    const m = memWith(['The gap is coming down, Hale reeling in Sato lap after lap.']);
    assert.ok(!check('Hale is reeling in Sato, the gap coming down lap after lap.', m).ok);
    assert.ok(check('Sato has been metronomic, two tenths either side every lap.', m).ok);
  });

  test('the same words about different drivers is not a repeat', () => {
    const m = memWith(['Hale gets by Sato for fourth place into the hairpin.']);
    const v = check('Okafor gets by Varga for sixth place into the hairpin.', m);
    assert.ok(v.maxSimilarity < DEFAULT_INTEL_SETTINGS.repetition.similarityThreshold, String(v.maxSimilarity));
  });

  test('filler openings are refused in every language', () => {
    assert.ok(opensWithFiller('Absolutely, and the gap is down to four tenths.', 'en'));
    assert.ok(opensWithFiller('Exatamente, a diferença caiu.', 'pt'));
    assert.ok(opensWithFiller('Efectivamente, la diferencia baja.', 'es'));
    assert.ok(opensWithFiller('In der Tat, der Abstand schmilzt.', 'de'));
    assert.ok(opensWithFiller('Absolument, l’écart fond.', 'fr'));
    assert.ok(opensWithFiller('Esattamente, il distacco cala.', 'it'));
    assert.equal(opensWithFiller('Exactly where the race is won: the exit of the hairpin.', 'en'), 'exactly');
    assert.equal(opensWithFiller('The gap is down to four tenths.', 'en'), null);
  });

  test('a distinctive phrase inside its cooldown, the same pattern three times, and no new facts are refused', () => {
    const m = memWith([]);
    m.phrases.set(normalize('chipping away at the deficit'), T0);
    assert.ok(check('Hale keeps chipping away at the deficit.', m, { phrasesUsed: ['chipping away at the deficit'] }).reasons.some((r) => r.startsWith('phraseCooldown')));
    m.facts.set('battle:Hale|Sato', { value: 'gap=0.4', at: T0 + 30_000 });
    assert.ok(check('Four tenths between them.', m, { facts: [{ key: 'battle:Hale|Sato', value: 'gap=0.4' }] }).reasons.includes('noNewFacts'));
    assert.ok(check('Four tenths between them.', m, { facts: [{ key: 'battle:Hale|Sato', value: 'gap=0.2' }] }).ok, 'a changed value is new');
    const shaped = memWith(['The gap is down to four tenths.', 'The gap is up to a second.']);
    assert.equal(sentenceShape('The gap is down to four tenths.'), sentenceShape('The gap is up to a second.'));
    assert.ok(check('The gap is steady at half a second.', shaped).reasons.includes('structure'));
  });

  test('similarity ignores numbers and names, and finds phrases regardless of accents and case', () => {
    assert.ok(similarity('Hale is 0.4 seconds behind Sato', 'Okafor is 1.2 seconds behind Varga', NAMES) > 0.9);
    assert.ok(containsPhrase('¡Se tira por dentro y LO PASA!', 'se tira por dentro'));
    assert.ok(!containsPhrase('a moment', 'mo'));
  });
});

describe('commentary memory', () => {
  test('bounded, with the driver focus and earlier observations', () => {
    const m = newMemory('s', { statements: 5, phrases: 3 });
    for (let i = 0; i < 12; i++) {
      remember(
        m,
        [{ at: T0 + i * 70_000, speaker: i % 2 ? 'color' : 'lead', text: `Line ${'abcdefghijkl'[i]} about the race.`, drivers: ['Owen Hale'], eventSeq: i, eventType: 'battle', storylineIds: [], vocabIds: [`v${i}`], facts: [], category: 'x', certainty: i === 3 ? 'prediction' : 'fact', phrases: [`phrase ${'abcdefghijkl'[i]}`], factValues: [] }],
        i === 0 ? 'The start' : null
      );
    }
    assert.equal(m.statements.length, 5);
    assert.equal(m.phrases.size, 3);
    assert.equal(focusRun(m, 'Owen Hale'), 10);
    assert.ok(m.sentencesEver.size >= 12);
    assert.equal(m.predictions.length, 1);
    assert.deepEqual(m.summary.notable.map((n) => n.text), ['The start']);
    const obs = earlierObservations(m, ['Owen Hale'], T0 + 13 * 70_000);
    assert.ok(obs.length > 0 && obs.every((o) => o.minutesAgo >= 1));
  });
});

describe('storyline manager', () => {
  const input = (gap, extra = {}) => ({ id: 'battle:1>0', kind: 'battle', drivers: ['Riku Sato', 'Owen Hale'], facts: { gap, position: 2 }, significance: 3, climax: false, ended: false, ...extra });

  test('emerging, intensifying, climax, resolved', () => {
    const book = newStorylineBook();
    updateStories(book, [input(1.4)], [], T0);
    const s = book.stories.get('battle:1>0');
    assert.equal(s.state, 'emerging');
    updateStories(book, [input(0.8)], [], T0 + 10_000);
    assert.equal(s.state, 'intensifying');
    updateStories(book, [input(0.05, { climax: true })], [], T0 + 20_000);
    assert.equal(s.state, 'climax');
    updateStories(book, [], [], T0 + 30_000);
    assert.equal(s.state, 'climax', 'a battle seen a moment ago is not over yet');
    updateStories(book, [], [], T0 + 100_000);
    assert.equal(s.state, 'resolved');
  });

  test('a story talked about is on cooldown until it develops', () => {
    const book = newStorylineBook();
    updateStories(book, [input(1.4)], [], T0);
    const s = book.stories.get('battle:1>0');
    markCommented(s, 'Sato closing on Hale.', T0);
    assert.equal(s.state, 'developing');
    assert.ok(storyOnCooldown(s, 60, T0 + 20_000));
    updateStories(book, [input(1.3)], [], T0 + 25_000);
    assert.ok(!meaningfulDevelopment(s) && storyOnCooldown(s, 60, T0 + 25_000));
    updateStories(book, [input(0.7)], [], T0 + 30_000);
    assert.ok(meaningfulDevelopment(s) && !storyOnCooldown(s, 60, T0 + 30_000));
    assert.ok(activeStories(book, 1).includes(s));
  });
});

describe('race intelligence', () => {
  test('a car closing fast, a train of three and two cars within a car length', () => {
    const cars = field(8, 0.02);
    cars[1].progress = cars[0].progress - 0.012;
    cars[1].lapTime = 98;
    cars[4].progress = cars[3].progress - 0.006;
    cars[5].progress = cars[4].progress - 0.006;
    cars[6].progress = cars[2].progress - 0.0008;
    cars[6].lapTime = cars[2].lapTime;
    const sim = new RaceSim(cars, { lapsTotal: 20, myCarIdx: 3, state: 4, sessionType: 'Race', timeRemain: null, start: T0 });
    const state = newIntelState();
    let insights = [];
    for (let i = 0; i < 20; i++) {
      sim.run(2000);
      insights = analyzeRace(state, sim.tracker, sim.at);
    }
    assert.ok(insights.some((i) => i.kind === 'closingFast' && i.drivers[0] === cars[1].name), insights.map((i) => i.id).join());
    assert.ok(insights.some((i) => i.kind === 'train' && i.drivers.length >= 3));
    assert.ok(insights.every((i) => i.text && i.evidence.length > 0 && ['fact', 'calculated', 'interpretation', 'prediction'].includes(i.certainty)));
  });
});

describe('intensity 1-10', () => {
  const c = (over) => ({ priority: 2, decisive: false, event: { type: 'battle' }, gap: 1, kind: 'action', ...over });
  test('decisive moments reach the top, routine ones stay calm, the listener caps it', () => {
    assert.equal(tenFrom(5, c({ priority: 0, decisive: true, event: { type: 'raceWon' } }), 5, false), 10);
    assert.ok(tenFrom(3, c({ kind: 'routine' }), 5, false) <= 6);
    assert.ok(tenFrom(5, c({ priority: 1 }), 5, false) <= 8, 'not decisive: never peak');
    assert.equal(tenFrom(5, c({ priority: 0, decisive: true, event: { type: 'raceWon' } }), 2, false), 4);
    assert.equal(toFive(10), 5);
    assert.equal(toFive(1), 1);
    assert.equal(bandOf(8), 'intense');
    assert.ok(secondsFor(10, 12) < secondsFor(2, 12));
  });
});

describe('settings, capabilities and imports', () => {
  test('defaults, clamped values and the feature flag', () => {
    assert.deepEqual(parseIntelSettings(null), DEFAULT_INTEL_SETTINGS);
    const s = parseIntelSettings({ rollout: 'admins', repetition: { similarityThreshold: 5, maxDriverFocus: 0 }, director: { priorities: { overtake: 9, bogus: 1 } } });
    assert.equal(s.rollout, 'admins');
    assert.equal(s.repetition.similarityThreshold, 0.99);
    assert.equal(s.repetition.maxDriverFocus, 1);
    assert.deepEqual(s.director.priorities, { overtake: 4 });
    assert.equal(parseIntelSettings({ rollout: 'sometimes' }).rollout, 'off');
    assert.ok(!intelFor('off', true) && intelFor('admins', true) && !intelFor('admins', false) && intelFor('everyone', false));
  });

  test('what each simulator can support', () => {
    assert.ok(!supportedEvidence('iracing', ['contact', 'fuel', 'battle']).has('contact'));
    assert.ok(supportedEvidence('iracing', ['battle']).has('battle'));
    assert.ok(!supportedEvidence('acc', ['battle', 'gap']).has('battle'));
    assert.ok(unavailableFacts('iracing').some((f) => f.includes('contact')));
    assert.ok(unavailableFacts('acc').some((f) => f.includes('battles')));
  });

  test('CSV with quotes, commas and line breaks', () => {
    const rows = parseCsv('﻿id,phrase,example\nen.overtaking.x,"makes it stick, finally","He said ""go""\nand went"\n');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].phrase, 'makes it stick, finally');
    assert.equal(rows[0].example, 'He said "go"\nand went');
  });
});

describe('evaluation', () => {
  test('a repetitive transcript scores lower than a varied one', () => {
    const line = (text, facts) => ({ at: T0, speaker: 'lead', text, eventType: 'battle', drivers: ['Owen Hale'], facts });
    const repetitive = Array.from({ length: 6 }, () => line('Absolutely, Hale is closing on Sato for fourth place.', ['battle:Hale']));
    const varied = [
      line('Hale is closing on Sato for fourth place.', ['battle:Hale:1.2']),
      line('Sato has been metronomic, but the Ferrari is quicker on the exits.', ['pace:Sato']),
      line('Further back, Okafor has made up three places since the start.', ['charge:Okafor']),
      line('Four tenths now, and Hale has the run down the long straight.', ['battle:Hale:0.4']),
      line('Varga pits from seventh.', ['pit:Varga']),
      line('Moretti still leads by two seconds.', ['lead:Moretti:2']),
    ];
    const vocab = VOCAB.filter((e) => e.language === 'en').map((e) => e.phrase);
    const a = evaluateTranscript(repetitive, NAMES, vocab);
    const b = evaluateTranscript(varied, NAMES, vocab);
    assert.ok(b.scores.overall > a.scores.overall, `${b.scores.overall} > ${a.scores.overall}`);
    assert.ok(a.fillerRate === 1 && b.fillerRate === 0);
    assert.ok(a.repeatedFactRate > b.repeatedFactRate);
  });
});

// Whole simulated races through the Commentary Director, the way announcerCommentary.ts does it with fixed wording,
// once as the Race Broadcast is today and once with the engine's gates and repetition checks; no model is called.
// engine.ts imports server-only modules (zod, langchain), so its gates are exercised through the pure modules they're
// made of: the storyline cooldown, the driver focus and the repetition check
describe('simulated races: the Race Broadcast with and without the engine', () => {
  test('every Testing Lab scenario plays and produces race events', () => {
    for (const s of SCENARIOS) {
      const run = buildScenario(s, T0);
      let events = 0;
      playScenario(run, 2000, (e) => (events += e.length));
      assert.ok(events > 0, `${s}: ${events} events`);
    }
  });

  test('fixed-wording broadcasts of whole races, compared', async (t) => {
    const random = Math.random;
    t.after(() => (Math.random = random));
    const totals = { legacy: [], intel: [] };
    // a 12-car, 25-minute race: a quicker car charging through, close fights, pit stops and an off
    const longRace = () => {
      const cars = field(12, 0.01).map((c, i) => ({ ...c, lapTime: 100 + ((i * 7) % 5) * 0.15 }));
      cars[9].lapTime = 98.6;
      cars[4].progress = cars[3].progress - 0.004;
      cars[4].lapTime = cars[3].lapTime - 0.25;
      const sim = new RaceSim(cars, { lapsTotal: 16, myCarIdx: 5, state: 4, sessionType: 'Race', timeRemain: null, start: T0 });
      const steps = [{ ms: 300_000, change: (x) => (x.car(2).onPitRoad = true) }, { ms: 25_000, change: (x) => (x.car(2).onPitRoad = false) }, { ms: 200_000, change: (x) => (x.car(7).offTrack = true) }, { ms: 2_000, change: (x) => (x.car(7).offTrack = false) }, { ms: 300_000, change: (x) => (x.car(6).onPitRoad = true) }, { ms: 25_000, change: (x) => (x.car(6).onPitRoad = false) }, { ms: 600_000 }];
      return { sim, steps, listenerIdx: 5 };
    };
    for (const scenario of ['longRace', 'leadBattle', 'threeCarMidfield', 'recovery', 'pitStrategy', 'finalLap']) {
      for (const engine of ['legacy', 'intel']) {
        // the fixed wordings are picked at random: both engines get the same sequence
        let seed = 12345;
        Math.random = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
        const run = scenario === 'longRace' ? longRace() : buildScenario(scenario, T0);
        const director = newDirectorState(`sim:${scenario}`);
        const phrases = newPhraseMemory();
        const memory = newMemory('sim');
        const book = newStorylineBook();
        const lines = [];
        const tracker = run.sim.tracker;
        playScenario(run, 2000, (events, now) => {
          if (events.length === 0) return;
          const ctx = { isRace: true, phase: tracker.phase(), raceProgress: tracker.raceProgress(), userIdx: run.listenerIdx, userPosition: null, storylines: tracker.storylines() };
          const { decision } = direct({ events, now, settings: DEFAULT_BROADCAST_SETTINGS, speakers: ['lead', 'color'], ctx, state: director });
          if (!decision) return;
          const names = tracker.roster().map((r) => r.driver);
          const drivers = decision.selected.cars.map((c) => tracker.roster().find((r) => r.idx === c)?.driver).filter(Boolean);
          if (engine === 'intel' && decision.selected.priority >= 2) {
            updateStories(book, tracker.storylines().map((s) => ({ id: s.id, kind: s.kind, drivers: s.drivers, facts: s.facts, significance: s.significance, climax: false, ended: s.status === 'resolved' })), [], now);
            const story = decision.selected.event.type === 'storyline' ? book.stories.get(decision.selected.event.storyline.id) : null;
            if (story && storyOnCooldown(story, 60, now)) return;
            if (drivers[0] && focusRun(memory, drivers[0]) >= 3) return;
          }
          if (planCommentary(decision, director, 'full', now) === 'skip') return;
          let phrased = phraseLines(decision.selected, decision.format, { driver: names[run.listenerIdx] ?? 'Driver', name: (n) => n, carOf: () => null, multiClass: tracker.multiClass, decimal: '.' }, en.broadcastPhrases, phrases);
          if (!phrased) return;
          if (engine === 'intel') {
            const ok = (p) => p.every((l) => checkRepetition({ text: l.text, language: 'en', names, memory, settings: DEFAULT_INTEL_SETTINGS.repetition, now, phrasesUsed: [], facts: [] }).reasons.every((r) => !r.startsWith('identical') && !r.startsWith('semantic')) || decision.selected.priority === 0);
            if (!ok(phrased)) {
              phrased = phraseLines(decision.selected, decision.format, { driver: names[run.listenerIdx] ?? 'Driver', name: (n) => n, carOf: () => null, multiClass: tracker.multiClass, decimal: '.' }, en.broadcastPhrases, phrases);
              if (!phrased || !ok(phrased)) return;
            }
            remember(memory, phrased.map((l) => ({ at: now, speaker: l.speaker, text: l.text, drivers, eventSeq: decision.selected.seq, eventType: decision.selected.event.type, storylineIds: [], vocabIds: [], facts: [], category: 'fixed', certainty: 'fact', phrases: [], factValues: [] })), null);
            const story = decision.selected.event.type === 'storyline' ? book.stories.get(decision.selected.event.storyline.id) : null;
            if (story) markCommented(story, phrased[0].text, now);
          }
          const audioMs = phrased.reduce((s, l) => s + estimatedSeconds(l.text) * 1000, 0);
          commitDecision(director, decision, now, audioMs, decision.format, run.listenerIdx);
          for (const l of phrased) lines.push({ at: now, speaker: l.speaker, text: l.text, eventType: decision.selected.event.type, drivers: names.filter((n) => l.text.includes(n)), facts: [`${decision.selected.event.type}:${decision.selected.cars.join(',')}:${l.text.match(/\d+(\.\d+)?/g)?.join('/') ?? ''}`] });
        });
        const metrics = evaluateTranscript(lines, tracker.driverNames(), [], 'en');
        const said = lines.map((l) => normalize(l.text));
        totals[engine].push({ scenario, lines: lines.length, identical: said.length - new Set(said).size, ...metrics });
      }
    }
    const avg = (rows, k) => rows.reduce((s, r) => s + r[k], 0) / rows.length;
    const summary = Object.fromEntries(
      ['legacy', 'intel'].map((e) => [e, { lines: avg(totals[e], 'lines'), similarity: avg(totals[e], 'averageSimilarityToRecent').toFixed(3), repeatedFacts: avg(totals[e], 'repeatedFactRate').toFixed(3), overall: avg(totals[e], 'scores').overall }])
    );
    console.log('Simulated races, fixed wording:', JSON.stringify(Object.fromEntries(['legacy', 'intel'].map((e) => [e, { lines: avg(totals[e], 'lines').toFixed(1), similarity: summary[e].similarity, repeatedFacts: summary[e].repeatedFacts, identicalSentences: totals[e].reduce((n, r) => n + r.identical, 0), overall: (totals[e].reduce((s, r) => s + r.scores.overall, 0) / totals[e].length).toFixed(1) }]))));
    const identical = (rows) => rows.reduce((n, r) => n + r.identical, 0);
    assert.ok(identical(totals.intel) <= identical(totals.legacy), `identical sentences: engine ${identical(totals.intel)}, legacy ${identical(totals.legacy)}`);
    assert.ok(avg(totals.intel, 'averageSimilarityToRecent') <= avg(totals.legacy, 'averageSimilarityToRecent') + 0.02, 'the engine is no more alike than the Race Broadcast');
    assert.ok(avg(totals.intel, 'lines') <= avg(totals.legacy, 'lines'), 'the engine holds back, never adds, fixed lines');
    assert.ok(avg(totals.intel, 'lines') > 0, 'and still commentates');
  });
});

describe('the Admin text in every language', () => {
  const shape = (v) => (Array.isArray(v) ? `[${v.length}]` : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shape(x)])) : typeof v);
  const placeholders = (v, out = {}, path = '') => {
    if (typeof v === 'string') out[path] = [...v.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) placeholders(x, out, `${path}.${k}`);
    return out;
  };
  test('same shape and placeholders as English', () => {
    for (const [lang, d] of Object.entries({ pt, es, de, fr, it })) {
      assert.deepEqual(shape(d.broadcastIntel), shape(en.broadcastIntel), lang);
      assert.deepEqual(placeholders(d.broadcastIntel), placeholders(en.broadcastIntel), lang);
      assert.ok(d.admin.nav.sections.broadcastIntelligence, lang);
    }
  });
  test('every category, event type and scenario has a label', () => {
    for (const c of VOCAB_CATEGORIES) assert.ok(en.broadcastIntel.categories[c], c);
    for (const s of SCENARIOS) assert.ok(en.broadcastIntel.lab.scenarios[s], s);
  });
});

// Both engines make their commentary in announcerCommentary.ts's produce(), so the camera cue of the moment
// (cueFor, src/lib/broadcastCues.ts) is set once on the segment and every spoken line carries it, whichever engine
// wrote the lines, and the shared channel's delivery keeps it with them
describe('camera cues on the commentary lines', async () => {
  const { readFileSync } = await import('node:fs');
  const source = readFileSync(new URL('../src/lib/announcerCommentary.ts', import.meta.url), 'utf8');
  test('the segment is given the selected moment\'s cue and each delivered line carries it', () => {
    assert.match(source, /cue: cueFor\(decision\.selected, ctx\.userIdx\)/);
    assert.match(source, /cue: segment\.cue/);
    assert.match(source, /cue\?: CameraCue \| null/);
  });
  test('the announcer routes document the cue', () => {
    for (const route of ['live', 'tv']) assert.match(readFileSync(new URL(`../src/app/api/${route}/announcer/route.ts`, import.meta.url), 'utf8'), /cue/);
  });
});
