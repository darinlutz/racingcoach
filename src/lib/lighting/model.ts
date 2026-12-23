// The lighting installation's configuration: controllers, zones, scenes and event rules (docs/lighting/README.md).
// Pure types, defaults and validation; no I/O. Shared by the website (lightingConfig.ts keeps it in Postgres, the
// authoritative copy) and the Mac agent (lighting-agent/, which caches it), so both accept exactly the same configs.

export type Rgbw = [number, number, number, number];

// What a zone shows. brightness 0-255 (WLED's segment bri); effect is WLED's effect id (0 is solid); transitionMs is
// the fade into it
export type ZoneLook = {
  on: boolean;
  color: Rgbw;
  brightness: number;
  effect: number;
  transitionMs: number;
  // The segment split into equal parts, in order from its first LED, each in its own color (the meatball's quarters);
  // color is then the first part's. None: the whole segment in color
  pattern?: Rgbw[];
  // The pattern's colors repeated along the segment one LED each (the checkered flag's white, off, white, off, ...),
  // rather than as equal parts
  repeat?: boolean;
};

export type Controller = {
  id: string;
  name: string;
  // A private address on the home network (a DHCP reservation), only ever used by this agent
  host: string;
  port: number;
};

export type Zone = {
  id: string;
  name: string;
  controllerId: string;
  // The WLED segment this zone is
  segmentId: number;
  enabled: boolean;
  // A ceiling on this zone's brightness, 0-255, whatever a scene, rule or command asks for
  maxBrightness: number;
  // Takes part in racing events (rules whose zones are 'automatic')
  automatic: boolean;
  // Never changed by scenes, rules or all off unless they name it (pedal illumination, the engineer's task light)
  protected: boolean;
};

export type Scene = {
  id: string;
  name: string;
  // Each zone's look in this scene; zones not listed keep their look, protected zones are skipped unless listed
  zones: Record<string, Partial<ZoneLook>>;
  // The look of every other unprotected zone, when given
  all?: Partial<ZoneLook>;
};

// The racing events rules answer. The pit limiter, the meatball (iRacing's repair flag, the driver's own black flag
// with the orange disc), iRacing's session flags (checkered, green, white, debris) and the driver's own black and blue
// flags, and the driver setting the session's fastest lap have verified sources; the others are ready for when one is
// (docs/lighting/README.md, Event rules)
export const RULE_EVENTS = [
  'pitLimiter',
  'meatballFlag',
  'greenFlag',
  'yellowFlag',
  'redFlag',
  'checkeredFlag',
  'debrisFlag',
  'whiteFlag',
  'blackFlag',
  'blueFlag',
  'fastestLap',
  'lowFuel',
  'personalBest',
  'positionChange',
] as const;
export type RuleEvent = (typeof RULE_EVENTS)[number];
export const SUPPORTED_RULE_EVENTS: readonly RuleEvent[] = ['pitLimiter', 'meatballFlag', 'checkeredFlag', 'greenFlag', 'yellowFlag', 'debrisFlag', 'whiteFlag', 'blackFlag', 'blueFlag', 'fastestLap'];
// Events that happen at a moment rather than stay on (the session's fastest lap): each one starts the rule's look
// again, for this long
export const MOMENTARY_EVENTS: readonly RuleEvent[] = ['fastestLap'];
export const MOMENTARY_EVENT_MS = 4000;

// A rule's look that cycles its colors (2 to MAX_ALTERNATE_COLORS) every everyMs: each place takes the next color in
// the list, the last going back to the first. With parts, each zone's segment is split into that many equal parts,
// the first in the first color, the next in the second and so on (the meatball on its one strand: white, orange,
// white, orange, then orange, white, orange, white). With everyLed, every LED takes the color after the one before it
// (the checkered flag: white, off, white, off; the black flag: red, off, white, red, off, white, then off, white, red,
// ...). Without either, a zone takes the color of its WLED segment's number. still: the colors never move (the white
// flag's white, off, white, off)
export type Alternate = { colors: Rgbw[]; everyMs: number; parts?: number; everyLed?: boolean; still?: boolean };

export type Rule = {
  id: string;
  name: string;
  event: RuleEvent;
  enabled: boolean;
  // Higher wins when several apply to a zone
  priority: number;
  // 'automatic' is every enabled zone that takes part in racing events
  zones: 'automatic' | string[];
  look: Partial<ZoneLook>;
  // Seconds an event's look lasts at most (0: while the event lasts)
  durationSeconds: number;
  // Only while the baseline scene is one of these (e.g. Race Mode); none: whatever the scene
  scenes?: string[];
  // The look's color alternates between two (the look's other settings still apply)
  alternate?: Alternate;
  // A test of this event (the CLI's, a Stream Deck's or the Test Lab's, never a live one) also sets this rule off:
  // the owner tests the meatball with the Yellow Flag Test button
  testEvent?: RuleEvent;
};

export type Settings = {
  // Telemetry older than this ends racing overrides and the baseline comes back
  staleTelemetryMs: number;
  // A test event's look ends after this, in case its off never comes
  testEventMaxMs: number;
  // The master brightness, 0-1, applied on top of every look
  masterBrightness: number;
  // Shortest time between changes of one zone, so an event flapping on and off doesn't flash the room
  minChangeIntervalMs: number;
  // The fade between looks when one doesn't say
  defaultTransitionMs: number;
};

export type LightingConfig = {
  // The site's version of it (lightingConfig.ts), or 0 for one that isn't the site's (the Mac's own, before its first
  // sync)
  version: number;
  controllers: Controller[];
  zones: Zone[];
  scenes: Scene[];
  rules: Rule[];
  settings: Settings;
  // The baseline scene the agent starts in
  startScene: string;
};

export const OFF: Rgbw = [0, 0, 0, 0];
export const WHITE: Rgbw = [0, 0, 0, 255];
export const BLUE: Rgbw = [0, 0, 255, 0];
export const RED: Rgbw = [255, 0, 0, 0];
export const ORANGE: Rgbw = [255, 80, 0, 0];
export const DARK_GREEN: Rgbw = [0, 70, 0, 0];
export const LIGHT_GREEN: Rgbw = [90, 255, 40, 0];
export const YELLOW: Rgbw = [255, 170, 0, 0];
export const DARK_YELLOW: Rgbw = [110, 70, 0, 0];
export const LIGHT_YELLOW: Rgbw = [255, 230, 40, 0];
export const PURPLE: Rgbw = [128, 0, 255, 0];

// The most colors an alternating rule cycles through
export const MAX_ALTERNATE_COLORS = 4;

// The most parts an alternating rule splits a segment into
export const MAX_PATTERN_PARTS = 16;

// The meatball rule (the owner's design): in Race Mode, the strand in quarters, white, orange, white, orange, swapping
// every second while the flag is out; the Yellow Flag Test button tries it. Each of segments 0-3 is split in quarters
// (the owner's strand is segment 0; the others are the controller's other outputs). Segment 3's zone is protected by
// default, so the rule names the zones rather than taking the automatic ones
export function meatballRule(zones: Pick<Zone, 'id' | 'segmentId' | 'controllerId'>[]): Rule {
  const named = strandZones(zones);
  return {
    id: 'meatball-flag',
    name: 'Meatball flag',
    event: 'meatballFlag',
    enabled: true,
    priority: 25,
    zones: named.length ? named : 'automatic',
    look: { on: true, color: WHITE, brightness: 200, effect: 0, transitionMs: 0 },
    durationSeconds: 0,
    scenes: ['race'],
    alternate: { colors: [WHITE, ORANGE], everyMs: 1000, parts: 4 },
    testEvent: 'yellowFlag',
  };
}

// The zones on segments 0-3 of segment 0's controller (the owner's strand and the controller's other outputs)
function strandZones(zones: Pick<Zone, 'id' | 'segmentId' | 'controllerId'>[]): string[] {
  const controllerId = zones.find((z) => z.segmentId === 0)?.controllerId ?? zones[0]?.controllerId;
  return zones.filter((z) => z.controllerId === controllerId && z.segmentId >= 0 && z.segmentId <= 3).map((z) => z.id);
}

// The checkered flag rule (the owner's design): in Race Mode, every LED white, off, white, off, ..., swapping every
// second while iRacing shows the checkered flag; the Red Flag Test button tries it. Above the red flag's priority, so
// the Red Flag Test shows it even with the red flag rule on
export function checkeredRule(zones: Pick<Zone, 'id' | 'segmentId' | 'controllerId'>[]): Rule {
  const named = strandZones(zones);
  return {
    id: 'checkered-flag',
    name: 'Checkered flag',
    event: 'checkeredFlag',
    enabled: true,
    priority: 35,
    zones: named.length ? named : 'automatic',
    look: { on: true, color: WHITE, brightness: 200, effect: 0, transitionMs: 0 },
    durationSeconds: 0,
    scenes: ['race'],
    alternate: { colors: [WHITE, OFF], everyMs: 1000, everyLed: true },
    testEvent: 'redFlag',
  };
}

// The owner's LED by LED flag designs, all in Race Mode on the strand, every LED a step along the colors from the one
// before it, moving one step every second (the white flag's never move), each tried by its own Stream Deck key
// (src/lib/lighting/streamDeckLayout.ts). The fastest lap's shows for MOMENTARY_EVENT_MS after the driver sets the
// session's fastest lap
function ledRule(id: string, name: string, event: RuleEvent, priority: number, colors: Rgbw[], extra: Partial<Rule> = {}, everyMs = 1000) {
  return (zones: Pick<Zone, 'id' | 'segmentId' | 'controllerId'>[]): Rule => {
    const named = strandZones(zones);
    return {
      id,
      name,
      event,
      enabled: true,
      priority,
      zones: named.length ? named : 'automatic',
      look: { on: true, color: colors[0], brightness: 200, effect: 0, transitionMs: 0 },
      durationSeconds: 0,
      scenes: ['race'],
      alternate: { colors, everyMs, everyLed: true },
      ...extra,
    };
  };
}

export const greenFlagRule = ledRule('green-flag', 'Green flag', 'greenFlag', 15, [DARK_GREEN, LIGHT_GREEN]);
// The yellow flag (a local yellow or a full-course caution, waved or not): every LED dark yellow, light yellow, dark
// yellow, ..., swapping every half second
export const yellowFlagRule = ledRule('yellow-flag', 'Yellow flag', 'yellowFlag', 20, [DARK_YELLOW, LIGHT_YELLOW], {}, 500);
export const debrisFlagRule = ledRule('debris-flag', 'Debris flag', 'debrisFlag', 18, [RED, YELLOW]);
export const blueFlagRule = ledRule('blue-flag', 'Blue flag', 'blueFlag', 22, [BLUE, BLUE, ORANGE]);
export const whiteFlagRule = (zones: Pick<Zone, 'id' | 'segmentId' | 'controllerId'>[]): Rule => {
  const rule = ledRule('white-flag', 'White flag', 'whiteFlag', 24, [WHITE, OFF])(zones);
  return { ...rule, alternate: { ...rule.alternate!, still: true } };
};
export const blackFlagRule = ledRule('black-flag', 'Black flag', 'blackFlag', 28, [RED, OFF, WHITE]);
export const fastestLapRule = ledRule('fastest-lap', 'Session fastest lap', 'fastestLap', 40, [PURPLE, OFF], { durationSeconds: MOMENTARY_EVENT_MS / 1000 });

const BUILT_IN_RULES = [
  ['meatballFlag', meatballRule],
  ['checkeredFlag', checkeredRule],
  ['greenFlag', greenFlagRule],
  ['yellowFlag', yellowFlagRule],
  ['debrisFlag', debrisFlagRule],
  ['whiteFlag', whiteFlagRule],
  ['blackFlag', blackFlagRule],
  ['blueFlag', blueFlagRule],
  ['fastestLap', fastestLapRule],
] as const;

// A configuration from before a built-in rule gets it (once it has one, the owner's changes to it are kept). The
// yellow flag's rule from before it had a source (off, one solid color) is replaced by the LED by LED one
export function withBuiltInRules(config: LightingConfig): LightingConfig {
  let rules = config.rules.filter((r) => !(r.event === 'yellowFlag' && !r.alternate && !r.enabled));
  for (const [event, make] of BUILT_IN_RULES) {
    if (rules.some((r) => r.event === event) || rules.length >= CONFIG_LIMITS.rules) continue;
    rules = [...rules, make(config.zones)];
  }
  return rules.length === config.rules.length && rules.every((r, i) => r === config.rules[i]) ? config : { ...config, rules };
}

export const DEFAULT_LOOK: ZoneLook = { on: true, color: WHITE, brightness: 128, effect: 0, transitionMs: 300 };

const zone = (id: string, name: string, segmentId: number, extra: Partial<Zone> = {}): Zone => ({
  id,
  name,
  controllerId: 'main',
  segmentId,
  enabled: false,
  maxBrightness: 200,
  automatic: true,
  protected: false,
  ...extra,
});

export function defaultConfig(): LightingConfig {
  return withBuiltInRules({
    // 0: not from the site; the site's saves count from 1
    version: 0,
    controllers: [{ id: 'main', name: 'Dig-Quad', host: '', port: 80 }],
    zones: [
      zone('cockpit', 'Cockpit underglow', 0, { enabled: true }),
      zone('monitor', 'Monitor backlighting', 1),
      zone('perimeter', 'Room perimeter', 2),
      zone('engineer', 'Race engineer station', 3, { protected: true, automatic: false }),
      zone('pedals', 'Pedal illumination', 4, { protected: true, automatic: false, maxBrightness: 120 }),
      zone('wall', 'Display wall', 5),
    ],
    scenes: [
      { id: 'race', name: 'Race Mode', zones: {}, all: { on: true, color: WHITE, brightness: 90, effect: 0 } },
      { id: 'garage', name: 'F1 Garage Mode', zones: {}, all: { on: true, color: WHITE, brightness: 220, effect: 0 } },
      { id: 'broadcast', name: 'Broadcast Mode', zones: {}, all: { on: true, color: [0, 40, 255, 60], brightness: 140, effect: 0 } },
      { id: 'night', name: 'Night Mode', zones: {}, all: { on: true, color: [255, 60, 0, 0], brightness: 25, effect: 0 } },
      { id: 'white', name: 'All White', zones: {}, all: { on: true, color: WHITE, brightness: 160, effect: 0 } },
      { id: 'blue', name: 'All Blue', zones: {}, all: { on: true, color: BLUE, brightness: 160, effect: 0 } },
      { id: 'red', name: 'All Red', zones: {}, all: { on: true, color: RED, brightness: 160, effect: 0 } },
      { id: 'off', name: 'All Off', zones: {}, all: { on: false } },
    ],
    rules: [
      {
        id: 'pit-limiter',
        name: 'Pit limiter',
        event: 'pitLimiter',
        enabled: true,
        priority: 10,
        zones: 'automatic',
        look: { on: true, color: BLUE, brightness: 128, effect: 0, transitionMs: 150 },
        durationSeconds: 0,
      },
      // Ready for when the collector sends the red flag; its source isn't verified yet, so it's off
      { id: 'red-flag', name: 'Red flag', event: 'redFlag', enabled: false, priority: 30, zones: 'automatic', look: { on: true, color: RED, brightness: 160, effect: 0 }, durationSeconds: 0 },
    ],
    settings: { staleTelemetryMs: 5000, testEventMaxMs: 5 * 60_000, masterBrightness: 1, minChangeIntervalMs: 250, defaultTransitionMs: 300 },
    startScene: 'race',
  });
}

// ---- Validation: a config from a file or the website is checked before it's used; a bad one is refused whole ----

const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const byte = (v: unknown) => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 255;
export const isRgbw = (v: unknown): v is Rgbw => Array.isArray(v) && v.length === 4 && v.every(byte);

// A private (home network) IPv4 address or a .local name: never a public address, so a config can't make the agent
// send requests to the internet
export function isLocalHost(host: string): boolean {
  if (/^[a-z0-9-]{1,63}\.local$/i.test(host)) return true;
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const [a, b, c, d] = m.slice(1).map(Number);
  if ([a, b, c, d].some((n) => n > 255)) return false;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
}

function lookProblems(look: unknown, where: string): string[] {
  if (!look || typeof look !== 'object') return [`${where}: not an object`];
  const l = look as Record<string, unknown>;
  const problems: string[] = [];
  if ('on' in l && typeof l.on !== 'boolean') problems.push(`${where}.on`);
  if ('color' in l && !isRgbw(l.color)) problems.push(`${where}.color must be [r,g,b,w] 0-255`);
  if ('brightness' in l && !byte(l.brightness)) problems.push(`${where}.brightness must be 0-255`);
  if ('effect' in l && !(typeof l.effect === 'number' && Number.isInteger(l.effect) && l.effect >= 0 && l.effect <= 255)) problems.push(`${where}.effect`);
  if ('transitionMs' in l && !(typeof l.transitionMs === 'number' && l.transitionMs >= 0 && l.transitionMs <= 60_000)) problems.push(`${where}.transitionMs`);
  return problems;
}

export function configProblems(config: LightingConfig): string[] {
  const problems: string[] = [];
  const ids = (list: { id: string }[], kind: string) => {
    const seen = new Set<string>();
    for (const item of list) {
      if (!ID.test(item.id)) problems.push(`${kind} id "${item.id}"`);
      if (seen.has(item.id)) problems.push(`${kind} "${item.id}" twice`);
      seen.add(item.id);
    }
    return seen;
  };
  const controllers = ids(config.controllers, 'controller');
  const zones = ids(config.zones, 'zone');
  const scenes = ids(config.scenes, 'scene');
  ids(config.rules, 'rule');
  for (const c of config.controllers) {
    if (c.host && !isLocalHost(c.host)) problems.push(`controller ${c.id}: host must be a home network address or .local name`);
    if (!Number.isInteger(c.port) || c.port < 1 || c.port > 65535) problems.push(`controller ${c.id}: port`);
  }
  const segments = new Set<string>();
  for (const z of config.zones) {
    if (!controllers.has(z.controllerId)) problems.push(`zone ${z.id}: unknown controller ${z.controllerId}`);
    if (!Number.isInteger(z.segmentId) || z.segmentId < 0 || z.segmentId > 31) problems.push(`zone ${z.id}: segment 0-31`);
    if (!byte(z.maxBrightness)) problems.push(`zone ${z.id}: maxBrightness 0-255`);
    const key = `${z.controllerId}/${z.segmentId}`;
    if (z.enabled && segments.has(key)) problems.push(`zone ${z.id}: segment ${key} used by another enabled zone`);
    if (z.enabled) segments.add(key);
  }
  for (const s of config.scenes) {
    for (const [zoneId, look] of Object.entries(s.zones)) {
      if (!zones.has(zoneId)) problems.push(`scene ${s.id}: unknown zone ${zoneId}`);
      problems.push(...lookProblems(look, `scene ${s.id}.${zoneId}`));
    }
    if (s.all) problems.push(...lookProblems(s.all, `scene ${s.id}.all`));
  }
  for (const r of config.rules) {
    if (!(RULE_EVENTS as readonly string[]).includes(r.event)) problems.push(`rule ${r.id}: unknown event ${r.event}`);
    if (r.zones !== 'automatic') for (const z of r.zones) if (!zones.has(z)) problems.push(`rule ${r.id}: unknown zone ${z}`);
    if (!Number.isInteger(r.priority) || r.priority < 1 || r.priority > 1000) problems.push(`rule ${r.id}: priority 1-1000`);
    problems.push(...lookProblems(r.look, `rule ${r.id}.look`));
    if (r.scenes) for (const sc of r.scenes) if (!scenes.has(sc)) problems.push(`rule ${r.id}: unknown scene ${sc}`);
    if (r.alternate) {
      const colors = r.alternate.colors;
      if (!Array.isArray(colors) || colors.length < 2 || colors.length > MAX_ALTERNATE_COLORS || !colors.every(isRgbw)) {
        problems.push(`rule ${r.id}.alternate.colors must be 2-${MAX_ALTERNATE_COLORS} [r,g,b,w] 0-255`);
      }
      if (r.alternate.still !== undefined && typeof r.alternate.still !== 'boolean') problems.push(`rule ${r.id}.alternate.still is true or false`);
      if (!(Number.isInteger(r.alternate.everyMs) && r.alternate.everyMs >= 250 && r.alternate.everyMs <= 60_000)) problems.push(`rule ${r.id}.alternate.everyMs 250-60000`);
      if (r.alternate.parts !== undefined && !(Number.isInteger(r.alternate.parts) && r.alternate.parts >= 2 && r.alternate.parts <= MAX_PATTERN_PARTS)) {
        problems.push(`rule ${r.id}.alternate.parts 2-${MAX_PATTERN_PARTS}`);
      }
      if (r.alternate.everyLed !== undefined && typeof r.alternate.everyLed !== 'boolean') problems.push(`rule ${r.id}.alternate.everyLed is true or false`);
      if (r.alternate.everyLed && r.alternate.parts !== undefined) problems.push(`rule ${r.id}.alternate: parts or everyLed, not both`);
    }
    if (r.testEvent !== undefined && !(RULE_EVENTS as readonly string[]).includes(r.testEvent)) problems.push(`rule ${r.id}: unknown test event ${r.testEvent}`);
  }
  if (!scenes.has(config.startScene)) problems.push(`startScene ${config.startScene} isn't a scene`);
  const s = config.settings;
  if (!(s.staleTelemetryMs >= 1000 && s.staleTelemetryMs <= 60_000)) problems.push('settings.staleTelemetryMs 1000-60000');
  if (!(s.masterBrightness >= 0 && s.masterBrightness <= 1)) problems.push('settings.masterBrightness 0-1');
  if (!(s.minChangeIntervalMs >= 0 && s.minChangeIntervalMs <= 5000)) problems.push('settings.minChangeIntervalMs 0-5000');
  return problems;
}

// ---- Parsing: a config from JSON (the Admin page, the agent's first upload, a cached file) rebuilt from known fields
// only, with sizes capped, then checked by configProblems ----

export const CONFIG_LIMITS = { controllers: 16, zones: 64, scenes: 64, rules: 64, name: 80 } as const;

type Parsed = { ok: true; config: LightingConfig } | { ok: false; problems: string[] };

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const int = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isInteger(v) ? v : fallback);
const num = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const bool = (v: unknown) => v === true;

// A rule's optional scenes, alternate and testEvent (also stored together as LightingEventRules.options)
export function parseRuleOptions(x: Record<string, unknown>): Pick<Rule, 'scenes' | 'alternate' | 'testEvent'> {
  const options: Pick<Rule, 'scenes' | 'alternate' | 'testEvent'> = {};
  if (Array.isArray(x.scenes)) options.scenes = x.scenes.slice(0, CONFIG_LIMITS.scenes).map((sc) => str(sc, 40));
  const alt = obj(x.alternate);
  if (alt && Array.isArray(alt.colors) && alt.colors.length >= 2) {
    options.alternate = { colors: alt.colors.slice(0, MAX_ALTERNATE_COLORS + 1) as Rgbw[], everyMs: int(alt.everyMs, 1000) };
    if (alt.parts !== undefined) options.alternate.parts = int(alt.parts, 0);
    if (alt.everyLed !== undefined) options.alternate.everyLed = alt.everyLed === true;
    if (alt.still !== undefined) options.alternate.still = alt.still === true;
  }
  if (typeof x.testEvent === 'string') options.testEvent = str(x.testEvent, 40) as RuleEvent;
  return options;
}

function parseLook(v: unknown): Partial<ZoneLook> {
  const l = obj(v);
  if (!l) return {};
  const look: Partial<ZoneLook> = {};
  if (typeof l.on === 'boolean') look.on = l.on;
  if (l.color !== undefined) look.color = l.color as Rgbw;
  if (l.brightness !== undefined) look.brightness = l.brightness as number;
  if (l.effect !== undefined) look.effect = l.effect as number;
  if (l.transitionMs !== undefined) look.transitionMs = l.transitionMs as number;
  return look;
}

export function parseLightingConfig(value: unknown): Parsed {
  const c = obj(value);
  if (!c) return { ok: false, problems: ['not a configuration'] };
  const list = (v: unknown, max: number, kind: string, problems: string[]) => {
    if (!Array.isArray(v)) {
      problems.push(`${kind} must be a list`);
      return [];
    }
    if (v.length > max) problems.push(`at most ${max} ${kind}`);
    return v.slice(0, max).map(obj).filter((x): x is Record<string, unknown> => !!x);
  };
  const problems: string[] = [];
  const s = obj(c.settings) ?? {};
  const defaults = defaultConfig().settings;
  const config: LightingConfig = withBuiltInRules({
    version: Math.max(0, int(c.version, 0)),
    controllers: list(c.controllers, CONFIG_LIMITS.controllers, 'controllers', problems).map((x) => ({
      id: str(x.id, 40),
      name: str(x.name, CONFIG_LIMITS.name) || str(x.id, 40),
      host: str(x.host, 253),
      port: int(x.port, 80),
    })),
    zones: list(c.zones, CONFIG_LIMITS.zones, 'zones', problems).map((x) => ({
      id: str(x.id, 40),
      name: str(x.name, CONFIG_LIMITS.name) || str(x.id, 40),
      controllerId: str(x.controllerId, 40),
      segmentId: int(x.segmentId, -1),
      enabled: bool(x.enabled),
      maxBrightness: int(x.maxBrightness, -1),
      automatic: bool(x.automatic),
      protected: bool(x.protected),
    })),
    scenes: list(c.scenes, CONFIG_LIMITS.scenes, 'scenes', problems).map((x) => {
      const zones = obj(x.zones) ?? {};
      const all = obj(x.all);
      return {
        id: str(x.id, 40),
        name: str(x.name, CONFIG_LIMITS.name) || str(x.id, 40),
        zones: Object.fromEntries(Object.entries(zones).slice(0, CONFIG_LIMITS.zones).map(([k, v]) => [k, parseLook(v)])),
        ...(all ? { all: parseLook(all) } : {}),
      };
    }),
    rules: list(c.rules, CONFIG_LIMITS.rules, 'rules', problems).map((x) => ({
      id: str(x.id, 40),
      name: str(x.name, CONFIG_LIMITS.name) || str(x.id, 40),
      event: str(x.event, 40) as RuleEvent,
      enabled: bool(x.enabled),
      priority: int(x.priority, 0),
      zones: x.zones === 'automatic' ? 'automatic' : Array.isArray(x.zones) ? x.zones.slice(0, CONFIG_LIMITS.zones).map((z) => str(z, 40)) : 'automatic',
      look: parseLook(x.look),
      durationSeconds: Math.max(0, Math.min(3600, int(x.durationSeconds, 0))),
      ...parseRuleOptions(x),
    })),
    settings: {
      staleTelemetryMs: num(s.staleTelemetryMs, defaults.staleTelemetryMs),
      testEventMaxMs: Math.max(10_000, Math.min(3_600_000, num(s.testEventMaxMs, defaults.testEventMaxMs))),
      masterBrightness: num(s.masterBrightness, defaults.masterBrightness),
      minChangeIntervalMs: num(s.minChangeIntervalMs, defaults.minChangeIntervalMs),
      defaultTransitionMs: Math.max(0, Math.min(60_000, num(s.defaultTransitionMs, defaults.defaultTransitionMs))),
    },
    startScene: str(c.startScene, 40),
  });
  problems.push(...configProblems(config));
  return problems.length ? { ok: false, problems } : { ok: true, config };
}
