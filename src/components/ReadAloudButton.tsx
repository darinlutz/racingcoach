'use client';

import { Loader2, Pause, Volume2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { useLanguage } from '@/components/LanguageProvider';
import { reportRateLimit } from '@/lib/rateLimitClient';

// Debrief Coach's and Lap Compare's read-aloud button, beside Run Debrief and Analyze Laps: the answer spoken in the
// user's coach voice (POST /api/read-aloud). The speaker icon starts it and turns into a pause icon while it speaks;
// pausing stops the voice and turns it back to the speaker, which carries on from where it stopped. The audio is
// fetched once per text, so pausing and carrying on costs nothing; a new answer starts again from the beginning.
type State = 'idle' | 'loading' | 'playing' | 'paused';

export default function ReadAloudButton({ text }: { text: string }) {
  const { t, fmt } = useLanguage();
  const [state, setState] = useState<State>('idle');
  const [error, setError] = useState('');
  const audio = useRef<HTMLAudioElement | null>(null);
  const url = useRef<string | null>(null);
  // The text the audio was made from; a request for an older text is dropped when it comes back
  const forText = useRef('');

  // Leaving the page stops the voice and lets its audio go. Pages give the button key={text}, so a new answer is a
  // new button, starting from the beginning
  useEffect(() => {
    const current = audio;
    const currentUrl = url;
    const currentText = forText;
    return () => {
      current.current?.pause();
      current.current = null;
      if (currentUrl.current) URL.revokeObjectURL(currentUrl.current);
      currentUrl.current = null;
      currentText.current = '';
    };
  }, []);

  const play = (element: HTMLAudioElement) => {
    element.play().then(
      () => setState('playing'),
      () => setState('paused')
    );
  };

  const press = async () => {
    setError('');
    if (state === 'playing') {
      audio.current?.pause();
      setState('paused');
      return;
    }
    if (audio.current) {
      play(audio.current);
      return;
    }
    const asked = text;
    forText.current = asked;
    setState('loading');
    try {
      const res = await fetch('/api/read-aloud', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: asked }),
      });
      if (!res.ok) {
        const data: unknown = await res.json().catch(() => null);
        reportRateLimit(res, data);
        const message = (data as { error?: unknown } | null)?.error;
        throw new Error(typeof message === 'string' && message ? message : t.common.unknownError);
      }
      const blob = await res.blob();
      if (forText.current !== asked) return;
      url.current = URL.createObjectURL(blob);
      const element = new Audio(url.current);
      // At the end it goes back to the start, so the next press reads it again
      element.addEventListener('ended', () => {
        element.currentTime = 0;
        setState('idle');
      });
      audio.current = element;
      play(element);
    } catch (err) {
      if (forText.current !== asked) return;
      setState('idle');
      setError(fmt(t.common.readAloudFailed, { error: err instanceof Error ? err.message : t.common.unknownError }));
    }
  };

  const label =
    state === 'playing' ? t.common.readAloudPause : state === 'loading' ? t.common.readAloudLoading : state === 'paused' ? t.common.readAloudResume : t.common.readAloud;
  return (
    <span className="inline-flex items-center gap-2">
      <button
        type="button"
        onClick={() => void press()}
        disabled={!text.trim() || state === 'loading'}
        aria-label={label}
        title={label}
        aria-pressed={state === 'playing'}
        data-track="read-aloud"
        className="inline-flex h-12 w-12 items-center justify-center rounded-lg border border-border bg-card text-foreground transition-colors hover:border-primary hover:text-primary disabled:cursor-not-allowed disabled:opacity-50"
      >
        {state === 'loading' ? (
          <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
        ) : state === 'playing' ? (
          <Pause className="h-5 w-5" aria-hidden />
        ) : (
          <Volume2 className="h-5 w-5" aria-hidden />
        )}
      </button>
      {error && (
        <span role="alert" className="text-sm text-primary">
          {error}
        </span>
      )}
    </span>
  );
}
