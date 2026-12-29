// One character session in the browser (docs/ai-avatars.md): joins its private LiveKit room, sends the speech
// RacingCoach already made, and shows the character's audio and video. It knows nothing of what's said or which
// character it is, so another character uses it as it is. No React here; useAvatar.ts wraps it.
//
// The room protocol is LiveKit's avatar one, which Runway's worker speaks: speech as a byte stream on lk.audio_stream,
// lk.clear_buffer to stop it, and lk.playback_started / lk.playback_finished back from the worker.
import type { AvatarCharacter } from './rules';
import type { AvatarLink } from './view';

export const SPEECH_RATE = 16_000;
const AUDIO_TOPIC = 'lk.audio_stream';
// Runway's video has taken 7 to 8 s to arrive; past this something is wrong
const START_TIMEOUT_MS = 25_000;
// The worker has said it started within 0.1 s of getting speech; without it by now the Coach speaks without the avatar
const PLAYBACK_TIMEOUT_MS = 3_000;
const HEARTBEAT_MS = 15_000;
// Speech is heard about this long after the worker says it started (0.7 to 1.1 s measured)
const AUDIBLE_AFTER_S = 1;

export type SpeechOutcome = { result: 'finished' | 'interrupted' } | { result: 'failed'; playedSeconds: number };
type EndReason = 'user' | 'disabled' | 'idle' | 'timeUp' | 'pageClosed' | 'connection' | 'startTimeout' | 'conversationEnded' | 'reconnect';

export type AvatarMedia = { video: HTMLVideoElement; audio: HTMLAudioElement };

// The parts of livekit-client's Room used here, so a test can stand in for it
export type RoomLike = {
  canPlaybackAudio?: boolean;
  connect(url: string, token: string): Promise<void>;
  disconnect(): Promise<void>;
  on(event: string, handler: (...args: never[]) => void): unknown;
  registerRpcMethod(method: string, handler: (data: { payload: string }) => Promise<string>): void;
  localParticipant: {
    streamBytes(options: object): Promise<{ write(chunk: Uint8Array): Promise<void>; close(): Promise<void> }>;
    performRpc(options: { destinationIdentity: string; method: string; payload: string }): Promise<string>;
  };
};
type TrackLike = { kind: string; attach(element: HTMLMediaElement): unknown; detach(): unknown };

export type AvatarSessionDeps = {
  createRoom: () => Promise<RoomLike>;
  fetch: typeof fetch;
  beacon: (url: string, body: string) => boolean;
  now: () => number;
};

const browserDeps: AvatarSessionDeps = {
  // Loaded only when a session starts
  createRoom: async () => {
    const { Room } = await import('livekit-client');
    return new Room({ adaptiveStream: false, dynacast: false }) as unknown as RoomLike;
  },
  fetch: (...args) => fetch(...args),
  beacon: (url, body) => navigator.sendBeacon(url, new Blob([body], { type: 'application/json' })),
  now: () => performance.now(),
};

type Speech = {
  sentAt: number;
  startedAt: number | null;
  clearing: boolean;
  settle: (outcome: SpeechOutcome) => void;
  onStart: () => void;
  timer: ReturnType<typeof setTimeout>;
};

export class AvatarSession {
  link: AvatarLink = 'off';
  refusal: string | null = null;

  private id: string | null = null;
  private room: RoomLike | null = null;
  private avatarIdentity = '';
  private speech: Speech | null = null;
  private run = 0;
  private startedAt = 0;
  private timers: ReturnType<typeof setTimeout>[] = [];
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private lastActivity = 0;
  private lastFrameAt: number | null = null;
  private userMuted = false;
  private hushed = false;
  private report = { initMs: null as number | null, replies: 0, interruptions: 0, responseMs: [] as number[], lastExchangeId: null as number | null };

  private media: AvatarMedia;
  private onChange: () => void;
  private deps: AvatarSessionDeps;
  constructor(media: AvatarMedia, onChange: () => void, deps: AvatarSessionDeps = browserDeps) {
    this.media = media;
    this.onChange = onChange;
    this.deps = deps;
  }

  get live(): boolean {
    return this.link === 'live';
  }

  private set(link: AvatarLink, refusal: string | null = null) {
    if (this.link === link && this.refusal === refusal) return;
    this.link = link;
    this.refusal = refusal;
    this.onChange();
  }

  // Billing starts with this, so only a driver's own click may call it
  async start(character: AvatarCharacter): Promise<void> {
    if (this.link === 'connecting' || this.link === 'live' || this.link === 'reconnecting') return;
    const run = ++this.run;
    const current = () => this.run === run;
    this.startedAt = this.lastActivity = this.deps.now();
    this.report = { initMs: null, replies: 0, interruptions: 0, responseMs: [], lastExchangeId: null };
    this.set('connecting');
    try {
      const [response, room] = await Promise.all([
        this.deps.fetch('/api/avatars/session', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ character }),
        }),
        this.deps.createRoom(),
      ]);
      const body = await response.json().catch(() => null);
      if (!response.ok) {
        if (current()) this.set('refused', typeof body?.reason === 'string' ? body.reason : 'unavailable');
        return;
      }
      // The driver hung up while Runway was starting it
      if (!current()) return void (await this.tell(body.id, { end: 'user' }));
      this.id = body.id;
      this.room = room;
      this.avatarIdentity = body.connection.avatarIdentity;
      this.listen(room, current);
      this.timers.push(
        setTimeout(() => current() && this.link === 'connecting' && this.fail('startTimeout'), START_TIMEOUT_MS),
        // Just before Runway's own limit, as a session that runs into it leaves a recording there
        setTimeout(() => current() && this.stop('timeUp', 'over'), Math.max(10, body.maxSeconds - 8) * 1000)
      );
      this.heartbeat = setInterval(() => void this.beat(body.idleSeconds), HEARTBEAT_MS);
      await room.connect(body.connection.url, body.connection.token);
    } catch {
      if (current()) this.fail('connection');
    }
  }

  private listen(room: RoomLike, current: () => boolean) {
    room.registerRpcMethod('lk.playback_started', async () => {
      const speech = this.speech;
      if (current() && speech && speech.startedAt === null && !speech.clearing) {
        clearTimeout(speech.timer);
        speech.startedAt = this.deps.now();
        this.hush(false);
        speech.onStart();
      }
      return 'ok';
    });
    room.registerRpcMethod('lk.playback_finished', async () => {
      // One left over from speech already given up on names no speech that's playing
      const speech = this.speech;
      if (current() && speech && speech.startedAt !== null && !speech.clearing) this.settle({ result: 'finished' });
      return 'ok';
    });
    const on = room.on.bind(room) as (event: string, handler: (...args: never[]) => void) => void;
    on('trackSubscribed', ((track: TrackLike) => {
      if (!current()) return;
      const { video, audio } = this.media;
      if (track.kind === 'audio') {
        track.attach(audio);
        // After attaching, which unmutes it: quiet until the first speech
        this.hush(true);
        return;
      }
      if (track.kind !== 'video') return;
      const shown = () => {
        if (!current() || this.link !== 'connecting') return;
        this.report.initMs = Math.round(this.deps.now() - this.startedAt);
        this.set('live');
        void this.tell(this.id!, {});
      };
      // Live is the first frame on screen, not a message that it's coming
      video.addEventListener('loadeddata', shown, { once: true });
      track.attach(video);
      this.watchFrames(current);
    }) as never);
    // A browser that won't play the character's audio: the Coach speaks without it
    on('audioPlaybackChanged', (() => current() && room.canPlaybackAudio === false && this.fail('connection')) as never);
    on('reconnecting', (() => {
      if (!current() || this.link !== 'live') return;
      // What was being said carries on without the avatar
      this.settle({ result: 'failed', playedSeconds: this.played() });
      this.set('reconnecting');
    }) as never);
    on('reconnected', (() => current() && this.link === 'reconnecting' && this.set('live')) as never);
    on('disconnected', (() => current() && this.fail('connection')) as never);
    on('participantDisconnected', ((who: { identity: string }) => {
      if (current() && who.identity === this.avatarIdentity) this.fail('connection');
    }) as never);
  }

  // Says 16 kHz mono speech. Resolves when the character has finished it, was interrupted, or couldn't: then with how
  // much was heard, so the Coach can go on from there without the avatar
  async speak(pcm: Int16Array, onStart: () => void): Promise<SpeechOutcome> {
    const room = this.room;
    if (!this.live || !room) return { result: 'failed', playedSeconds: 0 };
    this.settle({ result: 'interrupted' });
    let settle!: (outcome: SpeechOutcome) => void;
    const done = new Promise<SpeechOutcome>((resolve) => (settle = resolve));
    const speech: Speech = {
      sentAt: this.deps.now(), startedAt: null, clearing: false, settle, onStart,
      timer: setTimeout(() => this.speech === speech && this.giveUp(), PLAYBACK_TIMEOUT_MS),
    };
    this.speech = speech;
    try {
      const writer = await room.localParticipant.streamBytes({
        name: `speech-${Math.round(speech.sentAt)}`,
        topic: AUDIO_TOPIC,
        destinationIdentities: [this.avatarIdentity],
        attributes: { sample_rate: String(SPEECH_RATE), num_channels: '1' },
      });
      await writer.write(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength));
      await writer.close();
    } catch {
      if (this.speech === speech) this.giveUp();
    }
    return done;
  }

  // Quiet at once: the element is muted here, as Runway takes about 0.6 s to drain what it had already made
  interrupt() {
    if (!this.speech) return;
    this.speech.clearing = true;
    this.hush(true);
    this.clearBuffer();
    this.settle({ result: 'interrupted' });
  }

  private giveUp() {
    const playedSeconds = this.played();
    this.hush(true);
    this.clearBuffer();
    this.settle({ result: 'failed', playedSeconds });
  }
  private clearBuffer() {
    void this.room?.localParticipant
      .performRpc({ destinationIdentity: this.avatarIdentity, method: 'lk.clear_buffer', payload: '' })
      .catch(() => undefined);
  }
  // How much of the speech was heard: up to the last video frame, as a character that drops out goes still seconds
  // before its connection is known to be lost. Rounded towards saying a word twice rather than skipping one
  private played(): number {
    if (!this.speech?.startedAt) return 0;
    return Math.max(0, ((this.lastFrameAt ?? this.deps.now()) - this.speech.startedAt) / 1000 - AUDIBLE_AFTER_S);
  }
  private watchFrames(current: () => boolean) {
    const { video } = this.media;
    this.lastFrameAt = null;
    if (!video.requestVideoFrameCallback) return;
    const frame = () => {
      if (!current()) return;
      this.lastFrameAt = this.deps.now();
      video.requestVideoFrameCallback(frame);
    };
    video.requestVideoFrameCallback(frame);
  }
  private settle(outcome: SpeechOutcome) {
    const speech = this.speech;
    if (!speech) return;
    this.speech = null;
    clearTimeout(speech.timer);
    speech.settle(outcome);
  }

  setVolume(volume: number, muted: boolean) {
    this.media.audio.volume = volume;
    this.userMuted = muted;
    this.media.audio.muted = this.hushed || muted;
  }
  private hush(on: boolean) {
    this.hushed = on;
    this.media.audio.muted = on || this.userMuted;
  }

  // The conversation moved on: what keeps the idle limit away
  active() {
    this.lastActivity = this.deps.now();
  }
  countReply(exchangeId: number, responseMs: number | null) {
    this.report.replies++;
    this.report.lastExchangeId = exchangeId;
    if (responseMs !== null) this.report.responseMs.push(Math.round(responseMs));
  }
  countInterruption() {
    this.report.interruptions++;
  }

  private async beat(idleSeconds: number) {
    if (!this.id) return;
    if (this.deps.now() - this.lastActivity > idleSeconds * 1000) return this.stop('idle', 'over');
    const run = this.run;
    const answer = await this.tell(this.id, {});
    if (this.run === run && answer?.stop) this.stop('conversationEnded', 'over');
  }

  private body(extra: { end?: EndReason; errorCode?: string }) {
    const { initMs, replies, interruptions, lastExchangeId } = this.report;
    const report = {
      live: initMs !== null, initMs, replies, interruptions, lastExchangeId,
      // Each latency is sent once
      responseMs: this.report.responseMs.splice(0, 20), errorCode: extra.errorCode ?? null,
    };
    return JSON.stringify({ report, ...(extra.end ? { end: extra.end } : {}) });
  }
  private async tell(id: string, extra: { end?: EndReason; errorCode?: string }): Promise<{ stop?: boolean } | undefined> {
    try {
      const response = await this.deps.fetch(`/api/avatars/session/${id}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: this.body(extra), keepalive: true,
      });
      return response.ok ? await response.json() : undefined;
    } catch {
      // The server's sweep ends a session it stops hearing from
      return undefined;
    }
  }

  private fail(code: 'connection' | 'startTimeout') {
    this.stop(code, 'failed', code);
  }

  // Ends the session everywhere. Safe to call at any time and more than once
  stop(reason: EndReason, link: AvatarLink = 'off', errorCode?: string) {
    this.run++;
    this.timers.splice(0).forEach(clearTimeout);
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
    const { id, room } = this;
    this.id = null;
    this.room = null;
    const playedSeconds = this.played();
    this.hush(true);
    if (id) {
      const url = `/api/avatars/session/${id}`;
      if (reason !== 'pageClosed' || !this.deps.beacon(url, this.body({ end: reason, errorCode }))) void this.tell(id, { end: reason, errorCode });
    }
    void room?.disconnect().catch(() => undefined);
    for (const element of [this.media.video, this.media.audio]) element.srcObject = null;
    // Last, so whoever was waiting for the speech sees the session as it now is
    this.set(link);
    this.settle({ result: 'failed', playedSeconds });
  }
}
