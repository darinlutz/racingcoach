// Held-out AI Model Evaluation (Phase 10). Pure: scores recorded candidate answers against gold text.
// Never calls a cloud model. Never writes AI Model Control or Production Routing. Never auto-promotes.

export type ModelCase = {
  id: string;
  expected: string;
  candidate: string;
  mustNotContain: string[];
};

export type ModelFixture = {
  id: string;
  synthetic: true;
  candidateLabel: string;
  cases: ModelCase[];
};

export type ModelCaseScore = {
  id: string;
  score: number;
  bannedHit: boolean;
};

export type ModelEval = {
  fixtureId: string;
  synthetic: true;
  candidateLabel: string;
  cases: number;
  score: number;
  details: ModelCaseScore[];
  promoted: false;
  routingUnchanged: true;
};

const words = (text: string): string[] =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2);

export function parseModelFixture(raw: unknown): ModelFixture | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'model fixture missing' };
  const value = raw as Record<string, unknown>;
  if (value.synthetic !== true) return { error: 'model fixture must be synthetic' };
  if (typeof value.id !== 'string' || !value.id.trim()) return { error: 'model fixture id' };
  if (typeof value.candidateLabel !== 'string' || !value.candidateLabel.trim()) return { error: 'model fixture candidate' };
  if (!Array.isArray(value.cases) || value.cases.length < 1) return { error: 'model fixture cases' };
  const cases: ModelCase[] = [];
  for (const item of value.cases) {
    if (!item || typeof item !== 'object') return { error: 'model fixture case' };
    const row = item as Record<string, unknown>;
    if (typeof row.id !== 'string' || !row.id.trim()) return { error: 'model fixture case id' };
    if (typeof row.expected !== 'string' || !row.expected.trim()) return { error: 'model fixture expected' };
    if (typeof row.candidate !== 'string') return { error: 'model fixture candidate text' };
    const banned = Array.isArray(row.mustNotContain) ? row.mustNotContain : [];
    if (!banned.every((s) => typeof s === 'string')) return { error: 'model fixture mustNotContain' };
    cases.push({
      id: row.id.trim().slice(0, 80),
      expected: row.expected.trim().slice(0, 2000),
      candidate: row.candidate.slice(0, 4000),
      mustNotContain: banned.map((s) => s.trim()).filter(Boolean).slice(0, 20),
    });
  }
  return {
    id: value.id.trim().slice(0, 80),
    synthetic: true,
    candidateLabel: value.candidateLabel.trim().slice(0, 80),
    cases,
  };
}

export function scoreModelCase(item: ModelCase): ModelCaseScore {
  const candidate = item.candidate.toLowerCase();
  const bannedHit = item.mustNotContain.some((s) => candidate.includes(s.toLowerCase()));
  if (bannedHit) return { id: item.id, score: 0, bannedHit: true };
  const gold = new Set(words(item.expected));
  if (gold.size === 0) return { id: item.id, score: candidate.trim() ? 0 : 100, bannedHit: false };
  const got = new Set(words(item.candidate));
  let hit = 0;
  for (const w of gold) if (got.has(w)) hit += 1;
  return { id: item.id, score: Math.round((100 * hit) / gold.size), bannedHit: false };
}

export function evaluateModels(fixture: ModelFixture): ModelEval {
  const details = fixture.cases.map(scoreModelCase);
  const score = Math.round(details.reduce((sum, d) => sum + d.score, 0) / details.length);
  return {
    fixtureId: fixture.id,
    synthetic: true,
    candidateLabel: fixture.candidateLabel,
    cases: details.length,
    score,
    details,
    promoted: false,
    routingUnchanged: true,
  };
}

export function sanitizeModelPayload(): Record<string, unknown> {
  return { pipeline: 'model', synthetic: true, promoted: false };
}
