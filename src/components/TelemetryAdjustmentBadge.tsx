'use client';

import { useLanguage } from '@/components/LanguageProvider';
import { ADJUSTMENT_PROFILES, adjustmentLabel, type AdjustmentProfile } from '@/lib/telemetryAdjustment';

// The driver's telemetry adjustment on the Live Racing page (adjustmentView in src/lib/telemetryAdjustment.ts): its name
// with the feet from Target, and ten segments with the one that's on lit, like the collector's. Only shows it; the driver changes it in the
// collector, on its card or with a rotary encoder. Updates with the page's live polling.
export default function TelemetryAdjustmentBadge({ profile }: { profile: AdjustmentProfile }) {
  const { t } = useLanguage();
  const a = t.liveRacing.adjustment;
  const index = ADJUSTMENT_PROFILES.indexOf(profile);
  return (
    <div
      role="status"
      aria-live="polite"
      title={a.tip}
      data-telemetry-adjustment={profile.name}
      className="flex items-center gap-3 rounded-md border border-border bg-muted/40 px-3 py-2"
    >
      <span className="text-xs text-muted-foreground">{a.label}</span>
      <span className="font-display text-sm font-bold tracking-wider text-foreground">{adjustmentLabel(profile, a[profile.word])}</span>
      <span aria-hidden className="ml-auto flex items-center gap-1">
        {ADJUSTMENT_PROFILES.map((p, i) => (
          <span
            key={p.name}
            className={`w-2.5 rounded-sm transition-all duration-150 ${i === index ? 'h-2.5' : 'h-1 opacity-30'}`}
            style={{ backgroundColor: p.color }}
          />
        ))}
      </span>
      <span className="text-xs tabular-nums text-muted-foreground">
        {index + 1} / {ADJUSTMENT_PROFILES.length}
      </span>
    </div>
  );
}
