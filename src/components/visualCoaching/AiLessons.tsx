'use client';

// The AI Lessons tab (docs/visual-coaching.md, Phase 3): asks the Visual Lesson Generator for a corner's lesson, lists
// the driver's lessons with their status (polling while one is being written, as it's written in the background), and
// plays or deletes them. The AI only picks and words lessons the templates built from the measured evidence; the
// server checks every lesson again before it's played.

import { Sparkles, Trash2, Play } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useLanguage } from '@/components/LanguageProvider';
import { reportRateLimit } from '@/lib/rateLimitClient';
import { TEMPLATE_IDS, type LessonTemplate } from '@/lib/visualCoaching/lessonSchema';
import type { GeneratedLessonSummary, LessonCard, LessonPayload, RecommendedResponse } from '@/lib/visualCoaching/payload';

const POLL_MS = 3000;

export default function AiLessons({ data, onPlay }: { data: RecommendedResponse; onPlay: (payload: LessonPayload) => void }) {
  const { t, fmt, locale } = useLanguage();
  const text = t.visualCoaching;
  const g = text.generator;
  const [lessons, setLessons] = useState<GeneratedLessonSummary[] | null>(null);
  const [message, setMessage] = useState<{ kind: 'info' | 'error'; text: string } | null>(null);
  const [starting, setStarting] = useState(false);
  const [opening, setOpening] = useState<number | null>(null);
  const corners = [...new Map(data.library.map((c: LessonCard) => [c.areaIndex, c.areaName])).entries()].sort(([a], [b]) => a - b);
  const [corner, setCorner] = useState<number | null>(data.cards[0]?.areaIndex ?? corners[0]?.[0] ?? null);
  const [template, setTemplate] = useState<LessonTemplate | 'ai'>('ai');
  const types = TEMPLATE_IDS.filter((id) => data.library.some((c) => c.areaIndex === corner && c.template === id));

  const query = new URLSearchParams();
  if (data.track) query.set('track', data.track.key);
  if (data.car) query.set('car', data.car);
  const listUrl = `/api/visual-coaching/generated?${query}`;

  // Bumped to read the list again: after a request, a deletion, and every few seconds while one is being written
  const [refresh, setRefresh] = useState(0);
  const load = () => setRefresh((n) => n + 1);

  useEffect(() => {
    const controller = new AbortController();
    fetch(listUrl, { cache: 'no-store', signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(String(response.status));
        setLessons(((await response.json()) as { lessons: GeneratedLessonSummary[] }).lessons);
      })
      .catch((error) => {
        if ((error as Error).name !== 'AbortError') setMessage({ kind: 'error', text: text.error });
      });
    return () => controller.abort();
  }, [listUrl, refresh, text.error]);

  // Poll while a lesson is being written
  const pending = lessons?.some((l) => l.status === 'queued' || l.status === 'generating') ?? false;
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(load, POLL_MS);
    return () => clearInterval(timer);
  }, [pending]);

  const generate = async () => {
    if (corner === null) return;
    setStarting(true);
    setMessage(null);
    try {
      const response = await fetch('/api/visual-coaching/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ track: data.track?.key, car: data.car, area: corner, template: template === 'ai' ? null : template }),
      });
      const body = (await response.json().catch(() => null)) as { lesson?: GeneratedLessonSummary; reused?: boolean; error?: string; reason?: string; rateLimit?: unknown } | null;
      // The AI rate limit opens its dialog; Visual Coaching's own monthly limits (no rateLimit) are said here
      if (response.status === 429 && body?.rateLimit) {
        reportRateLimit(response, body);
        return;
      }
      if (!response.ok || !body?.lesson) {
        const reason = body?.reason;
        const known = reason === 'noLaps' || reason === 'noReference' || reason === 'noTrack' ? text[reason] : null;
        setMessage({ kind: 'error', text: known ?? (typeof body?.error === 'string' && response.status !== 500 && response.status !== 404 ? body.error : text.error) });
        return;
      }
      if (body.reused) setMessage({ kind: 'info', text: g.reused });
      load();
    } catch {
      setMessage({ kind: 'error', text: text.error });
    } finally {
      setStarting(false);
    }
  };

  const play = async (lesson: GeneratedLessonSummary) => {
    setOpening(lesson.id);
    setMessage(null);
    try {
      const response = await fetch(`/api/visual-coaching/generated/${lesson.id}`, { cache: 'no-store' });
      const body = (await response.json().catch(() => null)) as (LessonPayload & { reason?: string }) | null;
      if (!response.ok || !body) {
        const reason = body?.reason;
        setMessage({
          kind: 'error',
          text: reason === 'stale' ? g.stale : reason === 'noLaps' || reason === 'noReference' || reason === 'noTrack' ? text[reason] : text.error,
        });
        return;
      }
      if (body.validation.length > 0) {
        console.error('Visual lesson failed validation:', body.validation);
        setMessage({ kind: 'error', text: text.invalidLesson });
        return;
      }
      onPlay(body);
    } catch {
      setMessage({ kind: 'error', text: text.error });
    } finally {
      setOpening(null);
    }
  };

  const remove = async (lesson: GeneratedLessonSummary) => {
    const response = await fetch(`/api/visual-coaching/generated/${lesson.id}`, { method: 'DELETE' }).catch(() => null);
    if (!response?.ok) setMessage({ kind: 'error', text: text.error });
    load();
  };

  const statusColor = (s: GeneratedLessonSummary['status']) =>
    s === 'ready' ? 'bg-emerald-500/15 text-emerald-500' : s === 'failed' ? 'bg-red-500/15 text-red-500' : 'bg-amber-500/15 text-amber-500';

  return (
    <section className="flex flex-col gap-4" aria-label={text.tabs.ai}>
      <p className="text-sm text-muted-foreground">{g.intro}</p>
      <div className="flex flex-wrap items-end gap-4 rounded-xl border border-border bg-card p-4 text-sm">
        <label className="flex flex-col gap-0.5">
          <span className="text-xs text-muted-foreground">{g.corner}</span>
          <select
            value={corner ?? ''}
            onChange={(event) => {
              setCorner(Number(event.target.value));
              setTemplate('ai');
            }}
            className="rounded-md border border-border bg-background px-2 py-1 font-semibold"
            data-testid="generator-corner"
          >
            {corners.map(([index, name]) => (
              <option key={index} value={index}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-0.5">
          <span className="text-xs text-muted-foreground">{g.type}</span>
          <select
            value={template}
            onChange={(event) => setTemplate(event.target.value as LessonTemplate | 'ai')}
            className="rounded-md border border-border bg-background px-2 py-1 font-semibold"
            data-testid="generator-type"
          >
            <option value="ai">{g.aiChooses}</option>
            {types.map((id) => (
              <option key={id} value={id}>
                {text.card.categories[id]}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          onClick={generate}
          disabled={starting || corner === null || pending}
          className="inline-flex items-center gap-1.5 rounded-md bg-gradient-to-r from-violet-600 to-violet-500 px-3 py-1.5 font-semibold text-white hover:from-violet-500 hover:to-violet-400 disabled:opacity-60"
          data-testid="generate-lesson"
        >
          <Sparkles className="h-4 w-4" /> {starting ? g.starting : g.generate}
        </button>
      </div>

      {message && (
        <p role={message.kind === 'error' ? 'alert' : 'status'} className={`rounded-lg border p-3 text-sm ${message.kind === 'error' ? 'border-red-500/40 bg-red-500/10 text-red-500' : 'border-border bg-card text-muted-foreground'}`}>
          {message.text}
        </p>
      )}

      {lessons === null ? (
        <p className="text-sm text-muted-foreground">{text.loading}</p>
      ) : lessons.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border bg-card p-6 text-sm text-muted-foreground">{g.empty}</p>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {lessons.map((lesson) => {
            const kind = lesson.template ?? lesson.requestedTemplate;
            return (
              <li key={lesson.id} className="flex flex-col gap-2 rounded-xl border border-border bg-card p-4 shadow-sm" data-testid="ai-lesson" data-status={lesson.status}>
                <div className="flex flex-wrap gap-1.5 text-[11px] font-semibold">
                  <span className={`rounded-full px-2 py-0.5 ${statusColor(lesson.status)}`}>{g.status[lesson.status]}</span>
                  {kind && <span className="rounded-full bg-sky-500/15 px-2 py-0.5 text-sky-500">{text.card.categories[kind]}</span>}
                  {lesson.priority && <span className="rounded-full bg-secondary px-2 py-0.5 text-muted-foreground">{text.card.priority[lesson.priority]}</span>}
                  {lesson.difficulty && <span className="rounded-full bg-secondary px-2 py-0.5 text-muted-foreground">{text.card.difficulty[lesson.difficulty]}</span>}
                </div>
                <h3 className="text-base font-bold leading-tight">{lesson.title ?? lesson.areaName}</h3>
                <div className="text-xs text-muted-foreground">
                  {lesson.areaName} · {fmt(g.written, { date: new Date(lesson.createdAt).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' }) })}
                </div>
                {lesson.rationale && <p className="text-sm text-muted-foreground">{lesson.rationale}</p>}
                {lesson.status === 'failed' && lesson.error && <p className="text-sm text-red-500">{g.errors[lesson.error]}</p>}
                <div className="mt-auto flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => remove(lesson)}
                    disabled={lesson.status === 'queued' || lesson.status === 'generating'}
                    className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1.5 text-sm text-muted-foreground hover:text-foreground disabled:opacity-50"
                    aria-label={g.delete}
                    title={g.delete}
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                  {lesson.status === 'ready' && (
                    <button
                      type="button"
                      onClick={() => play(lesson)}
                      disabled={opening !== null}
                      className="inline-flex items-center gap-1.5 rounded-md bg-gradient-to-r from-red-600 to-red-500 px-3 py-1.5 text-sm font-semibold text-white hover:from-red-500 hover:to-red-400 disabled:opacity-60"
                      data-testid="play-ai-lesson"
                    >
                      <Play className="h-4 w-4" /> {g.play}
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
