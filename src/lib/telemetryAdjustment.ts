// The collector's telemetry adjustment as the Live Racing page shows it (TelemetryAdjustmentBadge.tsx): which of the ten
// profiles, Wet to Push + 2, has the driver's Target Lap sooner or later on track. Pure. The collector is the only one to
// change it (TelemetryAdjuster.cs); every live update carries the latest, so the site never holds a state of its own that
// could go back to it. The names, feet and colors are the collector's (TelemetryAdjuster.NameParts, TargetLapShift.cs,
// AdjustmentColors in OverlayTheme.cs).

const BLUE = '#3B8BFF', CYAN = '#22D3EE', GREEN = '#2EB872', ORANGE = '#FF8A1F', RED = '#EF4444';

/** In order: the collector's name, the dictionaries' word and its number, and the feet from Target (- is sooner). */
export const ADJUSTMENT_PROFILES = [
  { name: 'Wet', word: 'wet', number: null, feet: -25, color: BLUE },
  { name: 'Cold 1', word: 'cold', number: 1, feet: -20, color: BLUE },
  { name: 'Cold 2', word: 'cold', number: 2, feet: -15, color: BLUE },
  { name: 'Warm 1', word: 'warm', number: 1, feet: -10, color: CYAN },
  { name: 'Warm 2', word: 'warm', number: 2, feet: -5, color: CYAN },
  { name: 'Target', word: 'target', number: null, feet: 0, color: GREEN },
  { name: 'Push 1', word: 'push', number: 1, feet: 5, color: ORANGE },
  { name: 'Push 2', word: 'push', number: 2, feet: 10, color: ORANGE },
  { name: 'Push +', word: 'pushPlus', number: null, feet: 15, color: RED },
  { name: 'Push + 2', word: 'pushPlus', number: 2, feet: 20, color: RED },
] as const;

export type AdjustmentProfile = (typeof ADJUSTMENT_PROFILES)[number];

/** Collector 1.154.0's five profiles that had other names, by the one with the same distance now. */
const EARLIER_NAMES = { Cold: 'Cold 1', Warm: 'Warm 1', Push: 'Push 2', 'Push Plus': 'Push +' } as const;

/** Every name a collector may send. */
export const ADJUSTMENT_NAMES = [
  ...ADJUSTMENT_PROFILES.map((p) => p.name),
  ...(Object.keys(EARLIER_NAMES) as (keyof typeof EARLIER_NAMES)[]),
];

/** directHotkey is only from 1.154.0. */
export const ADJUSTMENT_SOURCES = ['rotaryEncoder', 'directHotkey', 'collectorUI', 'webUI', 'reset', 'startup'] as const;

/** The profile to show, or null: a collector before 1.154.0, one that went offline, or a name that isn't one. By name,
 * as 1.154.0's indexes counted five profiles. */
export function adjustmentView(driver: {
  offline: boolean;
  telemetryAdjustment?: { currentProfile: string } | null;
}): AdjustmentProfile | null {
  const sent = driver.telemetryAdjustment;
  if (driver.offline || !sent) return null;
  const name = EARLIER_NAMES[sent.currentProfile as keyof typeof EARLIER_NAMES] ?? sent.currentProfile;
  return ADJUSTMENT_PROFILES.find((p) => p.name === name) ?? null;
}

/** "Cold 1 (-20)", "Push + (+15)", "Target", with the profile's word in the page's language. */
export function adjustmentLabel(profile: AdjustmentProfile, word: string): string {
  const name = profile.number ? `${word} ${profile.number}` : word;
  return profile.feet ? `${name} (${profile.feet > 0 ? '+' : ''}${profile.feet})` : name;
}
