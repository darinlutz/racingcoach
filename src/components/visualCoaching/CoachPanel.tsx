'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Loader2, Mic, Radio, Send } from 'lucide-react';
import { useLanguage } from '@/components/LanguageProvider';
import { AUDIO_PRIORITY, audioComms } from '@/lib/audioComms';
import { BrowserMicRecorder, MAX_TALK_MS, MicBlockedError } from '@/lib/browserMicRecorder';
import { MAX_MESSAGE_LENGTH } from '@/lib/visualCoaching/commands';

export type CoachTurn = { id: number; who: 'you' | 'coach'; text: string; radio: boolean };

const noSubscription = () => () => {};
const REPLY_ID = 'visualCoachingCoach';

// Ask the Coach (docs/visual-coaching.md, Phase 5): the driver types or says a question or request about the lesson
// ("where am I losing the most time?", "slow it down", "show me only the expert"). The page (VisualCoaching.tsx) sends
// it to POST /api/visual-coaching/coach and runs the commands that come back; this panel shows the conversation, plays
// the Coach's spoken reply (one at a time, at the coaching level of the page's voices) and records Hold to talk.
export default function CoachPanel({
  turns,
  busy,
  paused,
  aiEnabled,
  onAsk,
  replyAudio,
  onReplyDone,
}: {
  turns: CoachTurn[];
  busy: boolean;
  // The lesson was paused for the last question (it carries on when the driver asks)
  paused: boolean;
  aiEnabled: boolean;
  onAsk: (message: string) => void;
  // The Coach's spoken reply to play now (base64 MP3), and what to do once it has finished or failed
  replyAudio: string | null;
  onReplyDone: () => void;
}) {
  const { t } = useLanguage();
  const text = t.visualCoaching.coach;
  const [message, setMessage] = useState('');
  const [talk, setTalk] = useState<'idle' | 'starting' | 'recording' | 'sending'>('idle');
  const [micError, setMicError] = useState<string | null>(null);
  const canTalk = useSyncExternalStore(noSubscription, BrowserMicRecorder.supported, () => false);
  const recorder = useRef<BrowserMicRecorder | null>(null);
  const released = useRef(false);
  const maxTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const done = useRef(onReplyDone);
  useEffect(() => {
    done.current = onReplyDone;
  }, [onReplyDone]);

  // The reply's voice: under the Race Engineer like every coaching voice on the page (src/lib/audioComms.ts)
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const unfollow = audioComms.follow(audio, AUDIO_PRIORITY.coaching, 1);
    const onPlay = () => audioComms.activate(REPLY_ID, AUDIO_PRIORITY.coaching);
    const onEnd = () => {
      audioComms.deactivate(REPLY_ID);
      done.current();
    };
    audio.addEventListener('playing', onPlay);
    audio.addEventListener('ended', onEnd);
    audio.addEventListener('error', onEnd);
    return () => {
      unfollow();
      audioComms.deactivate(REPLY_ID);
      audio.removeEventListener('playing', onPlay);
      audio.removeEventListener('ended', onEnd);
      audio.removeEventListener('error', onEnd);
      audio.pause();
    };
  }, []);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !replyAudio) return;
    audio.src = `data:audio/mpeg;base64,${replyAudio}`;
    audio.play().catch(() => done.current());
  }, [replyAudio]);

  useEffect(() => {
    log.current?.scrollTo({ top: log.current.scrollHeight });
  }, [turns]);

  useEffect(
    () => () => {
      recorder.current?.cancel();
      if (maxTimer.current) clearTimeout(maxTimer.current);
    },
    []
  );

  const submit = (value: string) => {
    const trimmed = value.trim();
    if (!trimmed || busy) return;
    setMessage('');
    onAsk(trimmed.slice(0, MAX_MESSAGE_LENGTH));
  };

  const startTalking = async () => {
    if (talk !== 'idle' || busy) return;
    released.current = false;
    setMicError(null);
    setTalk('starting');
    const mic = (recorder.current ??= new BrowserMicRecorder());
    try {
      await mic.start();
    } catch (error) {
      setTalk('idle');
      setMicError(error instanceof MicBlockedError ? text.micBlocked : text.micUnavailable);
      return;
    }
    if (released.current) {
      mic.cancel();
      setTalk('idle');
      return;
    }
    setTalk('recording');
    maxTimer.current = setTimeout(() => void stopTalking(), MAX_TALK_MS);
  };

  const stopTalking = async () => {
    released.current = true;
    if (maxTimer.current) {
      clearTimeout(maxTimer.current);
      maxTimer.current = null;
    }
    const mic = recorder.current;
    if (!mic?.recording) return;
    setTalk('sending');
    try {
      const wav = await mic.stop();
      if (!wav) {
        setMicError(text.tooShort);
        return;
      }
      const response = await fetch('/api/visual-coaching/coach/voice', { method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: wav });
      const body = (await response.json().catch(() => ({}))) as { text?: string; error?: string };
      if (!response.ok || !body.text) {
        setMicError(body.error || text.heardNothing);
        return;
      }
      onAsk(body.text);
    } catch {
      setMicError(text.failed);
    } finally {
      setTalk('idle');
    }
  };

  return (
    <section className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4" aria-label={text.title} data-testid="coach-panel">
      <div>
        <h2 className="text-sm font-bold">{text.title}</h2>
        <p className="text-xs text-muted-foreground">{text.intro}</p>
      </div>
      {turns.length > 0 && (
        <div ref={log} className="flex max-h-56 flex-col gap-2 overflow-y-auto pr-1 text-sm" aria-live="polite" data-testid="coach-log">
          {turns.map((turn) => (
            <div key={turn.id} className={turn.who === 'you' ? 'self-end text-right' : 'self-start'}>
              <div className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                {turn.radio && <Radio className="h-3 w-3" aria-label={text.fromRadio} />}
                {turn.who === 'you' ? text.you : text.coach}
              </div>
              <p className={`mt-0.5 inline-block max-w-prose rounded-lg px-3 py-1.5 ${turn.who === 'you' ? 'bg-primary/15' : 'bg-secondary'}`} data-testid={turn.who === 'coach' ? 'coach-reply' : undefined}>
                {turn.text}
              </p>
            </div>
          ))}
        </div>
      )}
      {busy && (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground" role="status">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> {text.thinking}
        </p>
      )}
      {paused && !busy && <p className="text-xs text-amber-500" data-testid="coach-paused">{text.pausedForQuestion}</p>}
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          submit(message);
        }}
      >
        <input
          type="text"
          value={message}
          maxLength={MAX_MESSAGE_LENGTH}
          onChange={(event) => setMessage(event.target.value)}
          placeholder={text.placeholder}
          aria-label={text.title}
          className="min-w-0 flex-1 rounded-md border border-border bg-background px-3 py-2 text-sm"
          data-testid="coach-input"
          data-no-track
        />
        <button
          type="submit"
          disabled={busy || !message.trim()}
          className="inline-flex items-center gap-1.5 rounded-md bg-primary px-3 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-50"
          data-testid="coach-send"
        >
          <Send className="h-4 w-4" /> {text.send}
        </button>
        {aiEnabled && canTalk && (
          <button
            type="button"
            disabled={busy || talk === 'sending'}
            onPointerDown={() => void startTalking()}
            onPointerUp={() => void stopTalking()}
            onPointerLeave={() => talk !== 'idle' && void stopTalking()}
            onKeyDown={(event) => {
              if ((event.key === ' ' || event.key === 'Enter') && !event.repeat) {
                event.preventDefault();
                void startTalking();
              }
            }}
            onKeyUp={(event) => {
              if (event.key === ' ' || event.key === 'Enter') void stopTalking();
            }}
            className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-2 text-sm font-semibold ${talk === 'recording' ? 'border-red-500 bg-red-500/15 text-red-500' : 'border-border'}`}
            aria-pressed={talk === 'recording'}
          >
            {talk === 'sending' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Mic className="h-4 w-4" />}
            {talk === 'recording' ? text.listening : text.holdToTalk}
          </button>
        )}
      </form>
      <div className="flex flex-wrap gap-1.5">
        {text.examples.map((example) => (
          <button
            key={example}
            type="button"
            disabled={busy}
            onClick={() => submit(example)}
            className="rounded-full border border-border px-2.5 py-1 text-xs text-muted-foreground hover:text-foreground disabled:opacity-50"
          >
            {example}
          </button>
        ))}
      </div>
      {micError && <p className="text-xs text-red-500" role="alert">{micError}</p>}
      {!aiEnabled && <p className="text-xs text-muted-foreground">{text.aiOff}</p>}
      <audio ref={audioRef} preload="auto" className="hidden" aria-hidden />
    </section>
  );
}
