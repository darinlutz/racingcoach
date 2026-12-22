'use client';

// The Visual Coaching page (Phase 1, Admins only): the driver's own laps at a track against an expert reference,
// one steering lesson per focus area, built on the server from real telemetry (src/lib/visualCoaching/). The
// Library, Progress and Saved tabs come in later phases. See docs/visual-coaching.md.

import { useCallback, useEffect, useState } from 'react';
import { useLanguage } from '@/components/LanguageProvider';
import type { LessonPayload, RecommendedResponse } from '@/lib/visualCoaching/payload';
import LessonCard from './LessonCard';
import VisualLessonPlayer from './VisualLessonPlayer';

type Tab = 'recommended' | 'library' | 'progress' | 'saved';
const TABS: Tab[] = ['recommended', 'library', 'progress', 'saved'];

type Status = { kind: 'loading' } | { kind: 'error' } | { kind: 'ready'; data: RecommendedResponse };

function lapTime(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds)) return '—';
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${(seconds - minutes * 60).toFixed(3).padStart(6, '0')}`;
}

export default function VisualCoaching({ trackKey }: { trackKey?: string }) {
  const { t } = useLanguage();
  const text = t.visualCoaching;
  const [tab, setTab] = useState<Tab>('recommended');
  const [car, setCar] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>({ kind: 'loading' });
  const [opening, setOpening] = useState<number | null>(null);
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
    async (areaIndex: number, data: RecommendedResponse) => {
      setOpening(areaIndex);
      setLessonError(null);
      try {
        const params = new URLSearchParams({ area: String(areaIndex) });
        if (data.track) params.set('track', data.track.key);
        if (data.car) params.set('car', data.car);
        const response = await fetch(`/api/visual-coaching/lesson?${params}`, { cache: 'no-store' });
        const body = (await response.json().catch(() => null)) as (LessonPayload & { reason?: string }) | null;
        if (!response.ok || !body) {
          const reason = body?.reason;
          setLessonError(reason && reason in text && reason !== 'noArea' ? text[reason as 'noLaps' | 'noReference' | 'noTrack'] : text.error);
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

  return (
    <div className="flex flex-col gap-6">
      <div role="tablist" aria-label={text.title} className="flex flex-wrap gap-1 border-b border-border">
        {TABS.map((key) => (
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

      {tab !== 'recommended' ? (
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

          {data && data.cards.length > 0 && (
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
              {data.cards.map((card) => (
                <LessonCard
                  key={card.areaIndex}
                  card={card}
                  track={data.track?.name ?? ''}
                  car={data.car ?? ''}
                  busy={opening !== null}
                  onPlay={() => play(card.areaIndex, data)}
                />
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
