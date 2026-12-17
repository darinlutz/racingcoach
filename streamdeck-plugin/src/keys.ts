import type { DeckState } from '../../lighting-agent/lib/deckState.ts';

// The RacingCoach Lighting plugin's keys (docs/lighting/STREAM_DECK.md, The plugin): which actions there are, what
// each key shows from the agent's state, and the agent request a press makes. Pure, no I/O, so the tests and the
// profile builder use it as the plugin does. A key is dark with its color along the bottom; lit (a ring in its color
// and the full band) when it's what's in force, e.g. the active scene or a running test; dimmed with a red dot while
// the agent can't be reached. The text is the key's title, which the plugin sets. A key with an icon (the LED Lights
// icons from Lovable, bundled in the plugin's imgs/led) shows the icon instead, with its label already on it: lit is a
// white ring around it, a brightness key gets its level in a badge, and the Status key a dot for its health.

export const PLUGIN_UUID = 'app.racingcoach.lighting';
export const KINDS = ['mode', 'scene', 'zone', 'color', 'brightness', 'power', 'test', 'restore', 'status', 'page'] as const;
export type Kind = (typeof KINDS)[number];
export const actionUuid = (kind: Kind) => `${PLUGIN_UUID}.${kind}`;
export function kindOf(uuid: string): Kind | null {
  const kind = uuid.startsWith(`${PLUGIN_UUID}.`) ? uuid.slice(PLUGIN_UUID.length + 1) : '';
  return (KINDS as readonly string[]).includes(kind) ? (kind as Kind) : null;
}

// A key's settings, chosen in its property inspector (or the bundled profile). Every field is optional: a key without
// one does its kind's default
export type Settings = {
  mode?: string; // mode: automatic | manual | test | disabled
  scene?: string; // scene: a scene id
  zone?: string; // zone: a zone id
  op?: string; // zone: toggle | on | off; power: off | on | toggle
  color?: string; // color: RRGGBB or RRGGBBWW
  action?: string; // brightness: increase | decrease | set
  percent?: number; // brightness set
  step?: number; // brightness dial: percent per tick
  event?: string; // test: a rule event
  what?: string; // restore: baseline | defaults
  label?: string; // the title, instead of the one made from the settings
  icon?: string; // one of the plugin's LED icons, e.g. 09_Race
};

// An icon's name, as the plugin's imgs/led files are named (never a path)
export const cleanIcon = (value: unknown): string | null => (typeof value === 'string' && /^[A-Za-z0-9_]{1,64}$/.test(value) ? value : null);

// How the plugin reaches the agent
export type LinkStatus = 'ok' | 'connecting' | 'offline' | 'unauthorized' | 'notSetUp' | 'noLocalToken';

export type View = {
  color: string;
  lit: boolean;
  dim: boolean;
  alert: boolean;
  title: string;
  // An icon key's picture, its level badge (brightness) and its health dot (Status), as RRGGBB
  icon?: string | null;
  badge?: string | null;
  dot?: string | null;
};

export type Command = { path: string; body: Record<string, unknown> } | { open: 'page' };

export const MODE_KEYS: Record<string, [string, string]> = {
  automatic: ['Automatic', '15803D'],
  manual: ['Manual', 'B45309'],
  test: ['Test Mode', '7C3AED'],
  disabled: ['Disabled', '4B5563'],
};
export const TEST_KEYS: Record<string, [string, string]> = {
  pitLimiter: ['Pit Limiter Test', '0050FF'],
  yellowFlag: ['Yellow Flag Test', 'FFD000'],
  redFlag: ['Red Flag Test', 'DC2626'],
  greenFlag: ['Green Flag Test', '16A34A'],
  checkeredFlag: ['Checkered Flag Test', 'E5E7EB'],
  debrisFlag: ['Debris Flag Test', 'FFB400'],
  whiteFlag: ['White Flag Test', 'FAFAF9'],
  blackFlag: ['Black Flag Test', '111111'],
  blueFlag: ['Blue Flag Test', '0000FF'],
  fastestLap: ['Fastest Lap Test', '8000FF'],
};
const COLOR_NAMES: Record<string, string> = { '00FF00': 'Green', FFB400: 'Amber', '8000FF': 'Purple', '0000FF': 'Blue', FF0000: 'Red', FFFFFF: 'White' };
// The scenes' colors when the agent hasn't said (the Mac button apps' icons)
const SCENE_COLORS: Record<string, string> = { race: 'E5E7EB', garage: 'FFFFFF', broadcast: '1D4ED8', night: 'C2410C', white: 'FAFAF9', blue: '0000FF', red: 'FF0000', off: '111111' };
const ZONE_OFF = '374151';
const RED = 'DC2626';
const AMBER = 'B45309';
const GREEN = '15803D';

const HEX = /^[0-9A-F]{6}([0-9A-F]{2})?$/;
export const cleanHex = (value: unknown): string | null => {
  const hex = typeof value === 'string' ? value.replace(/^#/, '').toUpperCase() : '';
  return HEX.test(hex) ? hex : null;
};
// RRGGBBWW as one RRGGBB: the white lifts each channel (the agent's rgbwHex)
export function displayHex(hex: string): string {
  if (hex.length === 6) return hex;
  const n = (i: number) => parseInt(hex.slice(i, i + 2), 16);
  const w = n(6);
  return [n(0), n(2), n(4)].map((c) => Math.min(255, c + w).toString(16).padStart(2, '0')).join('').toUpperCase();
}

// A title in lines of about 9 letters, at most 3 (a key fits that at Stream Deck's default size)
export function wrapTitle(text: string, width = 9): string {
  const lines: string[] = [];
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const last = lines[lines.length - 1];
    if (last !== undefined && last.length + 1 + word.length <= width) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  return lines.slice(0, 3).join('\n');
}

// A scene's short name for a key: "Race Mode" is Race
const shortScene = (name: string) => name.replace(/\s+Mode$/i, '');

// The settings with each kind's defaults filled in
export function withDefaults(kind: Kind, s: Settings, state: DeckState | null): Settings {
  switch (kind) {
    case 'mode':
      return { ...s, mode: MODE_KEYS[s.mode ?? ''] ? s.mode : 'automatic' };
    case 'scene':
      return { ...s, scene: s.scene || state?.scenes[0]?.id || 'race' };
    case 'zone':
      return { ...s, zone: s.zone || state?.zones[0]?.id || 'cockpit', op: ['toggle', 'on', 'off'].includes(s.op ?? '') ? s.op : 'toggle' };
    case 'color':
      return { ...s, color: cleanHex(s.color) ?? 'FFFFFF' };
    case 'brightness': {
      const action = ['increase', 'decrease', 'set'].includes(s.action ?? '') ? s.action : 'increase';
      const percent = typeof s.percent === 'number' && Number.isFinite(s.percent) ? Math.max(0, Math.min(100, Math.round(s.percent))) : 50;
      const step = typeof s.step === 'number' && s.step >= 1 && s.step <= 25 ? Math.round(s.step) : 5;
      return { ...s, action, percent, step };
    }
    case 'power':
      return { ...s, op: ['off', 'on', 'toggle'].includes(s.op ?? '') ? s.op : 'off' };
    case 'test':
      return { ...s, event: TEST_KEYS[s.event ?? ''] ? s.event : 'pitLimiter' };
    case 'restore':
      return { ...s, what: s.what === 'defaults' ? 'defaults' : 'baseline' };
    default:
      return s;
  }
}

const pct = (state: DeckState) => Math.round(state.masterBrightness * 100);

function statusView(state: DeckState | null, link: LinkStatus): View {
  const problem: Partial<Record<LinkStatus, string>> = {
    notSetUp: 'Pair with the Mac',
    noLocalToken: 'Agent not installed',
    offline: 'Agent offline',
    connecting: 'Connecting',
    unauthorized: 'Pair again',
  };
  if (link !== 'ok' || !state) return { color: RED, lit: true, dim: false, alert: true, title: wrapTitle(problem[link] ?? 'Agent offline') };
  const mode = { AUTOMATIC: 'Auto', MANUAL: 'Manual', TEST: 'Test', DISABLED: 'Disabled' }[state.mode] ?? state.mode;
  const scene = state.allOff ? 'All off' : shortScene(state.scenes.find((s) => s.id === state.scene)?.name ?? state.scene);
  const { online, total } = state.controllers;
  const healthy = state.site === 'connected' && online === total;
  return {
    color: healthy ? GREEN : AMBER,
    lit: true,
    dim: false,
    alert: false,
    title: [mode, (state.activeOverride ?? scene).slice(0, 10), `${online}/${total} lights`].join('\n'),
  };
}

// What a key shows
export function keyView(kind: Kind, settings: Settings, state: DeckState | null, link: LinkStatus): View {
  const view = plainView(kind, settings, state, link);
  const icon = cleanIcon(settings.icon);
  if (!icon) return view;
  const live = link === 'ok' && state !== null;
  const label = typeof settings.label === 'string' ? settings.label.trim() : '';
  const s = withDefaults(kind, settings, state);
  return {
    ...view,
    icon,
    // The icon has its own label; a Title setting still goes on top
    title: label ? label.replace(/\\n/g, '\n') : '',
    badge: kind === 'brightness' && live && s.action !== 'set' ? `${pct(state)}%` : null,
    dot: kind === 'status' ? view.color : !live ? 'EF4444' : null,
    dim: kind === 'status' ? false : view.dim,
  };
}

function plainView(kind: Kind, settings: Settings, state: DeckState | null, link: LinkStatus): View {
  if (kind === 'status') return statusView(state, link);
  const s = withDefaults(kind, settings, state);
  const live = link === 'ok' && state !== null;
  let color = '4B5563';
  let lit = false;
  let title = '';
  let disabled = false;
  if (kind === 'mode') {
    [title, color] = MODE_KEYS[s.mode!];
    lit = live && state.mode === s.mode!.toUpperCase();
  } else if (kind === 'scene') {
    const scene = state?.scenes.find((x) => x.id === s.scene);
    title = shortScene(scene?.name ?? s.scene!);
    color = scene?.color ?? SCENE_COLORS[s.scene!] ?? '6B7280';
    lit = live && !state.allOff && state.scene === s.scene;
    disabled = live && !scene;
  } else if (kind === 'zone') {
    const zone = state?.zones.find((z) => z.id === s.zone);
    title = zone?.name ?? s.zone!;
    color = zone?.on && zone.color ? zone.color : ZONE_OFF;
    lit = live && zone?.on === true;
    disabled = live && (!zone || !zone.enabled);
  } else if (kind === 'color') {
    const hex = s.color!;
    color = displayHex(hex);
    title = COLOR_NAMES[hex] ?? `#${hex.slice(0, 6)}`;
    const zones = state?.zones.filter((z) => z.enabled && !z.protected) ?? [];
    lit = live && !state.allOff && zones.length > 0 && zones.every((z) => z.on && z.color === color);
  } else if (kind === 'brightness') {
    const word = s.action === 'increase' ? 'Brighter' : s.action === 'decrease' ? 'Dimmer' : `Brightness ${s.percent}%`;
    color = s.action === 'decrease' ? '57534E' : 'D6D3D1';
    title = live && s.action !== 'set' ? `${word}\n${pct(state)}%` : word;
    lit = live && s.action === 'set' && pct(state) === s.percent;
  } else if (kind === 'power') {
    title = s.op === 'on' ? 'All On' : s.op === 'off' ? 'All Off' : live ? (state.allOff ? 'Lights Off' : 'Lights On') : 'Lights';
    color = s.op === 'on' ? 'F5F5F4' : s.op === 'off' ? '000000' : live && !state.allOff ? 'F5F5F4' : '000000';
    lit = live && (s.op === 'off' ? state.allOff : !state.allOff);
  } else if (kind === 'test') {
    [title, color] = TEST_KEYS[s.event!];
    lit = live && state.tests[s.event as keyof DeckState['tests']] === true;
  } else if (kind === 'restore') {
    title = s.what === 'defaults' ? 'Restore Defaults' : 'Restore Baseline';
    color = s.what === 'defaults' ? '134E4A' : '0F766E';
  } else if (kind === 'page') {
    title = 'Lighting Page';
    color = '0E7490';
  }
  const label = typeof settings.label === 'string' ? settings.label.trim() : '';
  return { color, lit, dim: !live || disabled, alert: !live, title: label ? label.replace(/\\n/g, '\n') : wrapTitle(title) };
}

// The agent request a key press makes (null: nothing to do)
export function commandFor(kind: Kind, settings: Settings, state: DeckState | null): Command | null {
  const s = withDefaults(kind, settings, state);
  switch (kind) {
    case 'mode':
      return { path: '/mode', body: { mode: s.mode } };
    case 'scene':
      return { path: `/scenes/${encodeURIComponent(s.scene!)}/activate`, body: {} };
    case 'zone':
      return { path: `/zones/${encodeURIComponent(s.zone!)}/state`, body: s.op === 'toggle' ? { toggle: true } : { on: s.op === 'on' } };
    case 'color':
      return { path: '/color', body: { color: s.color } };
    case 'brightness':
      return { path: '/brightness', body: s.action === 'set' ? { percent: s.percent } : { action: s.action } };
    case 'power': {
      const off = s.op === 'off' || (s.op === 'toggle' && state !== null && !state.allOff);
      return { path: off ? '/all-off' : '/all-on', body: {} };
    }
    case 'test':
      return { path: '/test/event', body: { event: s.event, toggle: true } };
    case 'restore':
      return { path: '/restore', body: { what: s.what } };
    case 'status':
    case 'page':
      return { open: 'page' };
  }
}

// A brightness dial turned: the new master brightness, from the one last asked for (so fast turns add up)
export function dialPercent(current: number, ticks: number, settings: Settings): number {
  const step = withDefaults('brightness', settings, null).step!;
  return Math.max(0, Math.min(100, Math.round(current + ticks * step)));
}

// Too dark to see on the key's black: drawn in a dark grey instead
function visible(hex: string): string {
  const n = (i: number) => parseInt(hex.slice(i, i + 2), 16);
  return 0.2126 * n(0) + 0.7152 * n(2) + 0.0722 * n(4) < 28 ? '3F3F46' : hex;
}

const svgUrl = (parts: string[]) => `data:image/svg+xml;charset=utf8,${encodeURIComponent(parts.join(''))}`;

// The key's picture, 144x144 (the XL's key at 2x), as an SVG data URL. Colors are checked hex and the badge only
// digits and %, so nothing else gets in. iconUrl is the icon's PNG as a data URL (the plugin reads it); without it, an
// icon key is drawn plain
export function keySvg(view: View, iconUrl?: string | null): string {
  if (view.icon && iconUrl && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(iconUrl)) {
    const badge = view.badge && /^\d{1,3}%$/.test(view.badge) ? view.badge : null;
    const dot = view.dot ? cleanHex(view.dot) : null;
    return svgUrl([
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="144" height="144" viewBox="0 0 144 144">',
      `<image x="0" y="0" width="144" height="144" href="${iconUrl}" xlink:href="${iconUrl}"/>`,
      view.dim ? '<rect width="144" height="144" fill="#000000" fill-opacity="0.6"/>' : '',
      view.lit && !view.dim ? '<rect x="3" y="3" width="138" height="138" rx="18" fill="none" stroke="#FFFFFF" stroke-width="6"/>' : '',
      badge
        ? `<rect x="8" y="8" width="56" height="26" rx="13" fill="#000000" fill-opacity="0.7"/><text x="36" y="27" font-family="Arial, Helvetica, sans-serif" font-size="17" font-weight="700" fill="#FFFFFF" text-anchor="middle">${badge}</text>`
        : '',
      dot ? `<circle cx="124" cy="20" r="11" fill="#${dot}" stroke="#000000" stroke-width="3"/>` : '',
      '</svg>',
    ]);
  }
  const color = `#${visible(cleanHex(view.color) ?? '4B5563')}`;
  const band = view.dim ? 0.18 : view.lit ? 1 : 0.45;
  const parts = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144">',
    '<rect width="144" height="144" fill="#0B0B0C"/>',
    `<rect y="114" width="144" height="30" fill="${color}" fill-opacity="${band}"/>`,
    view.lit && !view.dim ? `<rect x="5" y="5" width="134" height="134" rx="16" fill="none" stroke="${color}" stroke-width="8"/>` : '',
    view.alert ? '<circle cx="124" cy="20" r="10" fill="#EF4444"/>' : '',
    '</svg>',
  ];
  return svgUrl(parts);
}
