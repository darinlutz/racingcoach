import { RULE_EVENTS, type Rgbw, type RuleEvent, type Scene } from '../../src/lib/lighting/model.ts';
import type { LightingRuntime } from './runtime.ts';

// What a Stream Deck needs to draw its keys (docs/lighting/STREAM_DECK.md, The plugin), sent by GET /state and, each
// time it changes, by GET /events on the local and home network APIs. Only what the keys show: no controller
// addresses, no rules. Nothing in it changes with the clock alone, so an unchanged state is the same string and the
// event stream sends it once.

export type DeckState = {
  version: string;
  mode: string;
  scene: string;
  allOff: boolean;
  masterBrightness: number;
  site: string;
  telemetryFresh: boolean;
  activeOverride: string | null;
  // The live pit limiter (the collector's), apart from tests
  livePitLimiter: boolean;
  // Each event's test (the CLI's, a Stream Deck's or the Test Lab's) in force
  tests: Record<RuleEvent, boolean>;
  scenes: { id: string; name: string; color: string | null }[];
  zones: { id: string; name: string; enabled: boolean; protected: boolean; on: boolean; color: string | null }[];
  controllers: { online: number; total: number };
};

// RGBW as one RRGGBB for a key: the white channel lifts each of red, green and blue
export function rgbwHex(color: Rgbw | null | undefined): string | null {
  if (!color) return null;
  const [r, g, b, w] = color;
  return [r, g, b].map((c) => Math.min(255, Math.round(c + w)).toString(16).padStart(2, '0')).join('').toUpperCase();
}

// A scene's key color: its look for every zone, when it has one and it's on
export function sceneColor(scene: Pick<Scene, 'all' | 'zones'>): string | null {
  const look = scene.all ?? Object.values(scene.zones)[0];
  if (!look || look.on === false) return null;
  return rgbwHex(look.color);
}

export function deckState(runtime: LightingRuntime, version: string): DeckState {
  const s = runtime.status();
  const tests = Object.fromEntries(RULE_EVENTS.map((e) => [e, s.eventsInForce.some((x) => x.event === e && x.source !== 'live')])) as Record<RuleEvent, boolean>;
  return {
    version,
    mode: s.mode,
    scene: s.scene,
    allOff: s.allOff,
    masterBrightness: s.masterBrightness,
    site: s.site,
    telemetryFresh: s.telemetryFresh,
    activeOverride: s.activeOverride,
    livePitLimiter: s.eventsInForce.some((x) => x.event === 'pitLimiter' && x.source === 'live'),
    tests,
    scenes: runtime.config.scenes.map((scene) => ({ id: scene.id, name: scene.name, color: sceneColor(scene) })),
    zones: s.zones.map((z) => ({
      id: z.id,
      name: z.name,
      enabled: z.enabled,
      protected: z.protected,
      on: z.desired?.on === true,
      color: z.desired?.on ? rgbwHex(z.desired.color) : null,
    })),
    controllers: { online: s.controllers.filter((c) => c.online).length, total: s.controllers.length },
  };
}
