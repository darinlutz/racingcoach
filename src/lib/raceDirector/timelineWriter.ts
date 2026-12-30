// Writes race timelines in the collector's format (timelineFormat.ts), for the tests and simulated races only: the
// races people see are only ever recorded by the collector. Pure.

export type WrittenCar = { idx: number; pct: number | null; lap?: number; done?: number; pos?: number; classPos?: number; surface?: number; pit?: boolean; gapMs?: number; lastMs?: number; bestMs?: number };

export class TimelineWriter {
  private bytes: number[] = [0x52, 0x44, 0x54, 0x31];
  private time = 0;
  private last = new Map<number, number[]>();

  field(t: number, cars: WrittenCar[]) {
    this.start(1, t);
    this.unsigned(cars.length);
    for (const car of cars) {
      const gone = car.pct == null;
      const now = [
        gone ? -1 : Math.min(999_999, Math.round(car.pct! * 1e6)), car.lap ?? -1, car.done ?? -1, car.pos ?? 0, car.classPos ?? 0,
        (gone ? -1 : (car.surface ?? 3)) + (car.pit ? 8 : 0), car.gapMs ?? -1, car.lastMs ?? -1, car.bestMs ?? -1,
      ];
      const was = this.last.get(car.idx) ?? new Array(9).fill(0);
      let mask = 0;
      now.forEach((v, i) => (v !== was[i] ? (mask |= 1 << i) : 0));
      this.unsigned(car.idx);
      this.unsigned(mask);
      now.forEach((v, i) => v !== was[i] && this.unsigned(zig(v - was[i])));
      this.last.set(car.idx, now);
    }
  }
  player(t: number, p: { speed?: number | null; incidents?: number | null; yawRate?: number | null; inCar?: boolean; inStall?: boolean }) {
    this.start(2, t);
    for (const v of [p.speed == null ? null : p.speed * 100, p.incidents ?? null, null, p.yawRate == null ? null : p.yawRate * 1000, null, null])
      this.unsigned(v == null ? 0 : zig(Math.round(v)) + 1);
    this.unsigned((p.inCar === false ? 0 : 1) | (p.inStall ? 2 : 0));
  }
  session(t: number, s: { flags?: number | null; state?: number | null; timeRemain?: number | null; lapsRemain?: number | null }) {
    this.start(3, t);
    for (const v of [s.flags, s.state, s.timeRemain == null ? null : s.timeRemain * 1000, s.lapsRemain]) this.unsigned(v == null ? 0 : Math.round(v) + 1);
  }
  marker(t: number, detail: { kind: string } & Record<string, unknown>) {
    this.start(4, t);
    const text = new TextEncoder().encode(JSON.stringify(detail));
    this.unsigned(text.length);
    this.bytes.push(...text);
  }
  finish(): Uint8Array {
    return Uint8Array.from(this.bytes);
  }
  private start(kind: number, t: number) {
    this.bytes.push(kind);
    this.unsigned(Math.max(0, Math.round(t) - this.time));
    this.time = Math.max(this.time, Math.round(t));
  }
  private unsigned(value: number) {
    while (value >= 0x80) {
      this.bytes.push((value % 128) | 0x80);
      value = Math.floor(value / 128);
    }
    this.bytes.push(value);
  }
}
const zig = (v: number) => (v < 0 ? -2 * v - 1 : 2 * v);
