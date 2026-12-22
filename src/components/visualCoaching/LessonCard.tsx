'use client';

import { Bookmark, BookmarkCheck, Play } from 'lucide-react';
import { useLanguage } from '@/components/LanguageProvider';
import type { LessonCard as Card } from '@/lib/visualCoaching/payload';
import type { LevelFit } from '@/lib/visualCoaching/progressRules';
import { COLORS, REFERENCE_DASH } from './playerTypes';

// LessonThumbnailGenerator in the design's terms: the card's picture is the two laps' own lines through the area,
// drawn from their positions (north up), never a stock image
function Thumbnail({ card, label }: { card: Card; label: string }) {
  if (!card.thumbnail) return <div className="h-32 rounded-md bg-secondary" aria-hidden />;
  const all = [...card.thumbnail.driver, ...card.thumbnail.reference];
  const xs = all.map(([x]) => x);
  const ys = all.map(([, y]) => -y);
  const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const size = Math.max(maxX - minX, maxY - minY, 20) * 1.2;
  const [cx, cy] = [(minX + maxX) / 2, (minY + maxY) / 2];
  const path = (points: [number, number][]) => points.map(([x, y], i) => `${i ? 'L' : 'M'}${x},${-y}`).join('');
  return (
    <svg viewBox={`${cx - size / 2} ${cy - size / 2} ${size} ${size}`} className="h-32 w-full rounded-md bg-gradient-to-br from-background to-secondary" role="img" aria-label={label}>
      <path d={path(card.thumbnail.reference)} fill="none" stroke={COLORS.reference} strokeWidth={2.5} strokeDasharray={REFERENCE_DASH} vectorEffect="non-scaling-stroke" />
      <path d={path(card.thumbnail.driver)} fill="none" stroke={COLORS.driver} strokeWidth={2.5} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

export default function LessonCard({
  card,
  track,
  car,
  onPlay,
  busy,
  showRecommended = false,
  progress = null,
  fit = 'unknown',
  onSave,
}: {
  card: Card;
  track: string;
  car: string;
  onPlay: () => void;
  busy: boolean;
  // In the Lesson Library, mark the corner's recommended lesson
  showRecommended?: boolean;
  // Phase 6: how far the driver has played it and whether it's saved, and how it sits against their teaching level
  progress?: { completionPct: number; completed: boolean; saved: boolean } | null;
  fit?: LevelFit;
  onSave?: (saved: boolean) => void;
}) {
  const { t, fmt, number } = useLanguage();
  const text = t.visualCoaching.card;
  const recommendedLabel = t.visualCoaching.library.recommended;
  const priorityColor = card.priority === 'high' ? 'bg-red-500/15 text-red-500' : card.priority === 'medium' ? 'bg-amber-500/15 text-amber-500' : 'bg-secondary text-muted-foreground';
  const delta = card.deltaSeconds;
  return (
    <article className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4 shadow-sm" data-testid="lesson-card" data-template={card.template}>
      <Thumbnail card={card} label={fmt(text.thumbnailLabel, { area: card.areaName })} />
      <div className="flex flex-wrap gap-1.5 text-[11px] font-semibold">
        <span className={`rounded-full px-2 py-0.5 ${priorityColor}`}>{text.priority[card.priority]}</span>
        <span className="rounded-full bg-sky-500/15 px-2 py-0.5 text-sky-500">{text.categories[card.template]}</span>
        {showRecommended && card.recommended && (
          <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-emerald-500" data-testid="recommended-badge">
            {recommendedLabel}
          </span>
        )}
        <span className="rounded-full bg-secondary px-2 py-0.5 text-muted-foreground">{text.difficulty[card.difficulty]}</span>
        {(fit === 'match' || fit === 'stretch') && (
          <span className="rounded-full bg-violet-500/15 px-2 py-0.5 text-violet-500" data-testid="level-fit">{text.fit[fit]}</span>
        )}
        <span className="rounded-full bg-secondary px-2 py-0.5 text-muted-foreground">{fmt(text.duration, { minutes: Math.max(1, Math.round(card.durationMs / 60000)) })}</span>
      </div>
      <h3 className="text-base font-bold leading-tight">{card.title}</h3>
      <div className="text-xs text-muted-foreground">
        <div>{track} · {card.areaName}</div>
        <div>{car}</div>
      </div>
      {delta !== null && (
        <div className={`text-sm font-semibold ${delta > 0 ? 'text-red-500' : 'text-emerald-500'}`}>
          {fmt(delta > 0 ? text.observed : text.ahead, { seconds: number(Math.abs(delta), { minimumFractionDigits: 2, maximumFractionDigits: 2 }) })}
        </div>
      )}
      <div className="mt-auto flex items-center justify-between">
        <span className="flex items-center gap-2 text-xs text-muted-foreground" data-testid="lesson-status">
          {progress?.completed ? text.status.completed : progress && progress.completionPct > 0 ? fmt(text.status.watched, { pct: progress.completionPct }) : text.status.new}
          {onSave && (
            <button
              type="button"
              onClick={() => onSave(!progress?.saved)}
              aria-pressed={!!progress?.saved}
              className="inline-flex items-center gap-1 rounded-md border border-border px-1.5 py-0.5 hover:bg-secondary"
            >
              {progress?.saved ? <BookmarkCheck className="h-3.5 w-3.5 text-amber-500" /> : <Bookmark className="h-3.5 w-3.5" />}
              {progress?.saved ? text.saved : text.save}
            </button>
          )}
        </span>
        <button
          type="button"
          onClick={onPlay}
          disabled={busy}
          className="inline-flex items-center gap-1.5 rounded-md bg-gradient-to-r from-red-600 to-red-500 px-3 py-1.5 text-sm font-semibold text-white hover:from-red-500 hover:to-red-400 disabled:opacity-60"
        >
          <Play className="h-4 w-4" /> {text.play}
        </button>
      </div>
    </article>
  );
}
