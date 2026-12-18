'use client';

import { useState } from 'react';
import type { LiveRadioText } from '@/lib/i18n/dictionaries/liveRadioText';
import type { DeskStats } from '@/lib/liveRadio/radioDesk';

// The Live Radio tab's collapsible radio statistics (docs/live-radio.md): how often the engineer spoke up on its own,
// how often the driver asked, and what the decision engine held back, since the radio connected.

export default function RadioStats({
  text,
  stats,
  driverTurns,
  averageLatency,
  now,
}: {
  text: LiveRadioText;
  stats: DeskStats | null;
  driverTurns: number;
  averageLatency: number | null;
  now: number;
}) {
  const t = text.stats;
  const [open, setOpen] = useState(false);
  const minutes = stats ? Math.max(1 / 60, (now - stats.startedAt) / 60_000) : null;
  const rows: [string, string][] = stats
    ? [
        [t.proactive, String(stats.transmitted)],
        [t.perLap, stats.laps > 0 ? (stats.transmitted / stats.laps).toFixed(2) : '—'],
        [t.perMinute, minutes ? (stats.transmitted / minutes).toFixed(2) : '—'],
        [t.driverInitiated, String(driverTurns)],
        [t.critical, String(stats.critical)],
        [t.suppressed, String(stats.suppressed)],
        [t.deferred, String(stats.deferred)],
        [t.duplicates, String(stats.duplicates)],
        [t.aggregated, String(stats.aggregated)],
        [t.averageLatency, averageLatency === null ? '—' : `${averageLatency} ms`],
      ]
    : [];
  return (
    <section className="rounded-xl border border-border bg-card p-4">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center justify-between text-sm font-bold uppercase tracking-widest text-foreground"
      >
        <span>{t.title}</span>
        <span className="text-xs font-semibold normal-case tracking-normal text-muted-foreground">{open ? t.hide : t.show}</span>
      </button>
      {open && (
        <div className="mt-3 space-y-1">
          {rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">—</p>
          ) : (
            rows.map(([label, value]) => (
              <div key={label} className="flex items-center justify-between gap-3 text-sm">
                <span className="text-muted-foreground">{label}</span>
                <span className="font-mono tabular-nums text-foreground">{value}</span>
              </div>
            ))
          )}
        </div>
      )}
    </section>
  );
}
