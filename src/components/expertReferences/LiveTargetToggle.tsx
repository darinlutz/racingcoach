'use client';

import { useEffect, useState } from 'react';
import { Crosshair } from 'lucide-react';
import { useLanguage } from '@/components/LanguageProvider';
import { api } from './shared';

// Live target (docs/expert-references.md): this Admin's switch for taking the collector's live target from the
// matching expert reference instead of their Target Lap (src/lib/expertReferences/liveTarget.ts)
export default function LiveTargetToggle() {
  const { t: dictionary } = useLanguage();
  const t = dictionary.expertReferences.library.liveTarget;
  const [on, setOn] = useState<boolean | null>(null);
  const [status, setStatus] = useState<'saved' | 'failed' | null>(null);

  useEffect(() => {
    let live = true;
    void api<{ liveTarget: boolean }>('/api/admin/expert-references/live-target').then((result) => {
      if (live) setOn(result.ok ? result.data.liveTarget : false);
    });
    return () => {
      live = false;
    };
  }, []);

  async function change(next: boolean) {
    setOn(next);
    setStatus(null);
    const result = await api<{ liveTarget: boolean }>('/api/admin/expert-references/live-target', { method: 'PUT', json: { liveTarget: next } });
    if (result.ok) {
      setOn(result.data.liveTarget);
      setStatus('saved');
    } else {
      setOn(!next);
      setStatus('failed');
    }
  }

  return (
    <div className="rounded-xl border border-border bg-card p-4">
      <label className="flex items-start gap-3">
        <input
          type="checkbox"
          className="mt-1"
          checked={on ?? false}
          disabled={on === null}
          onChange={(e) => void change(e.target.checked)}
          data-track="expert-reference-live-target"
        />
        <span>
          <span className="flex items-center gap-1.5 font-semibold text-foreground">
            <Crosshair className="h-4 w-4 text-primary" aria-hidden />
            {t.title}
          </span>
          <span className="mt-1 block text-sm text-muted-foreground">{t.description}</span>
          {status === 'saved' && <span className="mt-1 block text-sm text-emerald-500">{t.saved}</span>}
          {status === 'failed' && <span className="mt-1 block text-sm text-red-500">{t.failed}</span>}
        </span>
      </label>
    </div>
  );
}
