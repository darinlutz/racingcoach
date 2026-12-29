'use client';

import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { AvatarSession } from '@/lib/avatars/avatarSession';
import type { AvatarCharacter } from '@/lib/avatars/rules';
import type { AvatarLink } from '@/lib/avatars/view';

export type AvatarControls = {
  link: AvatarLink;
  refusal: string | null;
  video: RefObject<HTMLVideoElement | null>;
  audio: RefObject<HTMLAudioElement | null>;
  // The running session, for the conversation to speak through; null when there's none
  session: () => AvatarSession | null;
  start: () => void;
  stop: (reason: 'user' | 'disabled' | 'conversationEnded' | 'reconnect') => void;
};

// A character's session for a page's life: nothing starts by itself, and it ends when the page or component goes
export function useAvatar(character: AvatarCharacter): AvatarControls {
  const video = useRef<HTMLVideoElement>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const current = useRef<AvatarSession | null>(null);
  const [view, setView] = useState<{ link: AvatarLink; refusal: string | null }>({ link: 'off', refusal: null });

  useEffect(() => {
    const close = () => current.current?.stop('pageClosed');
    window.addEventListener('pagehide', close);
    return () => {
      window.removeEventListener('pagehide', close);
      close();
      current.current = null;
    };
  }, []);

  const start = useCallback(() => {
    if (!video.current || !audio.current) return;
    current.current ??= new AvatarSession({ video: video.current, audio: audio.current }, () => {
      const session = current.current;
      if (session) setView({ link: session.link, refusal: session.refusal });
    });
    void current.current.start(character);
  }, [character]);
  const stop = useCallback((reason: 'user' | 'disabled' | 'conversationEnded' | 'reconnect') => current.current?.stop(reason), []);
  const session = useCallback(() => current.current, []);
  return { ...view, video, audio, session, start, stop };
}
