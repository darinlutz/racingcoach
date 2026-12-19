'use client';

import { Mic, PhoneOff } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { CoachExchange } from '@/lib/aiCoach';
import { closeMicrophone, openMicrophone, startScribe } from '@/lib/scribeRecognizer';
import { jsonInit, setupsRequest } from '@/lib/setupClient';
import { useLanguage } from './LanguageProvider';

// Each listening turn gets a fresh, short-lived Scribe session. Disconnect it before
// playing the answer so speaker audio can never submit another question.
async function listen(context: AudioContext, stream: MediaStream, signal: AbortSignal,
  partial: (text: string) => void, ready: () => void) {
  let finish!: (text: string | null) => void;
  const transcript = new Promise<string | null>(resolve => { finish = resolve; });
  const recognizer = await startScribe({
    context, stream, sampleRate: 16000, automaticCommit: true,
    handlers: {
      onPartial: text => { if (!signal.aborted) partial(text); },
      onCommitted: finish,
      onError: () => finish(''),
    },
  });
  const cancel = () => finish('');
  signal.addEventListener('abort', cancel);
  // Stop unattended microphones before the provider's one-minute session expires.
  const timer = window.setTimeout(() => finish(null), 55000);
  try {
    signal.throwIfAborted();
    ready();
    const res = await fetch('/api/ai-coach/voice', {
      ...jsonInit('POST', { speaker: 'raceCoach', dictate: true, conversation: true }), signal,
    });
    if (!res.ok) throw new Error('Dictation unavailable');
    recognizer.connect((await res.json()).url);
    return await transcript;
  } finally {
    window.clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
    recognizer.abort();
  }
}

async function speak(context: AudioContext, id: number, signal: AbortSignal, playing: () => void) {
  for (let part = 0; ; part++) {
    const res = await fetch('/api/ai-coach/voice', {
      ...jsonInit('POST', { speaker: 'raceCoach', id, part }), signal,
    });
    if (!res.ok) throw new Error('Speech unavailable');
    const buffer = await context.decodeAudioData(await res.arrayBuffer());
    signal.throwIfAborted();
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    const stop = () => source.stop();
    signal.addEventListener('abort', stop);
    try {
      playing();
      await new Promise<void>(resolve => {
        source.onended = () => resolve();
        source.start();
      });
    } finally {
      signal.removeEventListener('abort', stop);
      source.disconnect();
    }
    if (signal.aborted || res.headers.get('X-More-Audio') !== 'true') return;
  }
}

export default function CoachConversation({ disabled, onExchange, children }: {
  disabled: boolean;
  onExchange: (exchange: CoachExchange) => void;
  children: ReactNode;
}) {
  const { t } = useLanguage();
  const words = t.coachChat;
  const radio = t.liveRadio;
  const [status, setStatus] = useState('');
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const current = useRef<AbortController | null>(null);
  const playback = useRef<AbortController | null>(null);

  useEffect(() => {
    const end = () => current.current?.abort();
    window.addEventListener('coach-audio-stop', end);
    window.addEventListener('pagehide', end);
    return () => {
      window.removeEventListener('coach-audio-stop', end);
      window.removeEventListener('pagehide', end);
      end();
    };
  }, []);

  async function start() {
    window.dispatchEvent(new Event('coach-audio-stop'));
    const session = new AbortController();
    current.current = session;
    const { signal } = session;
    let stream: MediaStream | undefined;
    let context: AudioContext | undefined;
    let failure = words.micError;
    setError('');
    setStatus(radio.states.connecting);
    signal.addEventListener('abort', () => {
      playback.current?.abort();
      playback.current = null;
      closeMicrophone(stream);
      if (context && context.state !== 'closed') void context.close();
      current.current = null;
      setStatus('');
      setDraft('');
    }, { once: true });
    try {
      context = new AudioContext();
      await context.resume();
      signal.throwIfAborted();
      stream = await openMicrophone();
      if (signal.aborted) return closeMicrophone(stream);
      const [track] = stream.getAudioTracks();
      track.onended = () => session.abort();
      while (!signal.aborted) {
        failure = words.micError;
        track.enabled = true;
        setDraft('');
        setStatus(radio.states.connecting);
        const question = await listen(context, stream, signal, setDraft, () => setStatus(radio.states.listening));
        signal.throwIfAborted();
        track.enabled = false;
        if (question === null) return session.abort();
        if (!question || question.length > 1000) break;
        setDraft(question);
        setStatus(radio.states.processing);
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
        try {
          await speak(context, res.data.id, reply.signal, () => setStatus(words.speaking));
        } catch (err) {
          if (!reply.signal.aborted) throw err;
        }
        if (playback.current === reply) playback.current = null;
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

  return (
    <>
      <div className="flex flex-wrap items-center gap-3 pt-4 text-sm font-semibold">
        <button type="button" disabled={disabled} onClick={() => status ? current.current?.abort() : void start()}
          className="inline-flex items-center gap-2 rounded-md bg-primary px-4 py-2 text-primary-foreground hover:bg-primary-strong disabled:opacity-60">
          {status ? <PhoneOff className="size-4" aria-hidden /> : <Mic className="size-4" aria-hidden />}
          {status ? words.endTalk : words.talk}
        </button>
        <span role="status">{status}</span>
        {status === words.speaking && <button type="button" onClick={() => playback.current?.abort()}
          className="rounded-md border border-border px-3 py-2 hover:bg-secondary">{radio.controls.interrupt}</button>}
      </div>
      <p className="mt-2 text-xs text-muted-foreground">{words.talkNotice}</p>
      {error && <p role="alert" className="mt-3 text-sm text-tele-warn">{error}</p>}
      {status ? <p className="mt-4 wrap-anywhere">{draft}</p> : children}
    </>
  );
}
