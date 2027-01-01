// The collector's telemetry adjustment as the Live Racing page shows it (TelemetryAdjustmentBadge.tsx): which of Cold,
// Warm, Target, Push and Push Plus has the driver's Target Lap sooner or later on track. Pure. The collector is the
// only one to change it (TelemetryAdjuster.cs); every live update carries the latest, so the site never holds a state
// of its own that could go back to it. The colors are the collector's AdjustmentColors (OverlayTheme.cs).

export const ADJUSTMENT_PROFILES = [
  { name: 'Cold', key: 'cold', color: '#3B8BFF' },
  { name: 'Warm', key: 'warm', color: '#22D3EE' },
  { name: 'Target', key: 'target', color: '#2EB872' },
  { name: 'Push', key: 'push', color: '#FF8A1F' },
  { name: 'Push Plus', key: 'pushPlus', color: '#EF4444' },
] as const;

export type AdjustmentProfile = (typeof ADJUSTMENT_PROFILES)[number];

export const ADJUSTMENT_SOURCES = ['rotaryEncoder', 'directHotkey', 'collectorUI', 'webUI', 'reset', 'startup'] as const;

/** The profile to show, or null: a collector before 1.154.0, one that went offline, or a name and index that disagree. */
export function adjustmentView(driver: {
  offline: boolean;
  telemetryAdjustment?: { currentProfile: string; profileIndex: number } | null;
}): AdjustmentProfile | null {
  const sent = driver.telemetryAdjustment;
  if (driver.offline || !sent) return null;
  const profile = ADJUSTMENT_PROFILES[sent.profileIndex];
  return profile?.name === sent.currentProfile ? profile : null;
}
