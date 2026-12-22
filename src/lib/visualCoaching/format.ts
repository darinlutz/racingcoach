// How Visual Coaching writes measured values (docs/visual-coaching.md): in the viewer's units and language, rounded the
// way the site's coaches say them (AGENTS.md): brake pressure to the nearest 5 %, brakepoint changes in whole meters
// or to the nearest 5 ft, never hedged. Pure, shared by the lesson templates and the player.

import { distanceFromMeters, DISTANCE_UNIT, SPEED_UNIT, speedFromMetersPerSecond, type Units } from '../units.ts';
import type { Evidence } from './evidence.ts';

export const fill = (template: string, values: Record<string, string | number>) =>
  template.replace(/\{(\w+)\}/g, (all, key: string) => (key in values ? String(values[key]) : all));

export function formatters(units: Units, locale: string) {
  const number = (v: number, digits: number) => v.toLocaleString(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits });
  const feet = units === 'standard';
  return {
    deg: (v: number) => `${number(v, 0)}°`,
    degPerS: (v: number) => `${number(v, 0)}°/s`,
    seconds: (v: number) => `${number(v, 2)} s`,
    speed: (ms: number) => `${number(speedFromMetersPerSecond(ms, units), 0)} ${SPEED_UNIT[units]}`,
    distance: (m: number) => `${number(distanceFromMeters(m, units), 0)} ${DISTANCE_UNIT[units]}`,
    // A brakepoint or other place moved: whole meters, or the nearest 5 ft
    placeChange: (m: number) => {
      const v = Math.abs(distanceFromMeters(m, units));
      return `${number(feet ? Math.round(v / 5) * 5 : Math.round(v), 0)} ${DISTANCE_UNIT[units]}`;
    },
    // Across the track: tenths of a meter, or whole feet
    lateral: (m: number) => `${number(Math.abs(distanceFromMeters(m, units)), feet ? 0 : 1)} ${DISTANCE_UNIT[units]}`,
    // Brake pressure to the nearest 5 %
    brake: (share: number) => `${number(Math.round((share * 100) / 5) * 5, 0)} %`,
    count: (v: number) => number(v, 0),
    plain: (v: number, digits: number) => number(v, digits),
  };
}
export type Formatters = ReturnType<typeof formatters>;

// One lap's value of a piece of evidence, as shown. A place ('position') is only ever shown against the other lap's
// (placeDifference), never on its own, so it has no text here
export function formatEvidence(e: Evidence, value: number, f: Formatters): string {
  switch (e.unit) {
    case 's': return f.seconds(value);
    case 'm/s': return f.speed(value);
    case 'deg': return f.deg(value);
    case 'deg/s': return f.degPerS(value);
    case 'm': return f.distance(value);
    case 'count': return f.count(value);
    case 'pct': return f.brake(value);
    case 'offset': return f.lateral(value);
    case 'position': return '';
  }
}

// How far before (-) or after (+) the reference's the driver's place was (m), or null
export const placeDifference = (e: Evidence): number | null =>
  e.driverValue !== null && e.referenceValue !== null ? e.driverValue - e.referenceValue : null;

// A practice's gap to the reference (progressRules.ts' gapOf), as shown: always a size, the sign said in words
export function formatGap(unit: Evidence['unit'], gap: number, f: Formatters): string {
  const v = Math.abs(gap);
  switch (unit) {
    case 's': return f.seconds(v);
    case 'm/s': return f.speed(v);
    case 'deg': return f.deg(v);
    case 'deg/s': return f.degPerS(v);
    case 'm': return f.distance(v);
    case 'count': return f.plain(v, 1);
    case 'pct': return f.brake(v);
    case 'offset': return f.lateral(v);
    case 'position': return f.placeChange(v);
  }
}
