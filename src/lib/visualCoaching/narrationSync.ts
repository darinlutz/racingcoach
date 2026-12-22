// Keeps the player's one <audio> element on the lesson's master clock (docs/visual-coaching.md, Phase 4). Called every
// animation frame with the clock's time, whether it's playing and its rate: the clip whose time it is plays from where
// the clock says, at the clock's rate; nothing plays while the clock is paused, between clips or with narration off.
// The clock never waits for the audio, so pausing, seeking, restarting, stepping, looping and speed changes all carry
// the audio with them, and as clips never overlap (retimeLesson) there's only ever one voice. No DOM types, so the
// tests drive it with a stand-in element.

import { narrationAt, needsResync, type NarrationClip } from './narration.ts';

export interface AudioLike {
  src: string;
  currentTime: number;
  playbackRate: number;
  muted: boolean;
  readonly paused: boolean;
  readonly ended: boolean;
  readonly readyState: number;
  // The times the browser can seek to (HTMLMediaElement.seekable); absent in stand-ins, which can seek anywhere
  readonly seekable?: { readonly length: number; start(index: number): number; end(index: number): number };
  play(): Promise<void>;
  pause(): void;
}

// HTMLMediaElement.HAVE_CURRENT_DATA: the time can be read and set reliably
const HAVE_CURRENT_DATA = 2;

// Whether the element can seek to a time. A clip served without range requests can't be: setting its time snaps it back
// to 0, and seeking again every frame would hold the voice there for the whole clip, so it plays on from where it is
function canSeek(audio: AudioLike, seconds: number) {
  const ranges = audio.seekable;
  if (!ranges) return true;
  for (let k = 0; k < ranges.length; k++) if (seconds >= ranges.start(k) && seconds <= ranges.end(k)) return true;
  return false;
}

export class NarrationSync {
  enabled = true;
  // The browser refused to play without a click (its autoplay rules); the player shows a button that calls unblock
  blocked = false;
  private loaded: string | null = null;
  private starting = false;
  private primed = false;
  // The muted play prime started, until it's paused again or a real clip takes the element over
  private priming = false;
  // Clips that wouldn't play (missing or broken): left silent rather than asked for again every frame
  private readonly failed = new Set<string>();

  constructor(
    private readonly audio: AudioLike,
    private readonly onBlocked: (blocked: boolean) => void = () => {}
  ) {}

  // The segment playing now, or null
  update(clips: readonly NarrationClip[], ms: number, playing: boolean, rate: number): NarrationClip | null {
    const found = this.enabled && playing && !this.blocked ? narrationAt(clips, ms) : null;
    const due = found && !this.failed.has(found.clip.url) ? found : null;
    if (!due) {
      if (!this.audio.paused) this.audio.pause();
      return null;
    }
    const { clip, offsetMs } = due;
    if (this.priming) {
      this.priming = false;
      this.audio.muted = false;
    }
    if (this.loaded !== clip.url) {
      if (!this.audio.paused) this.audio.pause();
      this.audio.src = clip.url;
      this.loaded = clip.url;
      this.audio.currentTime = offsetMs / 1000;
    } else if (this.audio.readyState >= HAVE_CURRENT_DATA && !this.audio.ended && needsResync(this.audio.currentTime * 1000, offsetMs, rate) && canSeek(this.audio, offsetMs / 1000)) {
      this.audio.currentTime = offsetMs / 1000;
    }
    if (this.audio.playbackRate !== rate) this.audio.playbackRate = rate;
    // A clip that has finished stays finished until the clock moves into another one (or seeks back into it)
    if (this.audio.ended && !needsResync(this.audio.currentTime * 1000, offsetMs, rate)) return clip;
    if (this.audio.paused && !this.starting) this.start(clip.url);
    return clip;
  }

  private start(url: string) {
    this.starting = true;
    this.audio.play().then(
      () => {
        this.starting = false;
      },
      (error: unknown) => {
        this.starting = false;
        // NotAllowedError: no click yet that lets the page play sound. Anything else (a missing or broken clip) is
        // left silent; the captions carry on
        const name = (error as { name?: string })?.name;
        if (name === 'NotAllowedError') {
          this.blocked = true;
          this.onBlocked(true);
        } else if (name !== 'AbortError') {
          // AbortError is a pause or a new source before it started (a seek); anything else is the clip itself
          this.failed.add(url);
        }
      }
    );
  }

  // Whether a clip wouldn't play
  hasFailed(url: string) {
    return this.failed.has(url);
  }

  // Called from a click (Play, or the sound button): unlocks the element for later frames, as some browsers only let a
  // page start sound from inside a click. Muted, so nothing is heard.
  prime(url: string | null) {
    if (this.primed || !url || !this.audio.paused) return;
    this.primed = true;
    this.priming = true;
    this.audio.muted = true;
    // Not counted as loaded: the clip that's due sets its own source and place
    this.audio.src = url;
    this.loaded = null;
    const done = () => {
      if (!this.priming) return;
      this.priming = false;
      this.audio.pause();
      this.audio.muted = false;
    };
    this.audio.play().then(done, done);
  }

  unblock() {
    if (!this.blocked) return;
    this.blocked = false;
    this.onBlocked(false);
  }

  setEnabled(on: boolean) {
    this.enabled = on;
    if (!on && !this.audio.paused) this.audio.pause();
  }

  stop() {
    if (!this.audio.paused) this.audio.pause();
  }
}
