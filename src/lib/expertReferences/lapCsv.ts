// An Expert Reference as a RacingCoach lap CSV (docs/expert-references.md), so it can be the user's Target Lap and reach
// everything that reads one: Lap Compare's Compare to Target, Debrief Coach's targets, the Target Telemetry and
// Steering overlays, brake beeps and Brake Practice. Pure.
//
// Those read a lap file as iRacing's 60 Hz rows (areaStats counts each row as lapSeconds / rows long), while VRS
// samples are spaced by distance. So the CSV is resampled by RacingCoach to 60 Hz by the reference's own time channel:
// continuous channels linearly between the two samples around each instant, discrete ones (Gear, ABSActive) held from
// the sample at or before it, never interpolated. It's labelled as resampled in its file name's id (VRS60) and the
// reference's provenance; the stored normalized.json keeps the provider's samples. A channel the reference doesn't
// have is an empty column (lapSamplesFromText reads it as NaN), never zeros.

import type { NormalizedReference } from './normalize.ts';

export const LAP_CSV_HZ = 60;

// Garage 61's columns, in its order, so a downloaded reference also reads like an exported lap, then the extras
const COLUMNS = [
  'Speed', 'LapDistPct', 'Lat', 'Lon', 'Brake', 'Throttle', 'RPM', 'SteeringWheelAngle', 'Gear', 'Clutch', 'ABSActive',
  'DRSActive', 'LatAccel', 'LongAccel', 'VertAccel', 'Yaw', 'YawRate', 'PositionType', 'LapDist', 'LapCurrentLapTime',
] as const;

const DISCRETE = new Set(['Gear', 'ABSActive']);

export class LapCsvError extends Error {
  constructor(public code: 'noTime' | 'noLapPositions' | 'partialLap' | 'tooShort') {
    super(code);
  }
}

const finite = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v);

function format(column: string, v: number | null): string {
  if (!finite(v)) return '';
  if (column === 'Lat' || column === 'Lon') return v.toFixed(9);
  if (column === 'Gear' || column === 'ABSActive') return String(Math.round(v));
  if (column === 'LapDistPct') return v.toFixed(7);
  return String(Number(v.toPrecision(7)));
}

// The CSV text; throws LapCsvError when the reference isn't a full lap with time and lap positions
export function referenceLapCsv(ref: NormalizedReference): string {
  const time = ref.channels.LapTime?.values;
  if (!time) throw new LapCsvError('noTime');
  if (ref.lapPctSource === 'none') throw new LapCsvError('noLapPositions');
  if (!ref.coverage.fullLap) throw new LapCsvError('partialLap');

  // The samples with a time, in time order (time is checked to only go forward)
  const idx: number[] = [];
  for (let i = 0; i < time.length; i++) if (finite(time[i]) && (!idx.length || time[i]! > time[idx[idx.length - 1]]!)) idx.push(i);
  if (idx.length < 50) throw new LapCsvError('tooShort');
  const t0 = time[idx[0]]!;
  const tEnd = ref.lapTime.seconds !== null ? t0 + Math.max(ref.lapTime.seconds - t0, 0) : time[idx[idx.length - 1]]!;
  const lastT = time[idx[idx.length - 1]]!;

  const source: Record<string, (number | null)[] | null> = {
    Speed: ref.channels.Speed?.values ?? null,
    LapDistPct: ref.lapPcts,
    Lat: ref.positions.lats,
    Lon: ref.positions.lons,
    Brake: ref.channels.Brake?.values ?? null,
    Throttle: ref.channels.Throttle?.values ?? null,
    SteeringWheelAngle: ref.channels.SteeringWheelAngle?.values ?? null,
    Gear: ref.channels.Gear?.values ?? null,
    Clutch: ref.channels.Clutch?.values ?? null,
    ABSActive: ref.channels.ABSActive?.values ?? null,
    YawRate: ref.channels.YawRate?.values ?? null,
    LapDist: ref.channels.LapDist?.values ?? null,
  };

  const rows: string[] = [COLUMNS.join(',')];
  const count = Math.floor((Math.min(tEnd, lastT) - t0) * LAP_CSV_HZ) + 1;
  let k = 0; // idx position of the sample at or before the current instant
  for (let row = 0; row < count; row++) {
    const t = t0 + row / LAP_CSV_HZ;
    while (k < idx.length - 2 && time[idx[k + 1]]! <= t) k++;
    const [a, b] = [idx[k], idx[Math.min(k + 1, idx.length - 1)]];
    const [ta, tb] = [time[a]!, time[b]!];
    const f = tb > ta ? Math.min(1, Math.max(0, (t - ta) / (tb - ta))) : 0;
    const cells = COLUMNS.map((column) => {
      if (column === 'LapCurrentLapTime') return format(column, t - t0);
      const values = source[column as keyof typeof source];
      if (!values) return '';
      const [va, vb] = [values[a], values[b]];
      if (DISCRETE.has(column)) return format(column, f >= 1 ? vb : va);
      if (!finite(va) || !finite(vb)) return format(column, f < 0.5 ? va : vb);
      return format(column, va + (vb - va) * f);
    });
    rows.push(cells.join(','));
  }
  return rows.join('\n') + '\n';
}

// A Target Lap file name the site recognizes (targetLap.ts' LAP_FILE_NAME): RacingCoach - driver - car - track -
// m.ss.mmm - VRS60<id>.csv, the track Track Data's name, so the collector and the overlays match it. Names lose any
// " - " and characters a file name can't hold.
export function referenceLapFileName(parts: { driver: string; car: string; track: string; lapSeconds: number; id: string }): string {
  const clean = (s: string) => s.replace(/[\\/:*?"<>|\r\n]+/g, ' ').replace(/\s+-\s+/g, ' ').replace(/\s+/g, ' ').trim() || 'Unknown';
  // Rounded to the millisecond first, so 59.9996 s is 1.00.000, never 0.60.000
  const ms = Math.round(Math.max(0, parts.lapSeconds) * 1000);
  const minutes = Math.floor(ms / 60000);
  const rest = ms - minutes * 60000;
  const lapTime = `${minutes}.${String(Math.floor(rest / 1000)).padStart(2, '0')}.${String(rest % 1000).padStart(3, '0')}`;
  const id = `VRS60${parts.id.replace(/[^A-Za-z0-9]/g, '').slice(0, 12)}`;
  return `RacingCoach - ${clean(parts.driver)} - ${clean(parts.car)} - ${clean(parts.track)} - ${lapTime} - ${id}.csv`;
}
