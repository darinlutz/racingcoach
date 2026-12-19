// The browser's Audio Communications Manager (docs/live-radio.md, Audio priority): which AI voice may be heard over
// which on a page. Each source that's talking (or about to: the driver holding Push to Talk) is active with a priority;
// a quieter source playing under a higher one is ducked, or muted under the Race Engineer. Live Radio's engineer and the
// driver's own transmissions sit above the Race Announcers and the Trackside Reporter, so commentary never talks over
// the radio. No imports, no I/O: the Live Radio tab and the Live Racing page's players share the one instance.

export const AUDIO_PRIORITY = {
  criticalWarning: 100,
  engineerReply: 95,
  driverTransmitting: 95,
  strategy: 85,
  proactiveEngineer: 75,
  coaching: 60,
  reporter: 40,
  leadAnnouncer: 30,
  colorAnnouncer: 20,
  system: 10,
} as const;

// A source under one of at least this priority is muted; under anything else higher, ducked to DUCK_GAIN
const MUTE_AT = AUDIO_PRIORITY.proactiveEngineer;
const DUCK_GAIN = 0.2;

type Listener = () => void;

export class AudioComms {
  private active = new Map<string, number>();
  private listeners = new Set<Listener>();

  // A source starts talking (or the driver presses Push to Talk); a second call with the same id changes its priority
  activate(id: string, priority: number): void {
    if (this.active.get(id) === priority) return;
    this.active.set(id, priority);
    this.emit();
  }

  deactivate(id: string): void {
    if (this.active.delete(id)) this.emit();
  }

  // How loud a source of this priority should play now (0-1), against the loudest-ranked other source
  gainFor(priority: number, id?: string): number {
    let top = -Infinity;
    for (const [other, p] of this.active) if (other !== id && p > top) top = p;
    if (top <= priority) return 1;
    return top >= MUTE_AT ? 0 : DUCK_GAIN;
  }

  // Whether anything at or above this priority is active (e.g. hold back a new commentary line under the engineer)
  busyAbove(priority: number): boolean {
    for (const p of this.active.values()) if (p > priority) return true;
    return false;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  // Keeps an <audio> element's volume at base times its gain while it plays; returns the function that stops it
  follow(audio: HTMLAudioElement, priority: number, base: number): () => void {
    const apply = () => {
      audio.volume = Math.min(Math.max(base * this.gainFor(priority), 0), 1);
    };
    apply();
    return this.subscribe(apply);
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}

export const audioComms = new AudioComms();
