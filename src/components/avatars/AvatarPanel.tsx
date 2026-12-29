'use client';

import { ChevronDown, ChevronUp, Maximize2, Mic, MicOff, Minimize2, RefreshCw, Volume2, VolumeX } from 'lucide-react';
import Image from 'next/image';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { avatarNotice, conversationState, linkState, type AvatarLink, type AvatarState, type CoachTurn } from '@/lib/avatars/view';
import type { CoachAudio } from '../useCoachConversation';
import { useLanguage } from '../LanguageProvider';

// A live character beside its conversation (docs/ai-avatars.md): the video when it's live, else its portrait, with the
// connection and the conversation's state from what's really happening (view.ts). Nothing here starts a session but
// the driver's own press.

const TONE: Record<AvatarState, string> = {
  disconnected: 'bg-muted-foreground',
  connecting: 'bg-amber-400',
  ready: 'bg-emerald-400',
  listening: 'bg-emerald-400',
  thinking: 'bg-sky-400',
  speaking: 'bg-primary',
  interrupted: 'bg-amber-400',
  muted: 'bg-muted-foreground',
  reconnecting: 'bg-amber-400',
  error: 'bg-red-500',
};
const MOVING: AvatarState[] = ['connecting', 'reconnecting', 'thinking', 'speaking', 'listening'];

function StateDot({ state }: { state: AvatarState }) {
  return <span aria-hidden className={`size-2 shrink-0 rounded-full ${TONE[state]} ${MOVING.includes(state) ? 'motion-safe:animate-pulse' : ''}`} />;
}

const control =
  'inline-flex size-10 items-center justify-center rounded-md border border-border bg-background/60 text-foreground transition-colors hover:border-primary hover:text-primary focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-40 disabled:hover:border-border disabled:hover:text-foreground';

export default function AvatarPanel({ name, portrait, link, refusal, videoRef, audioRef, onReconnect, enabled, onEnabled, turn, micMuted, onMic, audio, onAudio }: {
  name: string;
  portrait: string;
  link: AvatarLink;
  refusal: string | null;
  videoRef: RefObject<HTMLVideoElement | null>;
  audioRef: RefObject<HTMLAudioElement | null>;
  onReconnect: () => void;
  enabled: boolean;
  onEnabled: (enabled: boolean) => void;
  turn: CoachTurn;
  micMuted: boolean;
  onMic: () => void;
  audio: CoachAudio;
  onAudio: (audio: CoachAudio) => void;
}) {
  const { t } = useLanguage();
  const words = t.avatars;
  const panel = useRef<HTMLElement>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const talking = turn !== 'off';
  const connection = linkState(link);
  const speech = conversationState(turn, micMuted);
  const notice = avatarNotice(link, refusal);
  const live = link === 'live' || link === 'reconnecting';

  useEffect(() => {
    const changed = () => setExpanded(document.fullscreenElement === panel.current);
    document.addEventListener('fullscreenchange', changed);
    return () => document.removeEventListener('fullscreenchange', changed);
  }, []);

  function expand() {
    if (document.fullscreenElement) void document.exitFullscreen();
    // iPhones have no fullscreen for a page's own element: the panel stays as it is
    else void panel.current?.requestFullscreen?.().catch(() => undefined);
  }

  return (
    <section
      ref={panel}
      aria-label={name}
      data-testid="avatar-panel"
      className={`flex flex-col overflow-hidden border border-border bg-card shadow-lg ${expanded ? 'h-full' : 'rounded-xl'}`}
    >
      <header className="flex items-center gap-3 border-b border-border border-t-2 border-t-primary px-4 py-3">
        <h2 className="font-display text-lg font-bold uppercase tracking-wide">{name}</h2>
        <span data-testid="avatar-connection" data-state={connection} className="ml-auto inline-flex items-center gap-2 text-xs font-semibold text-muted-foreground">
          <StateDot state={connection} />
          {connection === 'ready' ? words.connected : words.states[connection]}
        </span>
        <button
          type="button"
          onClick={() => setCollapsed(!collapsed)}
          aria-expanded={!collapsed}
          className="rounded-md p-1 text-muted-foreground hover:text-foreground lg:hidden"
        >
          {collapsed ? <ChevronDown className="size-5" aria-hidden /> : <ChevronUp className="size-5" aria-hidden />}
          <span className="sr-only">{collapsed ? words.showPanel : words.hidePanel}</span>
        </button>
      </header>

      <div className={`${collapsed && !expanded ? 'hidden lg:flex' : 'flex'} min-h-0 flex-1 flex-col`}>
        <div className={`relative overflow-hidden bg-black ${expanded ? 'min-h-0 flex-1' : 'aspect-[17/11]'}`}>
          {/* Framed as the live video is, so it doesn't jump when that takes over */}
          <Image src={portrait} alt="" fill loading="eager" sizes="(min-width: 1024px) 80vw, 100vw" className={`origin-[50%_12%] scale-[1.8] object-cover transition-opacity duration-500 ${enabled ? '' : 'grayscale'} ${live ? 'opacity-0' : 'opacity-70'}`} />
          <video
            ref={videoRef}
            playsInline
            muted
            aria-label={name}
            className={`absolute inset-0 size-full transition-opacity duration-500 ${expanded ? 'object-contain' : 'object-cover'} ${live ? 'opacity-100' : 'opacity-0'}`}
          />
          <audio ref={audioRef} />
          <div className="absolute inset-x-0 bottom-0 flex items-end bg-gradient-to-t from-black/80 to-transparent p-3 pt-10">
            <span
              data-testid="avatar-state"
              data-state={speech}
              role="status"
              className="inline-flex items-center gap-2 rounded bg-black/60 px-2.5 py-1 font-mono text-xs font-semibold uppercase tracking-widest text-white"
            >
              <StateDot state={speech} />
              {words.states[speech]}
            </span>
          </div>
        </div>

        {notice && enabled && (
          <p role="alert" data-testid="avatar-notice" className="border-b border-border bg-secondary px-4 py-2 text-sm">
            {words.notices[notice]}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-2 p-3">
          <button type="button" onClick={onMic} disabled={!talking} aria-pressed={micMuted} title={micMuted ? words.unmuteMic : words.muteMic} aria-label={micMuted ? words.unmuteMic : words.muteMic} className={control}>
            {micMuted ? <MicOff className="size-5" aria-hidden /> : <Mic className="size-5" aria-hidden />}
          </button>
          <button type="button" onClick={() => onAudio({ ...audio, muted: !audio.muted })} aria-pressed={audio.muted} title={audio.muted ? words.soundOn : words.soundOff} aria-label={audio.muted ? words.soundOn : words.soundOff} className={control}>
            {audio.muted ? <VolumeX className="size-5" aria-hidden /> : <Volume2 className="size-5" aria-hidden />}
          </button>
          <input
            type="range" min={0} max={100} step={5} value={audio.muted ? 0 : Math.round(audio.volume * 100)}
            onChange={(e) => onAudio({ volume: Number(e.target.value) / 100, muted: Number(e.target.value) === 0 })}
            aria-label={words.volume}
            className="h-10 w-24 accent-primary"
          />
          <button type="button" onClick={expand} title={expanded ? words.exitFullscreen : words.fullscreen} aria-label={expanded ? words.exitFullscreen : words.fullscreen} className={`${control} ml-auto`}>
            {expanded ? <Minimize2 className="size-5" aria-hidden /> : <Maximize2 className="size-5" aria-hidden />}
          </button>
          {talking && enabled && (connection === 'error' || connection === 'disconnected') && (
            <button type="button" onClick={onReconnect} className="inline-flex h-10 items-center gap-2 rounded-md bg-primary px-3 text-sm font-semibold text-primary-foreground hover:bg-primary-strong">
              <RefreshCw className="size-4" aria-hidden />
              {words.reconnect}
            </button>
          )}
        </div>

        <label className="flex cursor-pointer items-start gap-3 border-t border-border px-4 py-3 text-sm">
          <input type="checkbox" role="switch" checked={enabled} onChange={(e) => onEnabled(e.target.checked)} className="mt-1 size-4 accent-primary" />
          <span>
            <span className="font-semibold">{words.enable}</span>
            <span className="block text-xs text-muted-foreground">{enabled ? words.enableHint : words.disabledHint}</span>
          </span>
        </label>
      </div>
    </section>
  );
}
