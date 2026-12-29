'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { CoachExchange } from '@/lib/aiCoach';
import { SPEECH_RATE, type AvatarSession } from '@/lib/avatars/avatarSession';
import { BargeInDetector, toPcm16, type CoachTurn } from '@/lib/avatars/view';
import { closeMicrophone, openMicrophone, startScribe, type ScribeRecognizer } from '@/lib/scribeRecognizer';
import { jsonInit, setupsRequest } from '@/lib/setupClient';
import { useLanguage } from './LanguageProvider';

// The Talk to Coach conversation: ElevenLabs hears the driver, the AI Coach answers (/api/ai-coach), and its voice is
// played, through the avatar while one is live (docs/ai-avatars.md), else straight from the page. One microphone, one
// answer and one voice either way: the avatar only shows the speech made here.

// Kept from just before the driver is heard talking over the Coach, so their first word isn't lost
const PRE_ROLL_CHUNKS = 8;
// Runway says it has finished about 0.3 s before the last sound reaches the speakers
const AVATAR_TAIL_MS = 400;
// A driver who really spoke over the Coach is in Scribe's transcript well within this
const BARGE_IN_CHECK_MS = 6_000;

// One capture of the microphone and what Scribe makes of it. It can be opened before it's needed (a preRoll), so an
// interruption is transcribed from its first word
type Ear = { recognizer: ScribeRecognizer; transcript: Promise<string>; close: () => void; on: { partial: (text: string) => void } };

async function openEar(context: AudioContext, stream: MediaStream, preRoll?: { onChunk: (pcm: Int16Array) => void }): Promise<Ear> {
  let finish!: (text: string) => void;
  const transcript = new Promise<string>((resolve) => { finish = resolve; });
  const on: Ear['on'] = { partial: () => undefined };
  const recognizer = await startScribe({
    context, stream, sampleRate: SPEECH_RATE, automaticCommit: true,
    ...(preRoll ? { preRollChunks: PRE_ROLL_CHUNKS, onChunk: preRoll.onChunk } : {}),
    handlers: { onPartial: (text) => on.partial(text), onCommitted: finish, onError: () => finish('') },
  });
  return { recognizer, transcript, on, close: () => { finish(''); recognizer.abort(); } };
}

// Null when nobody spoke for most of a minute
// (cutIn: the driver has interrupted and may already be talking, so ready waits until Scribe is being sent it)
async function hear(ear: Ear, signal: AbortSignal, cutIn: boolean, partial: (text: string) => void, ready: () => void): Promise<string | null> {
  let quiet!: (value: null) => void;
  const unattended = new Promise<null>((resolve) => { quiet = resolve; });
  // Stop unattended microphones before the provider's one-minute session expires
  const timer = window.setTimeout(() => quiet(null), 55_000);
  signal.addEventListener('abort', ear.close);
  ear.on.partial = (text) => { if (!signal.aborted) partial(text); };
  try {
    signal.throwIfAborted();
    if (!cutIn) ready();
    const res = await fetch('/api/ai-coach/voice', {
      ...jsonInit('POST', { speaker: 'raceCoach', dictate: true, conversation: true }), signal,
    });
    if (!res.ok) throw new Error('Dictation unavailable');
    ear.recognizer.connect((await res.json()).url);
    if (cutIn) ready();
    return await Promise.race([ear.transcript, unattended]);
  } finally {
    window.clearTimeout(timer);
    signal.removeEventListener('abort', ear.close);
    ear.close();
  }
}

type Part = { audio: AudioBuffer; more: boolean };
async function fetchPart(context: AudioContext, id: number, part: number, signal: AbortSignal): Promise<Part> {
  const res = await fetch('/api/ai-coach/voice', { ...jsonInit('POST', { speaker: 'raceCoach', id, part, conversation: true }), signal });
  if (!res.ok) throw new Error('Speech unavailable');
  return { audio: await context.decodeAudioData(await res.arrayBuffer()), more: res.headers.get('X-More-Audio') === 'true' };
}

async function resample(audio: AudioBuffer): Promise<Int16Array> {
  const offline = new OfflineAudioContext(1, Math.max(1, Math.ceil(audio.duration * SPEECH_RATE)), SPEECH_RATE);
  const source = offline.createBufferSource();
  source.buffer = audio;
  source.connect(offline.destination);
  source.start();
  return toPcm16((await offline.startRendering()).getChannelData(0));
}

function playHere(context: AudioContext, output: AudioNode, audio: AudioBuffer, from: number, signal: AbortSignal, playing: () => void): Promise<void> {
  if (signal.aborted || from >= audio.duration) return Promise.resolve();
  const source = context.createBufferSource();
  source.buffer = audio;
  source.connect(output);
  const stop = () => source.stop();
  signal.addEventListener('abort', stop);
  return new Promise<void>((resolve) => {
    source.onended = () => {
      signal.removeEventListener('abort', stop);
      source.disconnect();
      resolve();
    };
    source.start(0, from);
    playing();
  });
}

const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const timer = window.setTimeout(resolve, ms);
    signal.addEventListener('abort', () => { window.clearTimeout(timer); resolve(); }, { once: true });
  });

export type CoachAudio = { volume: number; muted: boolean };

export function useCoachConversation({ onExchange, avatar, audio, onStart, onEnd }: {
  onExchange: (exchange: CoachExchange) => void;
  avatar: () => AvatarSession | null;
  audio: CoachAudio;
  // The driver pressed Talk; the conversation is over, however it ended
  onStart: () => void;
  onEnd: () => void;
}) {
  const { t } = useLanguage();
  const words = t.coachChat;
  const [turn, setTurnState] = useState<CoachTurn>('off');
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const [micMuted, setMicMuted] = useState(false);
  const current = useRef<AbortController | null>(null);
  const playback = useRef<AbortController | null>(null);
  // Aborted when the driver mutes while it's their turn, and the promise that ends when they unmute
  const listening = useRef<AbortController | null>(null);
  const mute = useRef({ on: false, track: null as MediaStreamTrack | null, waiting: null as (() => void) | null });
  const output = useRef<GainNode | null>(null);
  const level = useRef(audio);

  useEffect(() => {
    level.current = audio;
    if (output.current) output.current.gain.value = audio.muted ? 0 : audio.volume;
    avatar()?.setVolume(audio.volume, audio.muted);
  }, [audio, avatar]);

  const end = useCallback(() => current.current?.abort(), []);
  useEffect(() => {
    window.addEventListener('coach-audio-stop', end);
    window.addEventListener('pagehide', end);
    return () => {
      window.removeEventListener('coach-audio-stop', end);
      window.removeEventListener('pagehide', end);
      end();
    };
  }, [end]);

  function setTurn(next: CoachTurn) {
    setTurnState(next);
    avatar()?.active();
  }

  const interrupt = useCallback(() => playback.current?.abort(), []);

  function toggleMic() {
    const on = !mute.current.on;
    mute.current.on = on;
    if (mute.current.track) mute.current.track.enabled = !on;
    setMicMuted(on);
    if (on) listening.current?.abort();
    else mute.current.waiting?.();
  }

  // Plays the answer. True when it was cut short
  async function speak(context: AudioContext, id: number, asked: number, reply: AbortController) {
    const { signal } = reply;
    let first = true;
    const playing = (through: AvatarSession | null) => {
      if (signal.aborted) return;
      if (first) through?.countReply(id, performance.now() - asked);
      first = false;
      setTurn('speaking');
    };
    for (let next: Promise<Part> | null = fetchPart(context, id, 0, signal), part = 1; next; part++) {
      const { audio: speech, more }: Part = await next;
      signal.throwIfAborted();
      const session = avatar();
      const pcm = session?.live ? await resample(speech) : null;
      signal.throwIfAborted();
      // The next part is made while this one plays, so there's no gap between them
      next = more ? fetchPart(context, id, part, signal) : null;
      next?.catch(() => undefined);
      let from = 0;
      if (pcm && session?.live) {
        session.setVolume(level.current.volume, level.current.muted);
        const stop = () => session.interrupt();
        signal.addEventListener('abort', stop);
        const outcome = await session.speak(pcm, () => playing(session));
        signal.removeEventListener('abort', stop);
        signal.throwIfAborted();
        if (outcome.result !== 'failed') {
          if (!next) await wait(AVATAR_TAIL_MS, signal);
          continue;
        }
        from = outcome.playedSeconds;
      }
      await playHere(context, output.current!, speech, from, signal, () => playing(null));
      signal.throwIfAborted();
    }
  }

  async function start() {
    window.dispatchEvent(new Event('coach-audio-stop'));
    const session = new AbortController();
    current.current = session;
    const { signal } = session;
    let stream: MediaStream | undefined;
    let context: AudioContext | undefined;
    let ear: Ear | null = null;
    let failure = words.micError;
    // Off for the rest of the conversation once it has mistaken the Coach's own voice, or a noise, for the driver
    let bargeIn = true;
    setError('');
    setTurn('starting');
    onStart();
    signal.addEventListener('abort', () => {
      playback.current?.abort();
      playback.current = null;
      ear?.close();
      closeMicrophone(stream);
      if (context && context.state !== 'closed') void context.close();
      output.current = null;
      mute.current = { on: false, track: null, waiting: null };
      current.current = null;
      setMicMuted(false);
      setTurnState('off');
      setDraft('');
      onEnd();
    }, { once: true });
    try {
      context = new AudioContext();
      const gain = context.createGain();
      gain.gain.value = level.current.muted ? 0 : level.current.volume;
      gain.connect(context.destination);
      output.current = gain;
      await context.resume();
      signal.throwIfAborted();
      stream = await openMicrophone();
      if (signal.aborted) return closeMicrophone(stream);
      const [track] = stream.getAudioTracks();
      track.onended = () => session.abort();
      mute.current.track = track;
      track.enabled = !mute.current.on;
      let interruptedByVoice = false;
      let cutShort = false;
      while (!signal.aborted) {
        failure = words.micError;
        setDraft('');
        if (mute.current.on) {
          ear?.close();
          ear = null;
          interruptedByVoice = false;
          cutShort = false;
          setTurn('listening');
          await new Promise<void>((resolve) => {
            mute.current.waiting = resolve;
            signal.addEventListener('abort', () => resolve(), { once: true });
          });
          mute.current.waiting = null;
          signal.throwIfAborted();
        }
        track.enabled = true;
        // An interruption shows until its transcription is running
        if (!cutShort) setTurn('starting');
        const cutIn = cutShort;
        cutShort = false;
        ear ??= await openEar(context, stream);
        signal.throwIfAborted();
        const mine = new AbortController();
        listening.current = mine;
        let heard = false;
        const check = interruptedByVoice ? window.setTimeout(() => { if (!heard) bargeIn = false; }, BARGE_IN_CHECK_MS) : undefined;
        const question = await hear(ear, AbortSignal.any([signal, mine.signal]), cutIn, (text) => { heard ||= Boolean(text); setDraft(text); }, () => setTurn('listening'))
          .catch((err) => { if (mine.signal.aborted && !signal.aborted) return ''; throw err; });
        window.clearTimeout(check);
        ear = null;
        interruptedByVoice = false;
        listening.current = null;
        signal.throwIfAborted();
        // Muted in the middle of their turn: it starts again when they unmute
        if (mine.signal.aborted) continue;
        if (question === null) return session.abort();
        if (!question || question.length > 1000) break;
        const asked = performance.now();
        track.enabled = false;
        setDraft(question);
        setTurn('thinking');
        failure = words.failed;
        const res = await setupsRequest<CoachExchange>('/api/ai-coach', {
          ...jsonInit('POST', { question, conversation: true }), signal,
        });
        signal.throwIfAborted();
        if (!res.ok) {
          failure = res.error || words.failed;
          break;
        }
        onExchange(res.data);
        setDraft('');
        failure = words.playError;
        const reply = new AbortController();
        playback.current = reply;
        if (bargeIn) {
          // Echo cancellation keeps the Coach's voice out of this capture; nothing of it is sent unless the driver
          // is heard over the Coach
          track.enabled = !mute.current.on;
          const detector = new BargeInDetector();
          const capture: Ear = await openEar(context, stream, {
            onChunk: (pcm) => {
              if (interruptedByVoice || reply.signal.aborted || mute.current.on || !detector.push(pcm)) return;
              interruptedByVoice = true;
              capture.recognizer.arm();
              reply.abort();
            },
          });
          ear = capture;
          signal.throwIfAborted();
        }
        try {
          await speak(context, res.data.id, asked, reply);
        } catch (err) {
          if (!reply.signal.aborted) throw err;
        }
        if (playback.current === reply) playback.current = null;
        signal.throwIfAborted();
        if (reply.signal.aborted) {
          avatar()?.countInterruption();
          setTurn('interrupted');
          cutShort = true;
        }
        if (!interruptedByVoice) {
          ear?.close();
          ear = null;
        }
      }
    } catch {
      // Show the failure for the current stage unless the driver disconnected.
    } finally {
      if (!signal.aborted) {
        setError(failure);
        session.abort();
      }
    }
  }

  return { turn, draft, error, micMuted, start: () => void start(), end, interrupt, toggleMic };
}
