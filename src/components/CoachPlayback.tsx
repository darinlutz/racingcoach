'use client';

import { Pause, Volume2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useLanguage } from './LanguageProvider';
import { jsonInit } from '@/lib/setupClient';

export default function CoachPlayback({ id, engineer }: { id: number; engineer?: boolean }) {
  const { t } = useLanguage();
  const words = t.coachChat;
  const [state, setState] = useState<'idle' | 'loading' | 'playing' | 'paused' | 'error'>('idle');
  const current = useRef<{ audio: HTMLAudioElement; cancel: () => void } | null>(null);
  useEffect(() => {
    const stop = () => current.current?.cancel();
    window.addEventListener('coach-audio-stop', stop);
    return () => {
      window.removeEventListener('coach-audio-stop', stop);
      stop();
    };
  }, [id]);

  function toggle() {
    const active = current.current;
    if (active) {
      if (state === 'paused') {
        void active.audio.play().catch(() => {
          if (current.current === active) setState('paused');
        });
      } else if (state === 'playing') {
        active.audio.pause();
        setState('paused');
      } else active.cancel();
      return;
    }
    window.dispatchEvent(new Event('coach-audio-stop'));
    const audio = new Audio();
    const controller = new AbortController();
    let url = '';
    function cancel() {
      controller.abort();
      audio.pause();
      audio.onended = audio.onerror = audio.onplaying = null;
      URL.revokeObjectURL(url);
      current.current = null;
      setState('idle');
    }
    function fail() {
      if (controller.signal.aborted) return;
      cancel();
      setState('error');
    }
    current.current = { audio, cancel };
    audio.onerror = fail;
    audio.onplaying = () => setState('playing');
    async function play(part: number) {
      setState('loading');
      try {
        const res = await fetch('/api/ai-coach/voice', {
          ...jsonInit('POST', { speaker: engineer ? 'setupEngineer' : 'raceCoach', id, part }),
          signal: controller.signal,
        });
        if (!res.ok) return fail();
        const blob = await res.blob();
        if (controller.signal.aborted) return;
        URL.revokeObjectURL(url);
        url = URL.createObjectURL(blob);
        audio.src = url;
        audio.onended = res.headers.get('X-More-Audio') === 'true' ? () => void play(part + 1) : cancel;
        await audio.play();
      } catch (error) {
        if (error instanceof DOMException && error.name === 'NotAllowedError' && !controller.signal.aborted) setState('paused');
        else fail();
      }
    }
    void play(0);
  }

  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <button type="button" onClick={toggle} className="inline-flex items-center gap-2 rounded-md border border-border px-3 py-2 font-semibold hover:bg-secondary">
        {state === 'playing' ? <Pause className="size-4" aria-hidden /> : <Volume2 className="size-4" aria-hidden />}
        {state === 'playing' ? words.pause : state === 'paused' ? words.resume : state === 'loading' ? t.common.cancel : words.listen}
      </button>
      {state === 'error' && <span role="alert">{words.playError}</span>}
    </div>
  );
}
