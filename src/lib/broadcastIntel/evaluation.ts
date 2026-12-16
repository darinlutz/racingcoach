import { containsPhrase, contentTokens, normalize, opensWithFiller, similarity } from './repetition.ts';

// Automated commentary quality evaluation (docs/broadcast-intelligence.md): measures a broadcast transcript, from a
// live race, a replayed recording or a simulated race, on what can be measured without a judge: vocabulary diversity,
// repeated phrases and facts, new information, unsupported claims, stale lines, driver coverage, filler, intensity
// fit, latency and cost, rolled up into 0-100 dimension scores. The Testing Lab adds an AI judge's scores for what
// can't be counted (authenticity, insight, personality, naturalness, dialect). Pure.

export type EvaluatedLine = {
  at: number;
  speaker: 'lead' | 'color' | 'reporter';
  text: string;
  eventType: string;
  drivers: string[];
  // Fact keys the line gave (e.g. "pos:Hale:4", "gap:Hale>Sato:0.4")
  facts: string[];
  // The line failed the factual check (a name or number it wasn't given, or a place on track)
  unsupported?: boolean;
  // Played after its event expired
  stale?: boolean;
  intensity?: number;
  // The intensity the moment called for, when known
  expectedIntensity?: number;
  latencyMs?: number;
  costUsd?: number;
};

export type QualityMetrics = {
  lines: number;
  words: number;
  uniqueWordRatio: number;
  vocabularyPhrasesUsed: number;
  distinctVocabularyPhrases: number;
  repeatedPhrasePer100: number;
  repeatedFactRate: number;
  newInformationRate: number;
  unsupportedRate: number;
  staleRate: number;
  driverCoverage: number;
  fillerRate: number;
  averageSimilarityToRecent: number;
  openingDiversity: number;
  intensityFit: number | null;
  averageLatencyMs: number | null;
  totalCostUsd: number;
  scores: { lexicalDiversity: number; repetition: number; newInformation: number; factualAccuracy: number; timeliness: number; coverage: number; naturalness: number; overall: number };
};

const pct = (n: number) => Math.round(Math.max(0, Math.min(1, n)) * 100);

// fieldDrivers: everyone in the session; vocabulary: the library's phrases in the transcript's language
export function evaluateTranscript(lines: EvaluatedLine[], fieldDrivers: string[], vocabulary: string[], language = 'en'): QualityMetrics {
  const words = lines.flatMap((l) => normalize(l.text).split(' ').filter((w) => w && w !== '#'));
  const used = lines.flatMap((l) => vocabulary.filter((p) => containsPhrase(l.text, p)));
  // Repeated 4-word sequences of content words across the transcript
  const grams = new Map<string, number>();
  for (const l of lines) {
    const t = contentTokens(l.text, fieldDrivers);
    const seen = new Set<string>();
    for (let i = 0; i + 4 <= t.length; i++) {
      const g = t.slice(i, i + 4).join(' ');
      if (seen.has(g)) continue;
      seen.add(g);
      grams.set(g, (grams.get(g) ?? 0) + 1);
    }
  }
  const repeatedGrams = [...grams.values()].filter((n) => n > 1).reduce((s, n) => s + n - 1, 0);
  const factSeen = new Set<string>();
  let repeatedFacts = 0;
  let factsTotal = 0;
  let withNew = 0;
  for (const l of lines) {
    let fresh = false;
    for (const f of l.facts) {
      factsTotal++;
      if (factSeen.has(f)) repeatedFacts++;
      else {
        fresh = true;
        factSeen.add(f);
      }
    }
    if (fresh) withNew++;
  }
  let simSum = 0;
  let simN = 0;
  lines.forEach((l, i) => {
    const prior = lines.slice(Math.max(0, i - 10), i);
    if (prior.length === 0) return;
    simSum += Math.max(...prior.map((p) => similarity(l.text, p.text, fieldDrivers)));
    simN++;
  });
  const openings = lines.map((l) => normalize(l.text).split(' ').slice(0, 3).join(' '));
  const mentioned = new Set(lines.flatMap((l) => l.drivers));
  const fits = lines.filter((l) => l.intensity !== undefined && l.expectedIntensity !== undefined);
  const latencies = lines.map((l) => l.latencyMs).filter((n): n is number => typeof n === 'number');
  const n = Math.max(1, lines.length);
  const m = {
    lines: lines.length,
    words: words.length,
    uniqueWordRatio: words.length ? new Set(words).size / words.length : 0,
    vocabularyPhrasesUsed: used.length,
    distinctVocabularyPhrases: new Set(used.map(normalize)).size,
    repeatedPhrasePer100: (repeatedGrams / n) * 100,
    repeatedFactRate: factsTotal ? repeatedFacts / factsTotal : 0,
    newInformationRate: withNew / n,
    unsupportedRate: lines.filter((l) => l.unsupported).length / n,
    staleRate: lines.filter((l) => l.stale).length / n,
    driverCoverage: fieldDrivers.length ? mentioned.size / fieldDrivers.length : 0,
    fillerRate: lines.filter((l) => opensWithFiller(l.text, language)).length / n,
    averageSimilarityToRecent: simN ? simSum / simN : 0,
    openingDiversity: lines.length ? new Set(openings).size / lines.length : 1,
    intensityFit: fits.length ? 1 - fits.reduce((s, l) => s + Math.abs(l.intensity! - l.expectedIntensity!), 0) / (fits.length * 9) : null,
    averageLatencyMs: latencies.length ? latencies.reduce((s, x) => s + x, 0) / latencies.length : null,
    totalCostUsd: lines.reduce((s, l) => s + (l.costUsd ?? 0), 0),
  };
  const scores = {
    lexicalDiversity: pct(0.5 * Math.min(1, m.uniqueWordRatio / 0.6) + 0.5 * m.openingDiversity),
    repetition: pct(1 - Math.min(1, m.repeatedPhrasePer100 / 50) * 0.5 - m.averageSimilarityToRecent * 0.5),
    newInformation: pct(m.newInformationRate * 0.7 + (1 - m.repeatedFactRate) * 0.3),
    factualAccuracy: pct(1 - m.unsupportedRate),
    timeliness: pct(1 - m.staleRate),
    coverage: pct(Math.min(1, m.driverCoverage / 0.5)),
    naturalness: pct(1 - m.fillerRate * 2),
    overall: 0,
  };
  scores.overall = Math.round(
    scores.lexicalDiversity * 0.15 + scores.repetition * 0.2 + scores.newInformation * 0.2 + scores.factualAccuracy * 0.2 + scores.timeliness * 0.1 + scores.coverage * 0.05 + scores.naturalness * 0.1
  );
  return { ...m, scores };
}

// The dimensions only a judge can score (1-5 each), asked of a model in the Testing Lab
export const JUDGED_DIMENSIONS = ['motorsportAuthenticity', 'technicalInsight', 'narrativeContinuity', 'personalityConsistency', 'conversationalNaturalness', 'appropriateIntensity', 'languageQuality'] as const;
export type JudgedDimension = (typeof JUDGED_DIMENSIONS)[number];
