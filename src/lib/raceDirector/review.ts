import type { ViewEvent } from './edits.ts';
import type { EventType, RaceSummary } from './types.ts';

// How well the detector did, against someone who watched the race: the verdicts they gave, and what they had to add. Pure.

export type DetectorReview = {
  types: { type: EventType; found: number; right: number; wrong: number; added: number }[];
  reviewed: number;
  // Of the reviewed ones, how many were right; null with none reviewed
  precision: number | null;
  // Checks that need nobody: the driver's figures as detected against iRacing's own
  checks: { key: 'finishPosition' | 'incidentPoints'; detected: number | null; official: number | null }[];
};

export function reviewDetector(events: ViewEvent[], summary: RaceSummary | null, official: { finishPosition: number | null; incidentPoints: number | null }): DetectorReview {
  const types = new Map<EventType, DetectorReview['types'][number]>();
  for (const event of events) {
    const type = event.source.type;
    let row = types.get(type);
    if (!row) types.set(type, (row = { type, found: 0, right: 0, wrong: 0, added: 0 }));
    if (event.custom) row.added++;
    else {
      row.found++;
      // Saying it was something else says it was wrong
      if (event.edits.verdict === 'wrong' || (event.edits.type && event.edits.type !== type)) row.wrong++;
      else if (event.edits.verdict === 'right') row.right++;
    }
  }
  const list = [...types.values()].sort((a, b) => b.found - a.found);
  const right = list.reduce((n, r) => n + r.right, 0);
  const reviewed = right + list.reduce((n, r) => n + r.wrong, 0);
  const points = events.filter((e) => !e.custom && e.involvesUser && e.incidentPoints != null).reduce((n, e) => n + e.incidentPoints!, 0);
  const finish = events.find((e) => !e.custom && e.source.type === 'finish' && e.involvesUser)?.after?.inClass ?? null;
  return {
    types: list, reviewed, precision: reviewed > 0 ? right / reviewed : null,
    checks: [
      { key: 'finishPosition', detected: finish, official: official.finishPosition },
      { key: 'incidentPoints', detected: summary && !summary.missing.includes('incidentCount') ? points : null, official: official.incidentPoints },
    ],
  };
}
