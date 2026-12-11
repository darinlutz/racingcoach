// Track suggestions for an imported lap (docs/expert-references.md). Suggestions only: VRS's telemetry names no track,
// and a length or a place alone can't tell layouts of one circuit apart, so the user always picks the track, and the
// import refuses a lap without one. Pure.

export type CatalogTrack = {
  id: number;
  name: string;
  lengthM: number | null;
  latitude: number | null;
  longitude: number | null;
};

export type TrackSuggestion = { trackId: number; lengthDifferencePct: number | null; distanceKm: number | null; reasons: ('length' | 'location')[] };

const EARTH_RADIUS_KM = 6371.0088;

function distanceKm(a: [number, number], b: [number, number]): number {
  const rad = Math.PI / 180;
  const dLat = (b[0] - a[0]) * rad;
  const dLon = (b[1] - a[1]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(h));
}

// Layouts within 1.5% of a full lap's distance, and tracks within 5 km of the lap's geographic reference, closest
// first; at most `limit`
export function suggestTracks(
  tracks: CatalogTrack[],
  lap: { lapDistanceM: number | null; startsAtLine: boolean; geoReference: { lat: number; lon: number } | null },
  limit = 6
): TrackSuggestion[] {
  const out: TrackSuggestion[] = [];
  for (const track of tracks) {
    const reasons: TrackSuggestion['reasons'] = [];
    let lengthDifferencePct: number | null = null;
    let km: number | null = null;
    if (lap.startsAtLine && lap.lapDistanceM && track.lengthM) {
      lengthDifferencePct = (Math.abs(lap.lapDistanceM - track.lengthM) / track.lengthM) * 100;
      if (lengthDifferencePct <= 1.5) reasons.push('length');
    }
    if (lap.geoReference && track.latitude !== null && track.longitude !== null) {
      km = distanceKm([lap.geoReference.lat, lap.geoReference.lon], [track.latitude, track.longitude]);
      if (km <= 5) reasons.push('location');
    }
    if (reasons.length) out.push({ trackId: track.id, lengthDifferencePct: lengthDifferencePct === null ? null : Math.round(lengthDifferencePct * 100) / 100, distanceKm: km === null ? null : Math.round(km * 100) / 100, reasons });
  }
  return out
    .sort((a, b) => b.reasons.length - a.reasons.length || (a.lengthDifferencePct ?? 99) - (b.lengthDifferencePct ?? 99) || (a.distanceKm ?? 99) - (b.distanceKm ?? 99))
    .slice(0, limit);
}
