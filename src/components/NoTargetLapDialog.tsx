'use client';

import { useEffect, useId, useRef } from 'react';
import { Target } from 'lucide-react';
import { useLanguage } from '@/components/LanguageProvider';

// Debrief Coach's "Select a Target Lap first": shown when Run Debrief is pressed without a Target Lap of the selected
// track (hasTargetLapTargets in src/lib/lapData.ts), as the focus areas' targets come from it. One OK button; Escape
// or a click outside closes it too. Fades and scales like ConfirmDialog (always rendered, hidden while closed).
export default function NoTargetLapDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useLanguage();
  const okRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    okRef.current?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      previous?.focus();
    };
  }, [open, onClose]);

  return (
    <div
      aria-hidden={!open}
      onClick={onClose}
      className={`fixed inset-0 z-50 flex items-center justify-center bg-black/70 px-4 transition-[opacity,visibility] duration-200 ease-out ${
        open ? 'visible opacity-100' : 'invisible opacity-0 pointer-events-none'
      }`}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(e) => e.stopPropagation()}
        className={`w-full max-w-sm rounded-xl bg-card border border-border p-6 shadow-xl transition-transform duration-200 ease-out ${
          open ? 'scale-100 translate-y-0' : 'scale-95 translate-y-2'
        }`}
      >
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary/15 text-primary">
            <Target className="h-6 w-6" aria-hidden />
          </span>
          <h2 id={titleId} className="text-lg font-bold text-foreground">
            {t.debrief.noTargetTitle}
          </h2>
        </div>
        <p className="mt-3 text-sm text-muted-foreground">{t.debrief.noTargetBody}</p>
        <button
          ref={okRef}
          type="button"
          onClick={onClose}
          className="mt-6 w-full px-4 py-2 rounded-lg font-semibold text-white bg-primary hover:bg-primary-strong transition-colors"
        >
          {t.common.ok}
        </button>
      </div>
    </div>
  );
}
