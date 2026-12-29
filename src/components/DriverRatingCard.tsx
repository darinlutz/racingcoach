import Link from 'next/link';
import { ArrowDownRight, ArrowRight, ArrowUpRight, ChevronDown, ClipboardList, Gauge, MessageSquareQuote } from 'lucide-react';
import LocalTime from '@/components/LocalTime';
import type { Classification } from '@/lib/driverRating/config';
import { fallbackAssessment, limitText, reasonText, recommendationText, type FormatContext } from '@/lib/driverRating/format';
import type { DriverRatingView } from '@/lib/driverRating/view';
import type { DriverRatingText } from '@/lib/i18n/dictionaries/driverRatingText';
import { fmt } from '@/lib/i18n/languages';
import type { Units } from '@/lib/units';

// My Dashboard's Driver Rating card (docs/driver-rating.md), between Last On Track and My Racing Statistics: the
// rating, its classification on the 1-10 scale, the change, confidence, the categories with their detail, the Coach's
// Assessment, What to Work On and the history. Everything comes from the precomputed view (src/lib/driverRating/view.ts);
// nothing here calculates a rating. Server rendered; the category detail opens with <details>, so no script is needed.

// Each classification's color (dashboard.css): red, orange, yellow, lime, green, emerald, teal
export const BAND_CLASS: Record<Classification, string> = {
  rookie: 'band-rookie',
  novice: 'band-novice',
  intermediate: 'band-intermediate',
  advanced: 'band-advanced',
  highlySkilled: 'band-highly-skilled',
  expert: 'band-expert',
  elite: 'band-elite',
};

const position = (rating: number) => `${((Math.min(10, Math.max(1, rating)) - 1) / 9) * 100}%`;

function EmptyState({ title, hint, reasons }: { title: string; hint: string; reasons?: string[] }) {
  return (
    <div className="dash-card flex flex-col items-start gap-3 p-6 sm:p-8">
      <Gauge className="size-8 text-primary" strokeWidth={1.5} aria-hidden />
      <h3 className="font-display text-3xl font-bold uppercase">{title}</h3>
      <p className="max-w-2xl text-muted-foreground">{hint}</p>
      {reasons && reasons.length > 0 && (
        <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
          {reasons.map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Scale({ view, t, locale }: { view: Extract<DriverRatingView, { status: 'rated' }>; t: DriverRatingText; locale: string }) {
  const bands = view.bands;
  return (
    <div>
      <p className="dash-label mb-2 text-muted-foreground">{t.scale}</p>
      <div className="relative" role="img" aria-label={fmt(t.scaleMarker, { rating: view.displayed.toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) })}>
        <div className="flex h-3 overflow-hidden rounded-full">
          {bands.map((b, i) => {
            const end = i + 1 < bands.length ? bands[i + 1].min : 10;
            return <span key={b.band} className={`${BAND_CLASS[b.band]} h-full bg-(--band) opacity-80`} style={{ width: `${((end - b.min) / 9) * 100}%` }} />;
          })}
        </div>
        <span className="absolute -top-1.5 h-6 w-1 -translate-x-1/2 rounded-full bg-foreground shadow-[0_0_0_2px_var(--background)]" style={{ left: position(view.displayed) }} aria-hidden />
        <div className="mt-1 flex justify-between text-[0.65rem] tabular-nums text-muted-foreground" aria-hidden>
          <span>1.0</span>
          <span>10.0</span>
        </div>
      </div>
      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        {bands.map((b) => (
          <li key={b.band} className={`${BAND_CLASS[b.band]} flex items-center gap-1.5 ${b.band === view.classification ? 'font-semibold text-foreground' : ''}`}>
            <span className="size-2.5 rounded-sm bg-(--band)" aria-hidden />
            {fmt(t.scaleBand, { band: t.classifications[b.band], min: b.min.toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) })}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Sparkline({ points, t, locale }: { points: { at: string; displayed: number }[]; t: DriverRatingText; locale: string }) {
  if (points.length === 0) return <p className="text-sm text-muted-foreground">{t.historyEmpty}</p>;
  const values = points.map((p) => p.displayed);
  const lo = Math.max(1, Math.min(...values) - 0.5);
  const hi = Math.min(10, Math.max(...values) + 0.5);
  const w = 300;
  const h = 64;
  const x = (i: number) => (points.length === 1 ? w / 2 : (i / (points.length - 1)) * w);
  const y = (v: number) => h - ((v - lo) / Math.max(0.1, hi - lo)) * h;
  const label = fmt(t.historyLabel, {
    n: points.length,
    first: values[0].toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
    last: values[values.length - 1].toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
  });
  return (
    <div>
      <svg viewBox={`-4 -4 ${w + 8} ${h + 8}`} role="img" aria-label={label} className="h-20 w-full text-primary" preserveAspectRatio="none">
        {points.length > 1 && <polyline points={points.map((p, i) => `${x(i)},${y(p.displayed)}`).join(' ')} fill="none" stroke="currentColor" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />}
        <circle cx={x(points.length - 1)} cy={y(values[values.length - 1])} r="4" fill="currentColor" />
      </svg>
      {points.length > 1 && (
        <div className="flex justify-between text-xs text-muted-foreground">
          <LocalTime iso={points[0].at} format="date" />
          <LocalTime iso={points[points.length - 1].at} format="date" />
        </div>
      )}
    </div>
  );
}

export default function DriverRatingCard({ view, t, locale, units }: { view: DriverRatingView; t: DriverRatingText; locale: string; units: Units }) {
  const context: FormatContext = { t, units, locale };
  if (view.status === 'noLaps') return <EmptyState title={t.noLaps} hint={t.noLapsHint} />;
  if (view.status === 'pending') return <EmptyState title={t.pending} hint={t.pendingHint} />;
  if (view.status === 'notAssessable') {
    const reasons = view.reasons.map((r) => reasonText(r, context)).filter((s): s is string => !!s);
    return <EmptyState title={t.notAssessable} hint={t.notAssessableHint} reasons={reasons} />;
  }

  const rating = view.displayed.toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const bandClass = BAND_CLASS[view.classification];
  const recalculated = view.changeReason === 'methodology' || view.changeReason === 'rebuild' || view.changeReason === 'backfill';
  const n = Math.abs(view.change).toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const changeText = recalculated
    ? t.change.recalculated
    : view.changeReason === 'correction'
      ? t.change.corrected
      : view.trend === 'up'
        ? fmt(t.change.up, { n })
        : view.trend === 'down'
          ? fmt(t.change.down, { n })
          : t.change.flat;
  const TrendIcon = view.trend === 'up' ? ArrowUpRight : view.trend === 'down' ? ArrowDownRight : ArrowRight;
  const assessment = view.coaching ? (view.coaching.assessment ?? fallbackAssessment(view.coaching.facts, context)) : null;
  const limit = view.limits[0] ? limitText(view.limits[0], context) : null;

  return (
    <div className={`dash-card ${bandClass} overflow-hidden`}>
      <div className="grid gap-8 p-6 sm:p-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
        <div className="flex flex-col gap-5">
          <div className="flex items-end gap-4">
            <p className="font-display text-7xl font-extrabold tabular-nums leading-none text-(--band) sm:text-8xl">{rating}</p>
            <div className="pb-2">
              <p className="font-display text-2xl font-bold uppercase text-(--band)">{t.classifications[view.classification]}</p>
              <p className={`mt-1 flex items-center gap-1 text-sm ${view.trend === 'up' && !recalculated ? 'text-positive' : view.trend === 'down' && !recalculated ? 'text-tele-warn' : 'text-muted-foreground'}`}>
                <TrendIcon className="size-4" aria-hidden />
                {changeText}
              </p>
            </div>
          </div>
          <dl className="grid grid-cols-3 gap-3 text-sm">
            <div>
              <dt className="dash-label text-muted-foreground">{t.confidence}</dt>
              <dd className="mt-1 font-semibold" title={view.confidence ? t.confidenceHint[view.confidence] : undefined}>
                {view.confidence ? t.confidenceLevels[view.confidence] : '—'}
              </dd>
            </div>
            <div>
              <dt className="dash-label text-muted-foreground">{t.assessedLaps}</dt>
              <dd className="mt-1 font-semibold tabular-nums">{view.laps.toLocaleString(locale)}</dd>
            </div>
            <div>
              <dt className="dash-label text-muted-foreground">{t.lastAssessed}</dt>
              <dd className="mt-1 font-semibold">{view.lastAssessedAt ? <LocalTime iso={view.lastAssessedAt} format="date" /> : '—'}</dd>
            </div>
          </dl>
          <Scale view={view} t={t} locale={locale} />
          {view.next && (
            <p className="text-sm text-muted-foreground">
              {fmt(t.nextBand, { band: t.classifications[view.next.band], rating: view.next.rating.toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) })}
              {limit && <span className="block">{limit}</span>}
            </p>
          )}
          <div>
            <p className="dash-label mb-2 text-muted-foreground">{t.historyTitle}</p>
            <Sparkline points={view.history} t={t} locale={locale} />
            {view.history.length > 0 && (
              <details className="mt-3 text-sm">
                <summary className="cursor-pointer text-muted-foreground">{t.showDetail}</summary>
                <div className="mt-2 max-h-72 overflow-auto">
                  <table className="w-full whitespace-nowrap text-right text-xs tabular-nums">
                    <thead className="sticky top-0 bg-card">
                      <tr>
                        <th className="p-2 text-left">{t.sessions}</th>
                        <th className="p-2">{t.title}</th>
                        <th className="p-2">{t.confidence}</th>
                        {view.categories.map(({ category }) => <th key={category} className="p-2">{t.categories[category]}</th>)}
                      </tr>
                    </thead>
                    <tbody>
                      {view.history.toReversed().map((point, i) => (
                        <tr className="border-t border-border" key={i}>
                          <th scope="row" className="p-2 text-left"><LocalTime iso={point.at} format="date" /></th>
                          <td className="p-2">{point.displayed.toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
                          <td className="p-2">{point.confidence ? t.confidenceLevels[point.confidence] : '—'}</td>
                          {view.categories.map(({ category }) => (
                            <td key={category} className="p-2">{point.categories[category]?.toLocaleString(locale, { maximumFractionDigits: 1 }) ?? '—'}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            )}
          </div>
        </div>

        <div className="flex min-w-0 flex-col gap-6">
          <div>
            <p className="dash-label mb-3 text-muted-foreground">{t.categoriesTitle}</p>
            <ul className="space-y-2">
              {view.categories.map((c) => {
                const strengths = c.strengths.map((r) => reasonText(r, context)).filter((s): s is string => !!s);
                const weaknesses = c.weaknesses.map((r) => reasonText(r, context)).filter((s): s is string => !!s);
                const unavailable = c.unavailable.map((r) => reasonText(r, context)).filter((s): s is string => !!s);
                return (
                  <li key={c.category}>
                    <details className="group rounded-md border border-border/60 bg-background/30">
                      <summary className="flex cursor-pointer list-none items-center gap-3 px-3 py-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
                        <span className="w-28 shrink-0 text-sm font-semibold sm:w-32">{t.categories[c.category]}</span>
                        <span className="relative h-2 flex-1 overflow-hidden rounded-full bg-muted" aria-hidden>
                          {c.score !== null ? (
                            <span className="absolute inset-y-0 left-0 rounded-full bg-(--band)" style={{ width: `${c.score}%` }} />
                          ) : (
                            <span className="absolute inset-0 rounded-full border border-dashed border-muted-foreground/50" />
                          )}
                        </span>
                        <span className="w-24 shrink-0 text-right text-sm tabular-nums">
                          {c.score !== null ? fmt(t.score, { score: Math.round(c.score) }) : <span className="text-muted-foreground">{t.notMeasured}</span>}
                        </span>
                        <ChevronDown className="size-4 shrink-0 text-muted-foreground transition group-open:rotate-180" aria-hidden />
                      </summary>
                      <div className="space-y-2 border-t border-border/60 px-3 py-3 text-sm">
                        <p className="text-xs text-muted-foreground">{fmt(t.weight, { n: c.weight })}</p>
                        {strengths.length > 0 && (
                          <div>
                            <p className="font-semibold text-positive">{t.strengths}</p>
                            <ul className="list-disc pl-5 text-muted-foreground">{strengths.map((s) => <li key={s}>{s}</li>)}</ul>
                          </div>
                        )}
                        {weaknesses.length > 0 && (
                          <div>
                            <p className="font-semibold text-tele-warn">{t.weaknesses}</p>
                            <ul className="list-disc pl-5 text-muted-foreground">{weaknesses.map((s) => <li key={s}>{s}</li>)}</ul>
                          </div>
                        )}
                        {unavailable.length > 0 && (
                          <div>
                            <p className="font-semibold">{t.unavailableBecause}</p>
                            <ul className="list-disc pl-5 text-muted-foreground">{unavailable.map((s) => <li key={s}>{s}</li>)}</ul>
                          </div>
                        )}
                        {strengths.length + weaknesses.length + unavailable.length === 0 && <p className="text-muted-foreground">{t.noDetail}</p>}
                      </div>
                    </details>
                  </li>
                );
              })}
            </ul>
          </div>

          <div>
            <p className="dash-label mb-2 flex items-center gap-2 text-muted-foreground">
              <MessageSquareQuote className="size-4 text-primary" aria-hidden />
              {t.coachTitle}
            </p>
            <p className="leading-relaxed">{assessment ?? <span className="text-muted-foreground">{t.coachPending}</span>}</p>
          </div>

          {view.coaching && view.coaching.recommendations.length > 0 && (
            <div>
              <p className="dash-label mb-2 flex items-center gap-2 text-muted-foreground">
                <ClipboardList className="size-4 text-primary" aria-hidden />
                {t.workOnTitle}
              </p>
              <ol className="space-y-3">
                {view.coaching.recommendations.map((rec, i) => (
                  <li key={i} className="flex gap-3">
                    <span className="grid size-6 shrink-0 place-items-center rounded-full bg-primary/15 text-xs font-bold text-primary">{i + 1}</span>
                    <div className="min-w-0">
                      {rec.kind === 'debrief' ? (
                        <>
                          <p>{rec.text}</p>
                          <p className="text-xs text-muted-foreground">
                            <Link href="/racing" className="underline-offset-2 hover:underline">
                              {fmt(t.fromDebrief, { track: rec.track, area: rec.area })}
                            </Link>
                          </p>
                        </>
                      ) : (
                        <p>{recommendationText(rec, context)}</p>
                      )}
                    </div>
                  </li>
                ))}
              </ol>
            </div>
          )}
        </div>
      </div>
      <p className="border-t border-border/60 px-6 py-3 text-xs text-muted-foreground sm:px-8">
        {t.independent} {fmt(t.methodology, { version: view.methodology })}
      </p>
    </div>
  );
}
