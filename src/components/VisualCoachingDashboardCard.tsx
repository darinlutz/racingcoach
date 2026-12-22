import Link from 'next/link';
import { fill } from '@/lib/visualCoaching/format';
import type { VisualCoachingText } from '@/lib/i18n/dictionaries/visualCoachingText';
import type { VisualCoachingSummary } from '@/lib/visualCoaching/progressStore';

// My Dashboard's Visual Coaching card (docs/visual-coaching.md, Phase 6): the practice being worked on, the lesson to
// carry on with and the latest measured improvement, beside the Driver Rating card rather than repeating it. Admins
// only, like the Visual Coaching page.
export default function VisualCoachingDashboardCard({ summary, t }: { summary: VisualCoachingSummary; t: VisualCoachingText }) {
  const text = t.dashboardCard;
  return (
    <div className="grid gap-4 rounded-xl border border-border bg-card p-5 text-sm sm:grid-cols-3" data-testid="visual-coaching-card">
      <div>
        <div className="text-xs text-muted-foreground">{text.focus}</div>
        {summary.focus ? (
          <>
            <div className="font-semibold">{summary.focus.title}</div>
            <div className="text-xs text-muted-foreground">
              {summary.focus.areaName}
              {summary.focus.verdict && summary.focus.verdict !== 'collecting' ? ` · ${t.progress.verdicts[summary.focus.verdict]}` : ''}
            </div>
          </>
        ) : (
          <div className="text-muted-foreground">{text.none}</div>
        )}
      </div>
      <div>
        <div className="text-xs text-muted-foreground">{text.improvement}</div>
        <div className={summary.improvement ? 'font-semibold text-emerald-500' : 'text-muted-foreground'}>
          {summary.improvement ? fill(text.improvementText, { title: summary.improvement.title, pct: summary.improvement.gapClosedPct }) : text.noImprovement}
        </div>
      </div>
      <div className="flex flex-col items-start gap-2 sm:items-end">
        {summary.continueLesson && (
          <Link href="/visual-coaching?tab=progress" className="rounded-md bg-gradient-to-r from-red-600 to-red-500 px-3 py-1.5 font-semibold text-white">
            {text.continueLesson}
          </Link>
        )}
        <Link href="/visual-coaching" className="rounded-md border border-border px-3 py-1.5 font-semibold hover:bg-secondary">
          {text.viewAll}
        </Link>
      </div>
    </div>
  );
}
