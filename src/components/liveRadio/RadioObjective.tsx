'use client';

import type { LiveRadioText } from '@/lib/i18n/dictionaries/liveRadioText';
import type { ObjectiveView } from '@/lib/liveRadio/radioDesk';

// The Live Radio tab's Current Coaching Objective (docs/live-radio.md, Coaching intelligence): the one pattern the
// engineer is working on with the driver, found across laps (never one bad lap), and how it has gone since it was said.
// Only measured figures are shown; the engineer says the advice itself, in the driver's language.

const STATUS_COLORS: Record<ObjectiveView['status'], string> = {
  identified: 'bg-zinc-500',
  communicated: 'bg-sky-500',
  monitoring: 'bg-violet-500',
  improving: 'bg-emerald-500',
  achieved: 'bg-emerald-600',
  reassessment: 'bg-amber-500',
};

export default function RadioObjective({ text, objective }: { text: LiveRadioText; objective: ObjectiveView | null }) {
  const t = text.objective;
  const max = objective ? Math.max(objective.lossPerLap, ...objective.trend, 0.01) : 1;
  return (
    <section className="rounded-xl border border-border bg-card p-4">
      <h3 className="text-sm font-bold uppercase tracking-widest text-foreground">{t.title}</h3>
      {!objective ? (
        <p className="mt-3 text-sm text-muted-foreground">{t.none}</p>
      ) : (
        <div className="mt-3 space-y-1.5 text-sm">
          <div className="flex items-center justify-between gap-3">
            <span className="text-muted-foreground">{t.corner}</span>
            <span className="font-semibold text-foreground">{objective.area}</span>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-muted-foreground">{t.issue}</span>
            <span className="text-right text-foreground">{t.causes[objective.cause as keyof typeof t.causes] ?? objective.cause}</span>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-muted-foreground">{t.loss}</span>
            <span className="font-mono text-foreground">
              {t.lossValue.replace('{seconds}', objective.lossPerLap.toFixed(2)).replace('{laps}', String(objective.lapsObserved))}
            </span>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-muted-foreground">{t.status}</span>
            <span className="flex items-center gap-2 font-semibold text-foreground">
              <span className={`h-2.5 w-2.5 rounded-full ${STATUS_COLORS[objective.status]}`} aria-hidden />
              {t.statuses[objective.status]}
            </span>
          </div>
          {objective.trend.length > 0 && (
            <div>
              <p className="text-xs text-muted-foreground">{t.trend}</p>
              <div className="mt-1 flex h-10 items-end gap-1" aria-hidden>
                <span className="w-3 rounded-sm bg-zinc-500" style={{ height: `${Math.max(8, (objective.lossPerLap / max) * 100)}%` }} />
                {objective.trend.map((loss, i) => (
                  <span
                    key={i}
                    className={`w-3 rounded-sm ${loss < objective.lossPerLap * 0.6 ? 'bg-emerald-500' : 'bg-amber-500'}`}
                    style={{ height: `${Math.max(8, (Math.max(0, loss) / max) * 100)}%` }}
                    title={`${loss.toFixed(2)} s`}
                  />
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
