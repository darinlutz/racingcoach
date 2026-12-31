// The race timeline file format "RDT1", as the collector writes it (RaceTimelineFormat.cs in RacingCoach.Collector.Core,
// where it's described): change both together, with scripts/fixtures/race-timeline-v1.json. Pure. The encoder here is for
// the tests and the diagnostics; races are only ever recorded by the collector.

export type PlayerSample = {
  t: number;
  speed: number | null; // m/s
  incidents: number | null;
  teamIncidents: number | null;
  yawRate: number | null; // rad/s
  lat: number | null; // m/s²
  long: number | null;
  inCar: boolean;
  inStall: boolean;
};
export type SessionSample = { t: number; flags: number | null; state: number | null; timeRemain: number | null; lapsRemain: number | null };
export type Marker = { t: number; kind: string } & Record<string, unknown>;

// One car's samples in columns, as a long race has millions of them. Samples no later than the last are left out, so
// the overlap a restarted collector can leave is harmless
export class CarTrack {
  n = 0;
  t = new Uint32Array(1024);
  pct = new Int32Array(1024); // millionths of a lap, -1 unknown
  lap = new Int16Array(1024); // -1 unknown, as are the next
  done = new Int16Array(1024);
  pos = new Uint8Array(1024); // 0 unknown
  classPos = new Uint8Array(1024);
  status = new Uint8Array(1024); // surface + 1, and 8 on pit road
  gaps = 0; // samples with a gap to the leader
  lastLaps: { t: number; ms: number }[] = []; // each time the last lap changed
  private lastMs = 0;

  push(t: number, v: number[]) {
    if (this.n > 0 && t <= this.t[this.n - 1]) return;
    if (this.n === this.t.length) this.grow();
    const i = this.n++;
    this.t[i] = t;
    this.pct[i] = v[0];
    this.lap[i] = v[1];
    this.done[i] = v[2];
    this.pos[i] = v[3] > 0 && v[3] < 256 ? v[3] : 0;
    this.classPos[i] = v[4] > 0 && v[4] < 256 ? v[4] : 0;
    this.status[i] = v[5] + 1;
    if (v[6] > 0) this.gaps++;
    if (v[7] !== this.lastMs) {
      this.lastMs = v[7];
      if (v[7] > 0) this.lastLaps.push({ t, ms: v[7] });
    }
  }
  surface(i: number) {
    return (this.status[i] & 7) - 1;
  }
  pit(i: number) {
    return (this.status[i] & 8) !== 0;
  }
  present(i: number) {
    return this.pct[i] >= 0 && (this.status[i] & 7) !== 0;
  }
  private grow() {
    for (const key of ['t', 'pct', 'lap', 'done', 'pos', 'classPos', 'status'] as const) {
      const old = this[key];
      const bigger = new (old.constructor as new (n: number) => typeof old)(old.length * 2);
      bigger.set(old as never);
      (this as Record<typeof key, unknown>)[key] = bigger;
    }
  }
}

export type Timeline = {
  cars: Map<number, CarTrack>;
  player: PlayerSample[];
  session: SessionSample[];
  markers: Marker[];
  samples: number; // cars' samples read
};

export const MAX_CARS = 128;
const MAGIC = [0x52, 0x44, 0x54, 0x31];
const FIELD = 1;
const PLAYER = 2;
const SESSION = 3;
const MARKER = 4;

export class TimelineFormatError extends Error {}

export const emptyTimeline = (): Timeline => ({ cars: new Map(), player: [], session: [], markers: [], samples: 0 });

// Adds a chunk (uncompressed) to the timeline. Answers its first and last times and how many records it has. A chunk
// that isn't one, or has a record that can't be right, throws; one cut off mid-record is read up to there
export function readChunk(bytes: Uint8Array, into: Timeline): { fromMs: number; toMs: number; records: number } {
  if (MAGIC.some((b, i) => bytes[i] !== b)) throw new TimelineFormatError('Not a race timeline');
  let at = 4;
  let time = 0;
  let from = 0;
  let records = 0;
  const last = new Map<number, number[]>();
  let cut = false;

  // Up to 2^53, by arithmetic rather than shifts: flags and times go past 32 bits
  const unsigned = (): number => {
    let value = 0;
    let scale = 1;
    for (let i = 0; i < 8; i++) {
      if (at >= bytes.length) {
        cut = true;
        return 0;
      }
      const b = bytes[at++];
      value += (b & 0x7f) * scale;
      if (b < 0x80) return value;
      scale *= 128;
    }
    throw new TimelineFormatError('Number too long');
  };
  const unzig = (v: number) => (v % 2 ? -(v + 1) / 2 : v / 2);
  const optional = (): number | null => {
    const v = unsigned();
    return v === 0 ? null : unzig(v - 1);
  };
  const plain = (): number | null => {
    const v = unsigned();
    return v === 0 ? null : v - 1;
  };

  while (at < bytes.length) {
    const kind = bytes[at++];
    const t = time + unsigned();
    if (cut) break;
    if (t > 14 * 24 * 3600_000) throw new TimelineFormatError('Time out of range');
    if (kind === FIELD) {
      const count = unsigned();
      if (count > MAX_CARS) throw new TimelineFormatError('Too many cars');
      const read: [number, number[]][] = [];
      for (let c = 0; c < count && !cut; c++) {
        const idx = unsigned();
        const mask = unsigned();
        if (cut) break;
        if (idx >= MAX_CARS || mask > 511) throw new TimelineFormatError('Not a car');
        // In the encoder's order: pct, lap, laps completed, position, class position, surface with the pit road bit, gap
        // to the leader, last lap, best lap; what a chunk hasn't said yet counts from 0
        const values = (last.get(idx) ?? [0, 0, 0, 0, 0, 0, 0, 0, 0]).slice();
        for (let i = 0; i < 9; i++) if (mask & (1 << i)) values[i] += unzig(unsigned());
        if (cut) break;
        last.set(idx, values);
        read.push([idx, values]);
      }
      if (cut) break;
      for (const [idx, values] of read) {
        let track = into.cars.get(idx);
        if (!track) into.cars.set(idx, (track = new CarTrack()));
        track.push(t, values);
        into.samples++;
      }
    } else if (kind === PLAYER) {
      const [speed, incidents, teamIncidents, yaw, lat, long] = [optional(), optional(), optional(), optional(), optional(), optional()];
      const bits = unsigned();
      if (cut) break;
      const over = (v: number | null, by: number) => (v == null ? null : v / by);
      into.player.push({
        t, speed: over(speed, 100), incidents, teamIncidents, yawRate: over(yaw, 1000), lat: over(lat, 100), long: over(long, 100),
        inCar: (bits & 1) !== 0, inStall: (bits & 2) !== 0,
      });
    } else if (kind === SESSION) {
      const [flags, state, timeRemain, lapsRemain] = [plain(), plain(), plain(), plain()];
      if (cut) break;
      into.session.push({ t, flags, state, timeRemain: timeRemain == null ? null : timeRemain / 1000, lapsRemain });
    } else if (kind === MARKER) {
      const length = unsigned();
      if (cut || at + length > bytes.length) break;
      if (length > 8192) throw new TimelineFormatError('Marker too long');
      let detail: unknown;
      try {
        detail = JSON.parse(new TextDecoder().decode(bytes.subarray(at, at + length)));
      } catch {
        throw new TimelineFormatError('Marker is not JSON');
      }
      at += length;
      if (!detail || typeof detail !== 'object' || typeof (detail as Marker).kind !== 'string') throw new TimelineFormatError('Marker without a kind');
      const own = (detail as { atMs?: unknown }).atMs;
      into.markers.push({ ...(detail as Marker), t: typeof own === 'number' && Number.isFinite(own) ? own : t });
    } else {
      throw new TimelineFormatError(`Unknown record ${kind}`);
    }
    time = t;
    if (records++ === 0) from = t;
  }
  return { fromMs: from, toMs: time, records };
}
