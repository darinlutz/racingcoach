'use client';

// The Visual Coaching page (Admins only): the driver's own laps at a track against an expert reference, built into
// lessons on the server from real telemetry by fixed rules (src/lib/visualCoaching/). Recommended Lessons has one per
// focus area (its strongest finding); the Lesson Library every lesson the laps make, filtered by lesson type and
// corner; AI Lessons the lessons the Visual Lesson Generator writes (Phase 3, AiLessons.tsx). The Progress and Saved
// tabs come in later phases. See docs/visual-coaching.md.

import { useCallback, useEffect, useState } from 'react';
import { useLanguage } from '@/components/LanguageProvider';
import type { LessonCard as Card, LessonPayload, RecommendedResponse } from '@/lib/visualCoaching/payload';
import { TEMPLATE_IDS, type LessonTemplate } from '@/lib/visualCoaching/lessonSchema';
import AiLessons from './AiLessons';
import LessonCard from './LessonCard';
import VisualLessonPlayer from './VisualLessonPlayer';

type Tab = 'recommended' | 'library' | 'ai' | 'progress' | 'saved';
const TABS: Tab[] = ['recommended', 'library', 'ai', 'progress', 'saved'];

type Status = { kind: 'loading' } | { kind: 'error' } | { kind: 'ready'; data: RecommendedResponse };

const cardKey = (card: Card) => `${card.areaIndex}:${card.template}`;
const LESSON_REASONS = ['noLaps', 'noReference', 'noTrack'] as const;

function lapTime(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds)) return '—';
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${(seconds - minutes * 60).toFixed(3).padStart(6, '0')}`;
}

// aiEnabled: the site's Enable AI Features, without which there is no AI Lessons tab
export default function VisualCoaching({ trackKey, aiEnabled = false }: { trackKey?: string; aiEnabled?: boolean }) {
  const { t, fmt } = useLanguage();
  const text = t.visualCoaching;
  const [tab, setTab] = useState<Tab>('recommended');
  const [car, setCar] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>({ kind: 'loading' });
  const [opening, setOpening] = useState<string | null>(null);
  const [typeFilter, setTypeFilter] = useState<LessonTemplate | 'all'>('all');
  const [cornerFilter, setCornerFilter] = useState<number | 'all'>('all');
  const [lessonError, setLessonError] = useState<string | null>(null);
  const [lesson, setLesson] = useState<LessonPayload | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams();
    if (trackKey) params.set('track', trackKey);
    if (car) params.set('car', car);
    fetch(`/api/visual-coaching/recommended?${params}`, { signal: controller.signal, cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) throw new Error(String(response.status));
        setStatus({ kind: 'ready', data: (await response.json()) as RecommendedResponse });
      })
      .catch((error) => {
        if ((error as Error).name !== 'AbortError') setStatus({ kind: 'error' });
      });
    return () => controller.abort();
  }, [trackKey, car]);

  const play = useCallback(
    async (card: Card, data: RecommendedResponse) => {
      setOpening(cardKey(card));
      setLessonError(null);
      try {
        const params = new URLSearchParams({ area: String(card.areaIndex), template: card.template });
        if (data.track) params.set('track', data.track.key);
        if (data.car) params.set('car', data.car);
        const response = await fetch(`/api/visual-coaching/lesson?${params}`, { cache: 'no-store' });
        const body = (await response.json().catch(() => null)) as (LessonPayload & { reason?: string }) | null;
        if (!response.ok || !body) {
          const reason = body?.reason;
          const known = LESSON_REASONS.find((r) => r === reason);
          setLessonError(known ? text[known] : text.error);
          return;
        }
        if (body.validation.length > 0) {
          console.error('Visual lesson failed validation:', body.validation);
          setLessonError(text.invalidLesson);
          return;
        }
        setLesson(body);
      } catch {
        setLessonError(text.error);
      } finally {
        setOpening(null);
      }
    },
    [text],
  );

  if (lesson) return <VisualLessonPlayer payload={lesson} onClose={() => setLesson(null)} />;

  const data = status.kind === 'ready' ? status.data : null;
  const top = data?.cards[0] ?? null;
  const meta = data?.meta ?? null;
  const library = data?.library ?? [];
  const libraryTypes = TEMPLATE_IDS.filter((id) => library.some((c) => c.template === id));
  const cornerNames = new Map<number, string>();
  for (const c of library) if (!cornerNames.has(c.areaIndex)) cornerNames.set(c.areaIndex, c.areaName);
  const libraryCorners = [...cornerNames].sort(([a], [b]) => a - b);
  const shown = library.filter((c) => (typeFilter === 'all' || c.template === typeFilter) && (cornerFilter === 'all' || c.areaIndex === cornerFilter));
  const renderCard = (card: Card, inLibrary: boolean) =>
    data && (
      <LessonCard
        key={cardKey(card)}
        card={card}
        track={data.track?.name ?? ''}
        car={data.car ?? ''}
        busy={opening !== null}
        showRecommended={inLibrary}
        onPlay={() => play(card, data)}
      />
    );

  return (
    <div className="flex flex-col gap-6">
      <div role="tablist" aria-label={text.title} className="flex flex-wrap gap-1 border-b border-border">
        {TABS.filter((key) => key !== 'ai' || aiEnabled).map((key) => (
          <button
            key={key}
            role="tab"
            type="button"
            aria-selected={tab === key}
            onClick={() => setTab(key)}
            className={`-mb-px border-b-2 px-4 py-2 text-sm font-semibold transition-colors ${tab === key ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'}`}
          >
            {text.tabs[key]}
          </button>
        ))}
      </div>

      {tab === 'progress' || tab === 'saved' ? (
        <p className="rounded-xl border border-dashed border-border bg-card p-6 text-sm text-muted-foreground">{text.laterPhase}</p>
      ) : (
        <>
          <section className="grid gap-3 rounded-xl border border-border bg-card p-4 text-sm sm:grid-cols-2 lg:grid-cols-4" aria-label={text.dashboard.focus}>
            <div>
              <div className="text-xs text-muted-foreground">{text.dashboard.focus}</div>
              <div className="font-semibold">{top ? top.title : text.dashboard.none}</div>
            </div>
            <div>
              <div className="text-xs text-muted-foreground">{text.dashboard.opportunity}</div>
              <div className="font-semibold">{top ? top.areaName : '—'}</div>
            </div>
            <div>
              <div className="text-xs text-muted-foreground">{text.dashboard.track}</div>
              <div className="font-semibold">{data?.track?.name ?? '—'}</div>
            </div>
            <div>
              <label className="text-xs text-muted-foreground" htmlFor="visual-coaching-car">
                {text.dashboard.car}
              </label>
              {data && data.cars.length > 1 ? (
                <select
                  id="visual-coaching-car"
                  value={data.car ?? ''}
                  onChange={(event) => {
                    setStatus({ kind: 'loading' });
                    setCar(event.target.value);
                  }}
                  className="mt-0.5 block w-full rounded-md border border-border bg-background px-2 py-1 text-sm font-semibold"
                >
                  {data.cars.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </select>
              ) : (
                <div id="visual-coaching-car" className="font-semibold">{data?.car ?? '—'}</div>
              )}
            </div>
            {meta && (
              <>
                <div>
                  <div className="text-xs text-muted-foreground">{text.dashboard.lap}</div>
                  <div className="font-semibold tabular-nums">{lapTime(meta.driverLap.lapSeconds)}</div>
                </div>
                <div>
                  <div className="text-xs text-muted-foreground">{text.dashboard.reference}</div>
                  <div className="font-semibold tabular-nums">
                    {meta.reference.driver} · {lapTime(meta.reference.lapSeconds)}
                  </div>
                </div>
                <div className="sm:col-span-2">
                  <div className="text-xs text-muted-foreground">{text.dashboard.conditions}</div>
                  <div className="font-semibold">{text.comparability[meta.comparability]}</div>
                  {meta.conditionFacts.length > 0 && (
                    <ul className="mt-1 list-disc pl-4 text-xs text-muted-foreground">
                      {meta.conditionFacts.map((fact) => (
                        <li key={fact}>{fact}</li>
                      ))}
                    </ul>
                  )}
                </div>
              </>
            )}
          </section>

          {lessonError && (
            <p role="alert" className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-500">
              {lessonError}
            </p>
          )}

          {status.kind === 'loading' && <p className="text-sm text-muted-foreground">{text.loading}</p>}
          {status.kind === 'error' && <p className="text-sm text-red-500">{text.error}</p>}
          {data?.reason && <p className="rounded-xl border border-border bg-card p-6 text-sm text-muted-foreground">{text[data.reason]}</p>}
          {opening !== null && <p className="text-sm text-muted-foreground" aria-live="polite">{text.loadingLesson}</p>}

          {tab === 'recommended' && data && data.cards.length > 0 && (
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">{data.cards.map((card) => renderCard(card, false))}</div>
          )}

          {tab === 'ai' && aiEnabled && data && !data.reason && <AiLessons data={data} onPlay={setLesson} />}

          {tab === 'library' && data && library.length > 0 && (
            <section className="flex flex-col gap-4" aria-label={text.tabs.library}>
              <p className="text-sm text-muted-foreground">{text.library.intro}</p>
              <div className="flex flex-wrap items-end gap-4 text-sm">
                <label className="flex flex-col gap-0.5">
                  <span className="text-xs text-muted-foreground">{text.library.type}</span>
                  <select
                    value={typeFilter}
                    onChange={(event) => setTypeFilter(event.target.value as LessonTemplate | 'all')}
                    className="rounded-md border border-border bg-background px-2 py-1 font-semibold"
                    data-testid="library-type"
                  >
                    <option value="all">{text.library.allTypes}</option>
                    {libraryTypes.map((id) => (
                      <option key={id} value={id}>
                        {text.card.categories[id]}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex flex-col gap-0.5">
                  <span className="text-xs text-muted-foreground">{text.library.corner}</span>
                  <select
                    value={String(cornerFilter)}
                    onChange={(event) => setCornerFilter(event.target.value === 'all' ? 'all' : Number(event.target.value))}
                    className="rounded-md border border-border bg-background px-2 py-1 font-semibold"
                    data-testid="library-corner"
                  >
                    <option value="all">{text.library.allCorners}</option>
                    {libraryCorners.map(([index, name]) => (
                      <option key={index} value={index}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
                <span className="pb-1 text-xs text-muted-foreground" aria-live="polite">
                  {fmt(text.library.count, { count: shown.length })}
                </span>
              </div>
              {shown.length > 0 ? (
                <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">{shown.map((card) => renderCard(card, true))}</div>
              ) : (
                <p className="rounded-xl border border-dashed border-border bg-card p-6 text-sm text-muted-foreground">{text.library.empty}</p>
              )}
            </section>
          )}
        </>
      )}
    </div>
  );
}
