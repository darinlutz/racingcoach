'use client';

import { Mic, Send, Square } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useLanguage } from './LanguageProvider';
import ThinkingProgress from './ThinkingProgress';
import { closeMicrophone, openMicrophone, startScribe, type ScribeRecognizer } from '@/lib/scribeRecognizer';
import { jsonInit } from '@/lib/setupClient';

export default function CoachQuestion({ question, setQuestion, ask, asking, disabled, engineer, canSpeak = true }: {
  question: string;
  setQuestion: (text: string) => void;
  ask: () => Promise<void>;
  asking: boolean;
  disabled?: boolean;
  engineer?: boolean;
  canSpeak?: boolean;
}) {
  const { t } = useLanguage();
  const words = t.coachChat;
  const labels = engineer ? t.setups.engineer : words;
  const [phase, setPhase] = useState<'idle' | 'listening' | 'finishing'>('idle');
  const [error, setError] = useState(false);
  const current = useRef<{ stop: () => void; cancel: () => void } | null>(null);
  useEffect(() => () => current.current?.cancel(), []);

  async function speak() {
    if (current.current) return current.current.stop();
    window.dispatchEvent(new Event('coach-audio-stop'));
    setError(false);
    setPhase('listening');
    let context: AudioContext | undefined;
    let stream: MediaStream | undefined;
    let recognizer: ScribeRecognizer | undefined;
    let committed = question.trimEnd();
    const controller = new AbortController();
    const timer = window.setTimeout(stop, 50000);
    const session = { stop, cancel };
    current.current = session;
    window.addEventListener('coach-audio-stop', stop);
    function cancel() {
      window.removeEventListener('coach-audio-stop', stop);
      window.clearTimeout(timer);
      controller.abort();
      recognizer?.abort();
      closeMicrophone(stream);
      if (context && context.state !== 'closed') void context.close();
      if (current.current === session) current.current = null;
    }
    function fail() {
      if (current.current !== session) return;
      cancel();
      setError(true);
      setPhase('idle');
    }
    async function stop() {
      window.removeEventListener('coach-audio-stop', stop);
      setPhase('finishing');
      const finished = recognizer?.finish();
      closeMicrophone(stream);
      await finished;
      if (current.current !== session) return;
      cancel();
      setPhase('idle');
    }
    const append = (text: string) => [committed, text].filter(Boolean).join(' ').slice(0, 1000);
    try {
      context = new AudioContext();
      stream = await openMicrophone();
      if (controller.signal.aborted) return closeMicrophone(stream);
      recognizer = await startScribe({
        context, stream, sampleRate: 16000,
        handlers: {
          onError: fail,
          onPartial(text) { if (!controller.signal.aborted) setQuestion(append(text)); },
          onCommitted(text) {
            committed = append(text);
            if (!controller.signal.aborted) setQuestion(committed);
          },
        },
      });
      if (controller.signal.aborted) return recognizer.abort();
      const res = await fetch('/api/ai-coach/voice', {
        ...jsonInit('POST', { speaker: engineer ? 'setupEngineer' : 'raceCoach', dictate: true }),
        signal: controller.signal,
      });
      if (!res.ok) return fail();
      recognizer.connect((await res.json()).url);
    } catch {
      fail();
    }
  }

  const listening = phase !== 'idle';
  const blocked = disabled || asking || listening;
  return (
    <div className="space-y-3">
      <label className="mt-4 block text-sm">
        <span className="font-semibold text-foreground">{labels.question}</span>
        <textarea value={question} readOnly={listening || asking} maxLength={1000} placeholder={labels.placeholder}
          onChange={ev => setQuestion(ev.target.value)}
          onKeyDown={ev => {
            if (!blocked && ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) {
              ev.preventDefault();
              void ask();
            }
          }}
          className="mt-2 min-h-28 w-full rounded-md border border-border bg-background px-3 py-2 text-foreground focus:border-primary" />
      </label>
      <div className="flex flex-wrap items-center gap-3 text-sm font-semibold">
        <button type="button" disabled={blocked} onClick={() => void ask()}
          className="inline-flex items-center gap-2 rounded-md bg-primary px-4 py-2 text-primary-foreground hover:bg-primary-strong disabled:opacity-60">
          <Send className="size-4" aria-hidden />{asking ? t.setups.engineer.asking : labels.ask}
        </button>
        {canSpeak && <button type="button" disabled={asking || phase === 'finishing'} onClick={() => void speak()} aria-pressed={listening}
          className="inline-flex items-center gap-2 rounded-md border border-border px-4 py-2 hover:bg-secondary aria-pressed:text-primary">
          {listening ? <Square className="size-4" aria-hidden /> : <Mic className="size-4" aria-hidden />}
          {listening ? words.listening : words.speak}
        </button>}
      </div>
      {canSpeak && <p className="text-xs text-muted-foreground">{words.notice}</p>}
      {error && <p role="alert" className="text-sm text-tele-warn">{words.micError}</p>}
      {asking && <ThinkingProgress active expectedMs={15000} />}
    </div>
  );
}
