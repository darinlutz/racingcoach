import { VIRTUAL_CIRCUITS } from './registry.ts';
import { landscapes } from './landscape.ts';

// Venue photographs can be shared across layouts. Never use this lookup for a racing
// line, pit road, publication or live telemetry, which all require an exact key.
const references = new Map<string, string>([
  ['california', 'auto-club'], ['barkriver', 'bark-river'], ['wildhorse', 'firebird'],
  ['vegas', 'las-vegas'], ['mtwashington', 'mount-washington'], ['newjersey', 'new-jersey'],
  ['willow', 'willow-springs'], ['nurburgring', 'nurburgring-nordschleife'],
]);
for (const circuit of VIRTUAL_CIRCUITS) {
  const venue = circuit.trackKeys[0].split(' ')[0];
  if (!references.has(venue)) references.set(venue, circuit.id);
}

export function roadVenueId(key: string) {
  const venue = key.split(' ')[0];
  const id = references.get(venue) ?? venue;
  return landscapes.has(id) ? id : null;
}
