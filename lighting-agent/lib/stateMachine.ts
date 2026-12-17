import { DEFAULT_LOOK, type LightingConfig, type Rule, type RuleEvent, type Zone, type ZoneLook } from '../../src/lib/lighting/model.ts';

// The lighting state machine (docs/lighting/README.md, State machine): from the mode, the baseline scene, the manual
// changes made on top of it and the racing events in force, what each zone should show. Pure: the agent's runtime
// (runtime.ts) owns the inputs, the controllers' acknowledged state and the timers, and sends only differences.
//
// Precedence, highest first (rules' order among themselves is their configurable priority):
//   1. DISABLED mode: the agent leaves every zone as it is; All Off: unprotected zones off
//   2. MANUAL mode: the baseline only, events ignored
//   3. event rules in force (fastest lap 40, checkered flag 35, red flag 30, black flag 28, meatball 25, white flag 24,
//      blue flag 22, yellow flag 20, debris flag 18, green flag 15, pit limiter 10 by default): AUTOMATIC mode
//      follows live events while the telemetry is fresh, and test events; TEST mode follows test events only. A rule
//      can apply in some scenes only (the meatball in Race Mode) and cycle two to four colors by segment, by equal
//      parts of each segment (the meatball's white and orange quarters) or LED by LED (the checkered flag's white and
//      off, the black flag's red, off and white), moving every second or never (the white flag); a rule with a
//      duration (the fastest lap's 4 s) ends that long after its event; nextChangeAt says when
//   4. the baseline: the scene, with the manual changes made since it was picked
// Protected zones (pedals, the engineer's light) are changed only by what names them: a scene or rule listing them,
// or a command to that zone. A disabled zone is never sent anything. Every look is capped by the zone's
// maxBrightness and scaled by the master brightness.

export type Mode = 'AUTOMATIC' | 'MANUAL' | 'DISABLED' | 'TEST';
export const MODES: readonly Mode[] = ['AUTOMATIC', 'MANUAL', 'DISABLED', 'TEST'];

// live: the website's event stream; test: the Admin page's Test Lab; local: the agent's own test command
export type EventSource = 'live' | 'test' | 'local';

export type ActiveEvent = { event: RuleEvent; source: EventSource; since: number };

export type Inputs = {
  mode: Mode;
  allOff: boolean;
  sceneId: string;
  // Manual changes on top of the scene, by zone: they stay when an event's look ends
  manual: Record<string, Partial<ZoneLook>>;
  events: ActiveEvent[];
  // The live telemetry is fresh (runtime.ts: the stream is up and the collector's last update is recent)
  liveFresh: boolean;
  now: number;
};

export type Decision = {
  zoneId: string;
  // null: leave the zone as it is
  look: ZoneLook | null;
  reason: 'zoneDisabled' | 'modeDisabled' | 'allOff' | 'protected' | 'baseline' | `rule:${string}`;
};

// A look's pattern belongs to the look that set it: a later look giving a color without one shows that color whole
const merge = (...looks: (Partial<ZoneLook> | undefined)[]): ZoneLook =>
  looks.reduce<ZoneLook>((acc, l) => {
    if (!l) return acc;
    const next: ZoneLook = { ...acc, ...l };
    if (l.color && !l.pattern) {
      delete next.pattern;
      delete next.repeat;
    }
    return next;
  }, { ...DEFAULT_LOOK });

function finish(look: ZoneLook, zone: Zone, config: LightingConfig): ZoneLook {
  const brightness = Math.round(Math.min(look.brightness, zone.maxBrightness) * config.settings.masterBrightness);
  return { ...look, brightness: Math.max(0, Math.min(255, brightness)) };
}

// The baseline look of a zone, or null for a protected zone nothing has named
export function baselineLook(zone: Zone, config: LightingConfig, inputs: Pick<Inputs, 'sceneId' | 'manual'>): ZoneLook | null {
  const scene = config.scenes.find((s) => s.id === inputs.sceneId);
  const own = scene?.zones[zone.id];
  const manual = inputs.manual[zone.id];
  if (zone.protected) return own || manual ? merge(own, manual) : null;
  return merge(scene?.all, own, manual);
}

function ruleTargets(rule: Rule, zone: Zone): boolean {
  return rule.zones === 'automatic' ? zone.automatic && !zone.protected : rule.zones.includes(zone.id);
}

// The events the mode lets in: live ones only while fresh
export function eventsInForce(inputs: Inputs): ActiveEvent[] {
  if (inputs.mode === 'AUTOMATIC') return inputs.events.filter((e) => e.source !== 'live' || inputs.liveFresh);
  if (inputs.mode === 'TEST') return inputs.events.filter((e) => e.source !== 'live');
  return [];
}

// The event that sets a rule off: its own, or a test of its testEvent (the Yellow Flag Test button tries the meatball)
export function ruleEvent(rule: Rule, events: ActiveEvent[]): ActiveEvent | undefined {
  return events.find((e) => e.event === rule.event) ?? (rule.testEvent ? events.find((e) => e.event === rule.testEvent && e.source !== 'live') : undefined);
}

// The rule in force for a zone, the highest priority one (the earlier in the list on a tie), with the event behind it.
// A rule with scenes applies only while the baseline scene is one of them
export function winningRule(zone: Zone, config: LightingConfig, events: ActiveEvent[], now: number, sceneId?: string): { rule: Rule; event: ActiveEvent } | null {
  let best: { rule: Rule; event: ActiveEvent } | null = null;
  for (const rule of config.rules) {
    if (!rule.enabled || !ruleTargets(rule, zone)) continue;
    if (rule.scenes && rule.scenes.length && (sceneId === undefined || !rule.scenes.includes(sceneId))) continue;
    const event = ruleEvent(rule, events);
    if (!event) continue;
    if (rule.durationSeconds > 0 && now - event.since > rule.durationSeconds * 1000) continue;
    if (!best || rule.priority > best.rule.priority) best = { rule, event };
  }
  return best;
}

// How many swaps an alternating rule has made since its event began
const phaseOf = (rule: Rule, event: ActiveEvent, now: number) =>
  rule.alternate && !rule.alternate.still ? Math.max(0, Math.floor((now - event.since) / rule.alternate.everyMs)) : 0;

// A rule's look for one zone: an alternating rule's colors, each place a step along them from the one before, moved
// a step for every swap so far (place i shows colors[(i + phase) % n])
function ruleLook(rule: Rule, event: ActiveEvent, zone: Zone, now: number): Partial<ZoneLook> {
  if (!rule.alternate) return rule.look;
  const { colors, parts, everyLed } = rule.alternate;
  const phase = phaseOf(rule, event, now);
  const at = (i: number) => colors[(i + phase) % colors.length];
  if (everyLed) {
    const pattern = colors.map((_, i) => at(i));
    return { ...rule.look, color: pattern[0], pattern, repeat: true };
  }
  if (!parts) return { ...rule.look, color: at(zone.segmentId) };
  const pattern = Array.from({ length: parts }, (_, i) => at(i));
  return { ...rule.look, color: pattern[0], pattern };
}

// When an alternating rule in force next swaps its colors (the runtime sets a timer for it), or null
export function nextChangeAt(config: LightingConfig, inputs: Inputs): number | null {
  if (inputs.mode === 'DISABLED' || inputs.mode === 'MANUAL' || inputs.allOff) return null;
  const events = eventsInForce(inputs);
  let next: number | null = null;
  for (const zone of config.zones) {
    if (!zone.enabled) continue;
    const win = winningRule(zone, config, events, inputs.now, inputs.sceneId);
    if (!win) continue;
    // A rule with a duration ends then (the session's fastest lap), and the zone goes back to what's under it
    const ends = win.rule.durationSeconds > 0 ? win.event.since + win.rule.durationSeconds * 1000 + 1 : null;
    const swaps = win.rule.alternate && !win.rule.alternate.still ? win.event.since + (phaseOf(win.rule, win.event, inputs.now) + 1) * win.rule.alternate.everyMs : null;
    const at = swaps !== null && ends !== null ? Math.min(swaps, ends) : (swaps ?? ends);
    if (at === null) continue;
    if (next === null || at < next) next = at;
  }
  return next;
}

export function decide(config: LightingConfig, inputs: Inputs): Decision[] {
  const events = eventsInForce(inputs);
  return config.zones.map((zone): Decision => {
    if (!zone.enabled) return { zoneId: zone.id, look: null, reason: 'zoneDisabled' };
    if (inputs.mode === 'DISABLED') return { zoneId: zone.id, look: null, reason: 'modeDisabled' };
    const base = baselineLook(zone, config, inputs);
    if (inputs.allOff && !zone.protected) return { zoneId: zone.id, look: finish({ ...(base ?? DEFAULT_LOOK), on: false }, zone, config), reason: 'allOff' };
    const win = inputs.allOff ? null : winningRule(zone, config, events, inputs.now, inputs.sceneId);
    if (win) return { zoneId: zone.id, look: finish(merge(base ?? undefined, ruleLook(win.rule, win.event, zone, inputs.now)), zone, config), reason: `rule:${win.rule.id}` };
    if (!base) return { zoneId: zone.id, look: null, reason: 'protected' };
    return { zoneId: zone.id, look: finish(base, zone, config), reason: 'baseline' };
  });
}

export const sameLook = (a: ZoneLook | null | undefined, b: ZoneLook | null | undefined) =>
  !!a && !!b && a.on === b.on && a.brightness === b.brightness && a.effect === b.effect && a.color.every((c, i) => c === b.color[i]) &&
  !!a.repeat === !!b.repeat && (a.pattern?.length ?? 0) === (b.pattern?.length ?? 0) && (a.pattern ?? []).every((p, i) => p.every((c, j) => c === b.pattern?.[i][j]));
