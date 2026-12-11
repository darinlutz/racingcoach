// iRacing's numeric car and track IDs for an expert lap (docs/expert-references.md, Car and track from VRS). Pure: no
// imports but types, no I/O, so Node's test runner and the import page read it directly.
//
// VRS's lap key (Driver / Platform / CarTrack / Session / Lap) holds the car and track in its CarTrack key's id: a
// GWT long that is iRacing's car ID times 2^32 plus its track ID. Seen 2026-12-11 on a Watkins Glen session whose page
// shows Car ID 156 and Track ID 434: the key JwAAAGy is 670014898610 = 156 · 2^32 + 434.
//
// Those IDs become Car Data and Track Data's own by "IRacingIds" (iracingIds.ts): an Admin's earlier pick for the same
// ID (it wins), else what collectors learned from iRacing's session info (the car's folder, the layout's track key),
// matched exactly, never by a similar name.

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789$_';
const TWO_32 = 2 ** 32;
// iRacing's IDs are small positive numbers; anything else isn't a CarTrack key we understand
const MAX_ID = 1_000_000;

export type IRacingIds = { carId: number; trackId: number };

// VRS's CarTrack key id (a GWT long, base 64) as iRacing's car and track IDs, or null
export function vrsCarTrackIds(keyId: unknown): IRacingIds | null {
  if (typeof keyId !== 'string' || !/^[A-Za-z0-9$_]{1,9}$/.test(keyId)) return null;
  let value = 0;
  for (const c of keyId) value = value * 64 + BASE64.indexOf(c);
  if (!Number.isSafeInteger(value)) return null;
  const carId = Math.floor(value / TWO_32);
  const trackId = value % TWO_32;
  if (carId < 1 || carId > MAX_ID || trackId < 1 || trackId > MAX_ID) return null;
  return { carId, trackId };
}

export type IdMapping = {
  kind: 'car' | 'track';
  iracingId: number;
  // The car's folder (CarPath) or the layout's track key (WeekendInfo.TrackName), from a collector
  nativeKey: string | null;
  // Car Data's or Track Data's id, picked by an Admin
  siteId: number | null;
};

// What the import page needs to match a car path: each Car Data car's id and its car path, when its name has one
export type CatalogCarPath = { id: number; carPath: string | null };
export type CatalogTrackKey = { id: number; key: string | null };

export type ResolvedId = { siteId: number; via: 'admin' | 'collector' } | null;

const norm = (s: string) => s.trim().toLowerCase();

// The Car Data car for an iRacing car ID: the Admin's pick if it's still in Car Data, else the one car whose path is
// the collector's (none when two share it)
export function resolveCar(iracingId: number, mappings: IdMapping[], cars: CatalogCarPath[]): ResolvedId {
  const row = mappings.find((m) => m.kind === 'car' && m.iracingId === iracingId);
  if (!row) return null;
  if (row.siteId && cars.some((c) => c.id === row.siteId)) return { siteId: row.siteId, via: 'admin' };
  if (!row.nativeKey) return null;
  const matches = cars.filter((c) => c.carPath && norm(c.carPath) === norm(row.nativeKey!));
  return matches.length === 1 ? { siteId: matches[0].id, via: 'collector' } : null;
}

// The Track Data track for an iRacing track ID: the Admin's pick, else the track with the collector's track key
export function resolveTrack(iracingId: number, mappings: IdMapping[], tracks: CatalogTrackKey[]): ResolvedId {
  const row = mappings.find((m) => m.kind === 'track' && m.iracingId === iracingId);
  if (!row) return null;
  if (row.siteId && tracks.some((t) => t.id === row.siteId)) return { siteId: row.siteId, via: 'admin' };
  if (!row.nativeKey) return null;
  const matches = tracks.filter((t) => t.key && norm(t.key) === norm(row.nativeKey!));
  return matches.length === 1 ? { siteId: matches[0].id, via: 'collector' } : null;
}

// A valid iRacing ID from a request, or null
export function iracingId(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MAX_ID ? value : null;
}
