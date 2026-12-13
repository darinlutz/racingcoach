import type { RaceContext } from './visionDirector.ts';

type Position = RaceContext & { pct: number; speed: number };
type Frame = { time: number; cars: Map<string, Position> };

export class InstantReplay {
  readonly source: string;
  constructor(source: string) { this.source = source; }
  private history: Frame[] = [];
  private clip: Frame[] = [];
  private elapsed = 0;
  private listeners = new Set<() => void>();
  private state: 'buffering' | 'ready' | 'playing' = 'buffering';
  subject: string | null = null;
  progress = 0;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  snapshot = () => this.state;

  primeDemo(time: number, sample: (seconds: number) => Map<string, Position>) {
    if (this.history.length) return;
    for (let index = 80; index > 0; index--) {
      const seconds = time - index / 10;
      this.history.push({ time: seconds, cars: sample(seconds) });
    }
    this.update();
  }

  private update() {
    const buffered = this.history.length ? this.history[this.history.length - 1].time - this.history[0].time : 0;
    const next = this.clip.length ? 'playing' : buffered >= 2 ? 'ready' : 'buffering';
    if (next === this.state) return;
    this.state = next;
    this.listeners.forEach(listener => listener());
  }

  start(id: string | null) {
    if (this.state !== 'ready') return;
    this.clip = this.history.slice();
    this.subject = id;
    this.elapsed = this.progress = 0;
    this.update();
  }

  stop() {
    this.clip = [];
    this.subject = null;
    this.update();
  }

  frame(time: number, delta: number, cars: Map<string, Position>, recording: boolean) {
    const last = this.history.at(-1);
    if (!cars.size || (recording && last && time - last.time > 1)) this.history = [];
    if (recording && cars.size && (!last || time - last.time >= 0.095)) {
      this.history.push({ time, cars: new Map(cars) });
      while (time - this.history[0].time > 8) this.history.shift();
    }
    this.update();
    if (!this.clip.length) return;
    this.elapsed += delta * 0.5;
    const target = this.clip[0].time + this.elapsed;
    const end = this.clip[this.clip.length - 1].time;
    if (target >= end) return this.stop();
    this.progress = this.elapsed / (end - this.clip[0].time);
    const index = this.clip.findIndex(frame => frame.time > target);
    const before = this.clip[index - 1];
    const after = this.clip[index];
    const fraction = (target - before.time) / (after.time - before.time);
    cars.clear();
    for (const [id, car] of before.cars) {
      const next = after.cars.get(id);
      const gap = next && next.session === car.session ? next.pct - car.pct : 0;
      const step = gap - Math.round(gap);
      const pct = Math.abs(step) < 0.04 ? (car.pct + fraction * step + 1) % 1 : car.pct;
      cars.set(id, { ...car, pct });
    }
  }
}
