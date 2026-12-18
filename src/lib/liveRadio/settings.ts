// RacingCoach Live Radio's settings (docs/live-radio.md): who may use it, how many conversation minutes each
// membership level gets a month, and how long one conversation may run. Saved whole in racingcoach."SiteSettings" (key
// live_radio, src/lib/liveRadio/store.ts); anything missing or invalid takes its default, so a bad save never breaks
// the radio. Pure, no imports, so the Admin page, the Live Radio tab and Node's tests use it directly.

// Who gets Live Radio: nobody, Admins only, or every member whose level has minutes (the default)
export const LIVE_RADIO_ROLLOUTS = ['off', 'admins', 'everyone'] as const;
export type LiveRadioRollout = (typeof LIVE_RADIO_ROLLOUTS)[number];

export const LIVE_RADIO_TIERS = ['Bronze', 'Silver', 'Gold'] as const;
export type LiveRadioTier = (typeof LIVE_RADIO_TIERS)[number];

// The three ways the driver talks to the engineer (docs/live-radio.md, Radio operating modes). Proactive is Phase 4
export const RADIO_MODES = ['pushToTalk', 'openMic'] as const;
export type RadioMode = (typeof RADIO_MODES)[number];

export type LiveRadioSettings = {
  rollout: LiveRadioRollout;
  // Conversation minutes a month (calendar month, UTC) per level: 0 not offered, null unlimited. Admins are never limited
  monthlyMinutes: Record<LiveRadioTier, number | null>;
  // The longest one connection may run before the radio ends it (and reconnects while minutes are left). ElevenLabs
  // ends a conversation at the agent's own maximum (its Advanced > Call limits) whichever comes first
  maxSessionMinutes: number;
  // Whether the agent's Security tab allows the client to override conversation.max_duration_seconds: only then is
  // the remaining allowance sent to ElevenLabs with each conversation, which then ends it there too
  durationOverrideEnabled: boolean;
  // The radio mode a driver starts in
  defaultMode: RadioMode;
  // How often the radio sends the agent the latest session facts as a contextual update, at most (seconds)
  contextIntervalSeconds: number;
};

export const DEFAULT_LIVE_RADIO_SETTINGS: LiveRadioSettings = {
  // Every member whose level has minutes: Silver and Gold (2026-12-18, the owner's decision); Bronze has none
  rollout: 'everyone',
  // Nothing is sold with Live Radio yet: Silver and Gold get a trial allowance the Admin changes
  monthlyMinutes: { Bronze: 0, Silver: 60, Gold: 300 },
  maxSessionMinutes: 60,
  durationOverrideEnabled: false,
  defaultMode: 'pushToTalk',
  contextIntervalSeconds: 15,
};

export const LIMITS = {
  monthlyMinutes: { min: 0, max: 100_000 },
  maxSessionMinutes: { min: 1, max: 240 },
  contextIntervalSeconds: { min: 5, max: 120 },
} as const;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function wholeNumber(value: unknown, fallback: number, { min, max }: { min: number; max: number }): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max ? Math.round(value) : fallback;
}

export function parseLiveRadioSettings(value: unknown): LiveRadioSettings {
  const raw = isObject(value) ? value : {};
  const d = DEFAULT_LIVE_RADIO_SETTINGS;
  const minutes = isObject(raw.monthlyMinutes) ? raw.monthlyMinutes : {};
  return {
    rollout: LIVE_RADIO_ROLLOUTS.includes(raw.rollout as LiveRadioRollout) ? (raw.rollout as LiveRadioRollout) : d.rollout,
    monthlyMinutes: Object.fromEntries(
      LIVE_RADIO_TIERS.map((tier) => [
        tier,
        minutes[tier] === null ? null : wholeNumber(minutes[tier], d.monthlyMinutes[tier] ?? 0, LIMITS.monthlyMinutes),
      ])
    ) as Record<LiveRadioTier, number | null>,
    maxSessionMinutes: wholeNumber(raw.maxSessionMinutes, d.maxSessionMinutes, LIMITS.maxSessionMinutes),
    durationOverrideEnabled: typeof raw.durationOverrideEnabled === 'boolean' ? raw.durationOverrideEnabled : d.durationOverrideEnabled,
    defaultMode: RADIO_MODES.includes(raw.defaultMode as RadioMode) ? (raw.defaultMode as RadioMode) : d.defaultMode,
    contextIntervalSeconds: wholeNumber(raw.contextIntervalSeconds, d.contextIntervalSeconds, LIMITS.contextIntervalSeconds),
  };
}
