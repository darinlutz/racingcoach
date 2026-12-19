// The Live Radio tab's own rules (docs/live-radio.md), kept apart from React so they can be tested in Node: the
// radio's state for the status light, the latency meter, and the transcript's entries. No imports, no I/O.

export const RADIO_STATES = [
  'disconnected',
  'connecting',
  'standby',
  'listening',
  'transmitting',
  'processing',
  'retrieving',
  'engineer',
  'interrupted',
  'muted',
  'reconnecting',
  'error',
  // Connected with nothing to say, while the driver's live session comes in
  'monitoring',
  // The session's laps are being measured for coaching
  'analyzing',
  // The decision engine has a message waiting for a moment the driver can take it
  'waitingOpportunity',
] as const;
export type RadioState = (typeof RADIO_STATES)[number];

export type RadioFlags = {
  connection: 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'error';
  openMic: boolean;
  // Push to talk held (or its short tail after release)
  transmitting: boolean;
  muted: boolean;
  // The microphone hears the driver right now (open mic)
  hearingVoice: boolean;
  // The engineer's audio is playing
  engineerSpeaking: boolean;
  // A turn is waiting for the engineer's answer (after the driver spoke or a quick radio button)
  awaitingReply: boolean;
  // A data tool is running
  retrieving: boolean;
  // Within a moment of the driver pressing Interrupt
  interrupted: boolean;
  // The driver's live session is coming in
  monitoring?: boolean;
  // The radio desk is measuring laps for coaching
  analyzing?: boolean;
  // The radio desk holds a message for a suitable moment
  waiting?: boolean;
};

// The one state the status light shows, most urgent first
export function radioState(f: RadioFlags): RadioState {
  if (f.connection === 'error') return 'error';
  if (f.connection === 'idle') return 'disconnected';
  if (f.connection === 'connecting') return 'connecting';
  if (f.connection === 'reconnecting') return 'reconnecting';
  if (f.interrupted) return 'interrupted';
  if (f.transmitting || (f.openMic && !f.muted && f.hearingVoice && !f.engineerSpeaking)) return 'transmitting';
  if (f.engineerSpeaking) return 'engineer';
  if (f.retrieving) return 'retrieving';
  if (f.awaitingReply) return 'processing';
  if (f.muted) return 'muted';
  if (f.waiting) return 'waitingOpportunity';
  if (f.analyzing) return 'analyzing';
  if (f.openMic) return 'listening';
  return f.monitoring ? 'monitoring' : 'standby';
}

// Input and output levels (0-1, the SDK's getInputVolume/getOutputVolume) above these count as speech
export const VOICE_LEVEL = 0.04;
export const ENGINEER_LEVEL = 0.02;
// A reply later than this isn't a reply to that turn (the driver went quiet and the engineer spoke on its own)
export const MAX_LATENCY_MS = 20_000;

// The conversational latency the spec asks for: from the end of the driver's speech (the last moment the microphone
// heard them before the turn ended, or the moment a quick radio button sent its text) to the first audible sound of
// the engineer's answer in this browser. Measured from real audio levels, never estimated.
export class LatencyMeter {
  private lastVoiceAt: number | null = null;
  private pendingSince: number | null = null;
  // The engineer has finished talking (the SDK's mode went to listening) since the turn ended: audio still playing
  // from an earlier reply, or after a pause between its sentences, isn't this reply
  private quietSinceTurn = false;
  private speaking = false;

  // Each animation frame while connected, with the microphone's level (0 while muted)
  input(level: number, now: number): void {
    if (level >= VOICE_LEVEL) this.lastVoiceAt = now;
  }

  // The driver's turn ended: their transcript arrived, Push to Talk was released, or a quick button sent text
  // (sentAt). Keeps the earliest end of speech of a turn that hasn't been answered yet.
  turnEnded(now: number, sentAt?: number): void {
    const end = sentAt ?? this.lastVoiceAt ?? now;
    if (this.pendingSince === null) this.quietSinceTurn = !this.speaking;
    if (this.pendingSince === null || end < this.pendingSince) this.pendingSince = Math.min(end, now);
  }

  get waiting(): boolean {
    return this.pendingSince !== null;
  }

  // Each animation frame with the engineer's output level: the first audible frame after a turn, once the engineer
  // has been quiet, is one sample
  output(level: number, now: number): number | null {
    if (this.pendingSince === null || !this.quietSinceTurn || level < ENGINEER_LEVEL) return null;
    const sample = Math.round(now - this.pendingSince);
    this.pendingSince = null;
    return sample >= 0 && sample <= MAX_LATENCY_MS ? sample : null;
  }

  // The SDK's mode: speaking while the engineer's audio plays, listening once it has finished
  engineerMode(speaking: boolean): void {
    this.speaking = speaking;
    if (!speaking) this.quietSinceTurn = true;
  }

  // The engineer started speaking without a measurable turn (e.g. the first message), or the link reset
  reset(): void {
    this.pendingSince = null;
    this.lastVoiceAt = null;
    this.quietSinceTurn = false;
    this.speaking = false;
  }
}

// A transcript with no words in it (the speech recognizer's "..." for a noise) isn't a turn
export const hasWords = (text: string): boolean => /[\p{L}\p{N}]/u.test(text);

export type TranscriptSpeaker = 'driver' | 'engineer' | 'system';
// proactive: an engineer's call the radio desk decided on; collector: said on the wheel's radio button
export type TranscriptSource = 'voice' | 'quick' | 'live' | 'radio' | 'proactive' | 'collector';

export type TranscriptEntry = {
  id: number;
  at: number;
  speaker: TranscriptSpeaker;
  text: string;
  source: TranscriptSource;
  lap: number | null;
  corner: string | null;
  latencyMs: number | null;
  tools: { name: string; ok: boolean; ms: number | null; data?: unknown }[];
};

// Keeps the log to the last this many entries, so a long session doesn't grow without end
export const TRANSCRIPT_LIMIT = 400;

export function appendEntry(list: readonly TranscriptEntry[], entry: TranscriptEntry): TranscriptEntry[] {
  const next = [...list, entry];
  return next.length > TRANSCRIPT_LIMIT ? next.slice(next.length - TRANSCRIPT_LIMIT) : next;
}

export function filterTranscript(list: readonly TranscriptEntry[], speaker: 'all' | 'driver' | 'engineer', search: string): TranscriptEntry[] {
  const needle = search.trim().toLocaleLowerCase();
  return list.filter(
    (e) => (speaker === 'all' || e.speaker === speaker || e.speaker === 'system') && (!needle || e.text.toLocaleLowerCase().includes(needle))
  );
}

// m:ss, or h:mm:ss from an hour
export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`;
}

// The agent's own maximum conversation length ends a conversation with reason 'agent'; one that ran within this
// margin of the limit is renewed rather than closed (the agent hanging up on purpose ends it earlier)
export const AGENT_LIMIT_MARGIN_SECONDS = 15;

export function shouldRenew(endedBy: 'agent' | 'error' | 'user', ranSeconds: number, agentLimitSeconds: number | null, secondsLeft: number | null): boolean {
  if (endedBy === 'user') return false;
  if (secondsLeft !== null && secondsLeft < 30) return false;
  if (endedBy === 'error') return true;
  return agentLimitSeconds !== null && ranSeconds >= agentLimitSeconds - AGENT_LIMIT_MARGIN_SECONDS;
}

// Reconnect attempts after a dropped link, and how long to wait before each
export const RECONNECT_DELAYS_MS = [1_000, 3_000, 8_000] as const;
