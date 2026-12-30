'use client';

import LocalTime from '@/components/LocalTime';
import { useLanguage } from '@/components/LanguageProvider';
import type { ViewEvent } from '@/lib/raceDirector/edits';
import { reviewDetector } from '@/lib/raceDirector/review';
import type { RaceDetails } from '@/lib/raceDirector/store';
import { card, EventIcon, useRaceWords } from './raceWords';

// The diagnostic mode: how detection did on this race, from the driver's answers to "Was it right?" and iRacing's own
// figures, and what the analysis took
export default function DetectorCheck({ race, events }: { race: RaceDetails; events: ViewEvent[] }) {
  const { plural } = useLanguage();
  const { text, fmt, number, nameOf } = useRaceWords(race.meta.drivers);
  const words = text.review;
  const own = race.meta.results.find((r) => r.carIdx === race.meta.playerCarIdx);
  const review = reviewDetector(events, race.summary, { finishPosition: own?.classPosition ?? null, incidentPoints: own?.incidents ?? null });
  const total = review.types.reduce((n, r) => n + r.found, 0);
  const value = (n: number | null) => (n == null ? words.unknown : number(n));
  const th = 'px-3 py-2 font-medium';
  return (
    <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
      <section className={card} aria-label={words.title}>
        <h2 className="text-lg font-semibold">{words.title}</h2>
        <p className="mt-1 text-sm text-muted-foreground">{words.intro}</p>
        <p className="mt-3 text-sm font-semibold">
          {review.reviewed === 0 ? words.none : `${fmt(words.reviewed, { n: number(review.reviewed), total: number(total) })} · ${fmt(words.precision, { pct: number(Math.round(review.precision! * 100)) })}`}
        </p>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-sm tabular-nums">
            <thead className="bg-secondary text-left text-xs text-muted-foreground"><tr><th className={th}>{words.type}</th><th className={`${th} text-right`}>{words.found}</th><th className={`${th} text-right`}>{words.right}</th><th className={`${th} text-right`}>{words.wrong}</th><th className={`${th} text-right`}>{words.missed}</th></tr></thead>
            <tbody>
              {review.types.map((row) => (
                <tr key={row.type} className="border-t border-border">
                  <td className="flex items-center gap-2 px-3 py-1.5"><EventIcon event={{ type: row.type, subtype: null, car: null, others: [] }} me={null} size={18} />{nameOf(row.type)}</td>
                  {[row.found, row.right, row.wrong, row.added].map((n, i) => <td key={i} className={`px-3 py-1.5 text-right ${n === 0 ? 'text-muted-foreground' : ''}`}>{number(n)}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <div className="space-y-4">
        <section className={card} aria-label={words.checks}>
          <h2 className="mb-2 font-semibold">{words.checks}</h2>
          {review.checks.map((check) => (
            <div key={check.key} className="border-t border-border py-2 text-sm first-of-type:border-t-0">
              <p>{words[check.key]}</p>
              <p className="tabular-nums text-muted-foreground">
                {words.detected}: {value(check.detected)} · {words.official}: {value(check.official)}
                {check.detected != null && check.official != null && <strong className={`ml-2 ${check.detected === check.official ? 'text-positive' : 'text-bad-text'}`}>{check.detected === check.official ? words.agree : words.differ}</strong>}
              </p>
            </div>
          ))}
        </section>
        <section className={card} aria-label={words.technical}>
          <h2 className="mb-2 font-semibold">{words.technical}</h2>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm tabular-nums">
            <dt className="text-muted-foreground">{words.rules}</dt><dd>{race.summary?.detectorVersion ?? text.none}</dd>
            <dt className="text-muted-foreground">{words.took}</dt><dd>{race.analysis.ms == null ? text.none : fmt(words.ms, { n: number(race.analysis.ms) })}</dd>
            <dt className="text-muted-foreground">{words.size}</dt><dd>{number(race.analysis.bytes / 1e6, { maximumFractionDigits: 2 })} MB ({plural(race.analysis.chunks, words.parts)})</dd>
            <dt className="text-muted-foreground">{words.analyzedAt}</dt><dd>{race.analysis.at ? <LocalTime iso={race.analysis.at} format="dateTime" /> : text.none}</dd>
          </dl>
        </section>
      </div>
    </div>
  );
}
