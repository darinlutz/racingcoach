'use client';

// My Progress and Saved Lessons (docs/visual-coaching.md, Phase 6): the teaching level Driver Rating gives (read only),
// the driver's practice exercises against their baselines, the lessons played, and the bookmarks. Everything shown
// comes from GET /api/visual-coaching/progress; nothing here changes Driver Rating.

import { useState } from 'react';
import { useLanguage } from '@/components/LanguageProvider';
import { useUnits } from '@/components/UnitsProvider';
import { LANGUAGE_LOCALES } from '@/lib/i18n/languages';
import { fill, formatGap, formatters } from '@/lib/visualCoaching/format';
import { DIFFICULTIES } from '@/lib/visualCoaching/lessonSchema';
import type { LevelBands, NextReason } from '@/lib/visualCoaching/progressRules';
import type { LessonSource } from '@/lib/visualCoaching/payload';
import type { ProgressRow, PracticeView } from '@/lib/visualCoaching/progressStore';

export type ProgressData = {
  progress: ProgressRow[];
  practice: PracticeView[];
  level: { rating: number | null; level: (typeof DIFFICULTIES)[number] | null; bands: LevelBands };
};

const date = (iso: string, locale: string) => new Date(iso).toLocaleDateString(locale, { month: 'short', day: 'numeric' });

function PracticeCard({ p, onAction, busy }: { p: PracticeView; onAction: (id: number, action: 'evaluate' | 'stop' | 'delete') => void; busy: boolean }) {
  const { t, fmt, language } = useLanguage();
  const units = useUnits();
  const text = t.visualCoaching.progress;
  const locale = LANGUAGE_LOCALES[language];
  const f = formatters(units, locale);
  const e = p.evaluation;
  const gapText = (gap: number) =>
    Math.abs(gap) < 1e-9 ? text.atReference : fmt(gap > 0 ? text.gap : text.ahead, { value: formatGap(p.unit, gap, f) });
  const statusColor = p.status === 'achieved' ? 'bg-emerald-500/15 text-emerald-500' : p.status === 'active' ? 'bg-sky-500/15 text-sky-500' : 'bg-secondary text-muted-foreground';
  return (
    <article className="flex flex-col gap-2 rounded-xl border border-border bg-card p-4 text-sm" data-testid="practice-card" data-status={p.status}>
      <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-semibold">
        <span className={`rounded-full px-2 py-0.5 ${statusColor}`}>{text.status[p.status]}</span>
        <span className="rounded-full bg-secondary px-2 py-0.5 text-muted-foreground">{t.visualCoaching.card.difficulty[p.difficulty]}</span>
        <span className="text-muted-foreground">{p.areaName} · {p.car}</span>
      </div>
      <h3 className="font-bold leading-tight">{p.title}</h3>
      <p className="text-muted-foreground">{p.instructions}</p>
      <div className="text-xs text-muted-foreground">
        {t.visualCoaching.metrics[p.metric]} · {fmt(text.target, { pct: Math.round(p.plan.closeShare * 100), laps: p.plan.laps })}
      </div>
      {e && (
        <dl className="grid grid-cols-2 gap-2 rounded-lg bg-secondary/50 p-3 text-xs sm:grid-cols-4">
          <div>
            <dt className="text-muted-foreground">{text.before}</dt>
            <dd className="font-semibold">{gapText(e.baseline.gap)}</dd>
            <dd className="text-muted-foreground">{fmt(text.laps, { count: e.baseline.laps })} · {fmt(text.dates, { from: date(e.baseline.from, locale), to: date(e.baseline.to, locale) })}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">{text.now}</dt>
            <dd className="font-semibold">{e.current ? gapText(e.current.gap) : '—'}</dd>
            {e.current && (
              <dd className="text-muted-foreground">{fmt(text.laps, { count: e.current.laps })} · {fmt(text.dates, { from: date(e.current.from, locale), to: date(e.current.to, locale) })}</dd>
            )}
          </div>
          <div>
            <dt className="text-muted-foreground">{text.confidence}</dt>
            <dd className="font-semibold">{text.confidenceLevels[e.confidence]}</dd>
            {e.gapClosedPct !== null && e.verdict !== 'collecting' && <dd className="text-muted-foreground">{fmt(text.closed, { pct: e.gapClosedPct })}</dd>}
          </div>
          <div>
            <dt className="text-muted-foreground">{text.rating}</dt>
            <dd className="text-muted-foreground">{p.driverRating !== null ? fmt(text.ratingThen, { rating: p.driverRating.toFixed(1) }) : '—'}</dd>
          </div>
          <div className="col-span-2 sm:col-span-4">
            <p className={`font-semibold ${e.verdict === 'achieved' || e.verdict === 'improving' ? 'text-emerald-500' : e.verdict === 'regressed' ? 'text-red-500' : ''}`} data-testid="practice-verdict">
              {fill(text.verdicts[e.verdict], { laps: e.lapsNeeded })}
            </p>
            {e.caveats.length > 0 && (
              <ul className="mt-1 list-disc pl-4 text-muted-foreground">
                {e.caveats.map((c) => (
                  <li key={c}>{text.caveats[c]}</li>
                ))}
              </ul>
            )}
          </div>
        </dl>
      )}
      <div className="flex flex-wrap gap-2 text-xs">
        {p.status === 'active' && (
          <>
            <button type="button" disabled={busy} onClick={() => onAction(p.id, 'evaluate')} className="rounded-md border border-border px-2 py-1 font-semibold hover:bg-secondary disabled:opacity-60">
              {text.measure}
            </button>
            <button type="button" disabled={busy} onClick={() => onAction(p.id, 'stop')} className="rounded-md border border-border px-2 py-1 hover:bg-secondary disabled:opacity-60">
              {text.stop}
            </button>
          </>
        )}
        <button type="button" disabled={busy} onClick={() => onAction(p.id, 'delete')} className="rounded-md border border-border px-2 py-1 text-muted-foreground hover:bg-secondary disabled:opacity-60">
          {text.remove}
        </button>
      </div>
    </article>
  );
}

function LevelEditor({ bands, onSaved }: { bands: LevelBands; onSaved: () => void }) {
  const { t } = useLanguage();
  const text = t.visualCoaching.progress;
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(DIFFICULTIES.map((d) => [d, bands[d].toFixed(1)])));
  const [message, setMessage] = useState<string | null>(null);
  const save = async () => {
    const levels = Object.fromEntries(DIFFICULTIES.map((d) => [d, Number(values[d])]));
    const response = await fetch('/api/visual-coaching/levels', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ levels }) }).catch(() => null);
    const body = (await response?.json().catch(() => null)) as { error?: string } | null;
    setMessage(response?.ok ? text.levelsSaved : body?.error ?? t.visualCoaching.error);
    if (response?.ok) onSaved();
  };
  return (
    <details className="rounded-xl border border-border bg-card p-4 text-sm">
      <summary className="cursor-pointer font-semibold">{text.levels}</summary>
      <p className="mt-2 text-xs text-muted-foreground">{text.levelsIntro}</p>
      <div className="mt-2 flex flex-wrap items-end gap-3">
        {DIFFICULTIES.map((d) => (
          <label key={d} className="flex flex-col gap-0.5 text-xs">
            <span className="text-muted-foreground">{t.visualCoaching.card.difficulty[d]}</span>
            <input
              type="number"
              step="0.1"
              min="1"
              max="10"
              value={values[d]}
              onChange={(event) => setValues((v) => ({ ...v, [d]: event.target.value }))}
              className="w-20 rounded-md border border-border bg-background px-2 py-1"
            />
          </label>
        ))}
        <button type="button" onClick={() => void save()} className="rounded-md bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground">
          {text.levelsSave}
        </button>
        {message && <span className="text-xs text-muted-foreground" aria-live="polite">{message}</span>}
      </div>
    </details>
  );
}

export function ProgressPanel({
  data,
  admin = false,
  next,
  onOpen,
  onChanged,
}: {
  data: ProgressData | null;
  admin?: boolean;
  next: { title: string; areaName: string; reason: NextReason; onOpen: () => void } | null;
  onOpen: (source: LessonSource) => void;
  onChanged: () => void;
}) {
  const { t, fmt } = useLanguage();
  const text = t.visualCoaching.progress;
  const [busy, setBusy] = useState(false);
  if (!data) return <p className="text-sm text-muted-foreground">{t.visualCoaching.loading}</p>;
  const act = async (id: number, action: 'evaluate' | 'stop' | 'delete') => {
    setBusy(true);
    try {
      await fetch(`/api/visual-coaching/practice/${id}`, action === 'delete'
        ? { method: 'DELETE' }
        : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action }) });
    } finally {
      setBusy(false);
      onChanged();
    }
  };
  const played = data.progress.filter((r) => r.views > 0);
  const completed = played.filter((r) => r.completedAt).length;
  const { rating, level } = data.level;
  return (
    <section className="flex flex-col gap-4" aria-label={t.visualCoaching.tabs.progress}>
      <p className="text-sm text-muted-foreground">{text.intro}</p>
      <div className="grid gap-3 rounded-xl border border-border bg-card p-4 text-sm sm:grid-cols-3">
        <div>
          <div className="text-xs text-muted-foreground">{text.rating}</div>
          <div className="text-2xl font-bold tabular-nums" data-testid="driver-rating">{rating !== null ? rating.toFixed(1) : '—'}</div>
        </div>
        <div>
          <div className="text-xs text-muted-foreground">{text.level}</div>
          <div className="font-semibold" data-testid="teaching-level">{level ? t.visualCoaching.card.difficulty[level] : '—'}</div>
          {!level && <div className="text-xs text-muted-foreground">{text.noRating}</div>}
        </div>
        <div className="text-xs text-muted-foreground sm:self-center">{text.ratingNote}</div>
      </div>

      {next && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-4 text-sm" data-testid="next-lesson">
          <div>
            <div className="text-xs font-semibold uppercase tracking-wide text-emerald-500">{text.next}</div>
            <div className="font-bold">{next.title}</div>
            <div className="text-xs text-muted-foreground">{next.areaName} · {text.nextReasons[next.reason]}</div>
          </div>
          <button type="button" onClick={next.onOpen} className="rounded-md bg-gradient-to-r from-red-600 to-red-500 px-3 py-1.5 text-sm font-semibold text-white">
            {text.open}
          </button>
        </div>
      )}

      <h2 className="text-lg font-bold">{text.practice}</h2>
      {data.practice.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border bg-card p-6 text-sm text-muted-foreground">{text.noPractice}</p>
      ) : (
        <>
          <div className="grid gap-4 lg:grid-cols-2">
            {data.practice.map((p) => (
              <PracticeCard key={p.id} p={p} onAction={(id, action) => void act(id, action)} busy={busy} />
            ))}
          </div>
          <p className="text-xs text-muted-foreground">{text.notCaused}</p>
        </>
      )}

      <h2 className="text-lg font-bold">{text.lessons}</h2>
      {played.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border bg-card p-6 text-sm text-muted-foreground">{text.noLessons}</p>
      ) : (
        <>
          <p className="text-xs text-muted-foreground">
            {fmt(text.completed, { count: completed })} · {fmt(text.inProgress, { count: played.length - completed })}
          </p>
          <ul className="divide-y divide-border rounded-xl border border-border bg-card text-sm">
            {played.map((r) => (
              <li key={r.key} className="flex flex-wrap items-center justify-between gap-2 p-3" data-testid="progress-row">
                <div>
                  <div className="font-semibold">{r.title}</div>
                  <div className="text-xs text-muted-foreground">
                    {r.areaName} · {t.visualCoaching.card.categories[r.template as keyof typeof t.visualCoaching.card.categories] ?? r.template} ·{' '}
                    {r.completedAt ? t.visualCoaching.card.status.completed : fmt(t.visualCoaching.card.status.watched, { pct: r.completionPct })}
                  </div>
                </div>
                <button type="button" onClick={() => onOpen(r.source)} className="rounded-md border border-border px-2 py-1 text-xs font-semibold hover:bg-secondary">
                  {text.open}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}

      {admin && <LevelEditor bands={data.level.bands} onSaved={onChanged} />}
    </section>
  );
}

export function SavedPanel({ data, onOpen, onChanged }: { data: ProgressData | null; onOpen: (source: LessonSource) => void; onChanged: () => void }) {
  const { t } = useLanguage();
  const text = t.visualCoaching.progress;
  if (!data) return <p className="text-sm text-muted-foreground">{t.visualCoaching.loading}</p>;
  const saved = data.progress.filter((r) => r.saved);
  if (saved.length === 0) return <p className="rounded-xl border border-dashed border-border bg-card p-6 text-sm text-muted-foreground">{text.savedNone}</p>;
  const remove = async (key: string) => {
    await fetch(`/api/visual-coaching/saved?key=${encodeURIComponent(key)}`, { method: 'DELETE' }).catch(() => null);
    onChanged();
  };
  return (
    <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3" aria-label={t.visualCoaching.tabs.saved}>
      {saved.map((r) => (
        <li key={r.key} className="flex flex-col gap-2 rounded-xl border border-border bg-card p-4 text-sm" data-testid="saved-lesson">
          <div className="flex flex-wrap gap-1.5 text-[11px] font-semibold">
            <span className="rounded-full bg-sky-500/15 px-2 py-0.5 text-sky-500">
              {t.visualCoaching.card.categories[r.template as keyof typeof t.visualCoaching.card.categories] ?? r.template}
            </span>
            <span className="rounded-full bg-secondary px-2 py-0.5 text-muted-foreground">{t.visualCoaching.card.difficulty[r.difficulty]}</span>
          </div>
          <div className="font-bold leading-tight">{r.title}</div>
          <div className="text-xs text-muted-foreground">{r.areaName} · {r.car}</div>
          <div className="mt-auto flex gap-2">
            <button type="button" onClick={() => onOpen(r.source)} className="rounded-md bg-gradient-to-r from-red-600 to-red-500 px-3 py-1 text-xs font-semibold text-white">
              {text.open}
            </button>
            <button type="button" onClick={() => void remove(r.key)} className="rounded-md border border-border px-2 py-1 text-xs hover:bg-secondary">
              {text.remove}
            </button>
          </div>
        </li>
      ))}
    </ul>
  );
}
