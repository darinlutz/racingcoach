import { hasTrackPosition } from '../trackPositions.ts';
import { englishWords } from '../i18n/englishWords.ts';
import type { Findings } from './findings.ts';

// Quality Assurance's deterministic checks (docs/agent-studio.md, Evaluation loops): measurable rules first, never one
// model grading another alone. Each failure comes back as feedback for the agent's next pass, and an output that
// didn't change since the last pass is reported so the loop stops rather than spinning.

export type CoachingOutput = {
  headline: string;
  recommendations: { area: string; evidenceIds: string[]; problem: string; fix: string }[];
  keepDoing?: string[];
};

export type QaVerdict = { pass: boolean; issues: string[]; feedback: string; unchanged: boolean; signature: string };

export const normalizeForRepeat = (value: unknown) => JSON.stringify(value ?? '').toLowerCase().replace(/\s+/g, ' ');

function verdict(issues: string[], signature: string, previous: string | undefined): QaVerdict {
  const unchanged = previous !== undefined && previous === signature;
  if (unchanged) issues = [...issues, 'The answer did not change since the last pass.'];
  return {
    pass: issues.length === 0,
    issues,
    feedback: issues.length ? `Fix these problems and answer again:\n- ${issues.join('\n- ')}` : '',
    unchanged,
    signature,
  };
}

export function checkCoaching(output: CoachingOutput, findings: Findings, options: { language: string; previous?: string; names?: string[] }): QaVerdict {
  const issues: string[] = [];
  const recs = Array.isArray(output?.recommendations) ? output.recommendations : [];
  if (recs.length < 1 || recs.length > 3) issues.push('Give 1 to 3 recommendations.');
  const areas = new Set(findings.areas.map((a) => a.area));
  const ids = new Map(findings.items.map((i) => [i.id, i.area]));
  for (const [i, rec] of recs.entries()) {
    const label = `Recommendation ${i + 1}`;
    if (!areas.has(rec.area)) issues.push(`${label} names "${rec.area}", which is not a measured focus area (${[...areas].join(', ')}).`);
    const evidence = Array.isArray(rec.evidenceIds) ? rec.evidenceIds : [];
    if (evidence.length === 0) issues.push(`${label} cites no evidence ID.`);
    for (const id of evidence) {
      if (!ids.has(id)) issues.push(`${label} cites ${id}, which is not a finding.`);
      else if (ids.get(id) !== rec.area) issues.push(`${label} cites ${id}, a finding about ${ids.get(id)}, not ${rec.area}.`);
    }
    if (!rec.fix?.trim() || !rec.problem?.trim()) issues.push(`${label} needs both a problem and a fix.`);
  }
  const texts = [output?.headline ?? '', ...recs.flatMap((r) => [r.problem ?? '', r.fix ?? '']), ...(output?.keepDoing ?? [])];
  if (texts.some((t) => hasTrackPosition(t))) issues.push('Never say where on the track something happens (no distance from the start/finish line or share of the lap); only changes relative to the fastest run.');
  if (options.language !== 'en') {
    const english = texts.flatMap((t) => englishWords(t, options.language, [...areas, ...(options.names ?? [])]));
    if (english.length) issues.push(`Answer only in the driver's language; these words are English: ${[...new Set(english)].slice(0, 8).join(', ')}.`);
  }
  return verdict(issues, normalizeForRepeat(output), options.previous);
}

export type SetupOutput = { rootCause: string; recommendation: string; parameters: string[]; expectedEffect: string; tradeoffs: string };

// allowedCheck: checkSetupAnswer's verdict on the recommendation text (server only, as it needs the car's
// capabilities), passed in so this stays pure
export function checkSetup(output: SetupOutput, options: { allowedOk: boolean; disallowed: string[]; fixed: boolean; previous?: string }): QaVerdict {
  const issues: string[] = [];
  if (!output?.recommendation?.trim()) issues.push('Give one primary recommendation.');
  if (!output?.rootCause?.trim()) issues.push('Say the root cause before the change.');
  if (!options.allowedOk) {
    issues.push(`${options.fixed ? 'This is a fixed setup: only in-car adjustments may change.' : 'These parameters can’t be changed on this car in this session:'} ${options.disallowed.join(', ')}.`);
  }
  if ([output?.recommendation, output?.expectedEffect].some((t) => t && hasTrackPosition(t))) issues.push('Never say where on the track something happens.');
  return verdict(issues, normalizeForRepeat(output), options.previous);
}
