// What the avatar panel shows, from what's really happening (docs/ai-avatars.md). Pure: the browser and Node's tests
// share it.

// The connection to the character. 'refused' is the server's answer (reason below); 'failed' is a connection that broke
export type AvatarLink = 'off' | 'connecting' | 'live' | 'reconnecting' | 'failed' | 'refused' | 'over';
// Where the conversation is, as the conversation itself reports it
export type CoachTurn = 'off' | 'starting' | 'listening' | 'thinking' | 'speaking' | 'interrupted';

export type AvatarState =
  | 'disconnected' | 'connecting' | 'ready' | 'listening' | 'thinking' | 'speaking' | 'interrupted' | 'muted' | 'reconnecting' | 'error';

// The status chip: the character's own connection
export function linkState(link: AvatarLink): Extract<AvatarState, 'disconnected' | 'connecting' | 'ready' | 'reconnecting' | 'error'> {
  switch (link) {
    case 'connecting': return 'connecting';
    case 'live': return 'ready';
    case 'reconnecting': return 'reconnecting';
    case 'failed':
    case 'refused': return 'error';
    default: return 'disconnected';
  }
}

// The conversation's state. The driver's mute only shows while it's their turn: muted, the Coach can still be speaking
export function conversationState(turn: CoachTurn, muted: boolean): AvatarState {
  switch (turn) {
    case 'off': return 'disconnected';
    case 'thinking':
    case 'speaking':
    case 'interrupted': return turn;
    case 'starting': return muted ? 'muted' : 'connecting';
    case 'listening': return muted ? 'muted' : 'listening';
  }
}

// Whether the portrait stands in for the live video, and with which message
export function avatarNotice(link: AvatarLink, refusal: string | null): 'unavailable' | 'busy' | 'budget' | 'over' | null {
  if (link === 'failed') return 'unavailable';
  if (link === 'over') return 'over';
  if (link === 'refused') return refusal === 'busy' || refusal === 'budget' ? refusal : 'unavailable';
  return null;
}

// Hears the driver start talking over the Coach. The browser's echo cancellation takes the Coach's voice out of the
// microphone, but not perfectly, so what's left of it is learned as the background and only something clearly louder,
// for a third of a second, counts. Fed the capture's 100 ms chunks
export class BargeInDetector {
  private background = 0;
  private heard = 0;
  private loud = 0;

  static readonly SETTLE_CHUNKS = 5;
  static readonly LOUD_CHUNKS = 3;
  static readonly MIN_LEVEL = 0.02;
  static readonly RATIO = 3;

  push(pcm: Int16Array): boolean {
    const level = rms(pcm);
    this.heard++;
    if (this.heard <= BargeInDetector.SETTLE_CHUNKS) {
      this.background = Math.max(this.background, level);
      return false;
    }
    if (level > BargeInDetector.MIN_LEVEL && level > this.background * BargeInDetector.RATIO) {
      this.loud++;
      return this.loud >= BargeInDetector.LOUD_CHUNKS;
    }
    this.loud = 0;
    // Follows louder echo at once and quieter slowly
    this.background = Math.max(level, this.background * 0.98);
    return false;
  }
}

export function rms(pcm: Int16Array): number {
  let sum = 0;
  for (const s of pcm) sum += (s / 32768) ** 2;
  return pcm.length ? Math.sqrt(sum / pcm.length) : 0;
}

export function toPcm16(samples: Float32Array): Int16Array {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    out[i] = Math.round(s < 0 ? s * 0x8000 : s * 0x7fff);
  }
  return out;
}
