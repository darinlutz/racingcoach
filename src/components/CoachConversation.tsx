'use client';

import { Mic, MicOff, PhoneOff } from 'lucide-react';
import type { ReactNode } from 'react';
import { useLanguage } from './LanguageProvider';
import type { useCoachConversation } from './useCoachConversation';

// Talk to Coach's button, status and live transcript. The conversation itself is useCoachConversation.
export default function CoachConversation({ disabled, conversation, children }: {
  disabled: boolean;
  conversation: ReturnType<typeof useCoachConversation>;
  children: ReactNode;
}) {
  const { t } = useLanguage();
  const words = t.coachChat;
  const radio = t.liveRadio;
  const { turn, draft, error, micMuted } = conversation;
  const on = turn !== 'off';
  const status = {
    off: '',
    starting: radio.states.connecting,
    listening: micMuted ? radio.states.muted : radio.states.listening,
    thinking: radio.states.processing,
    speaking: words.speaking,
    interrupted: radio.states.interrupted,
  }[turn];
  const secondary = 'inline-flex items-center gap-2 rounded-md border border-border px-3 py-2 hover:bg-secondary';

  return (
    <>
      <div className="flex flex-wrap items-center gap-3 pt-4 text-sm font-semibold">
        <button type="button" disabled={disabled} onClick={on ? conversation.end : conversation.start}
          className="inline-flex items-center gap-2 rounded-md bg-primary px-4 py-2 text-primary-foreground hover:bg-primary-strong disabled:opacity-60">
          {on ? <PhoneOff className="size-4" aria-hidden /> : <Mic className="size-4" aria-hidden />}
          {on ? words.endTalk : words.talk}
        </button>
        {on && (
          <button type="button" onClick={conversation.toggleMic} aria-pressed={micMuted} className={secondary}>
            {micMuted ? <MicOff className="size-4" aria-hidden /> : <Mic className="size-4" aria-hidden />}
            {micMuted ? t.avatars.unmuteMic : t.avatars.muteMic}
          </button>
        )}
        <span role="status">{status}</span>
        {turn === 'speaking' && <button type="button" onClick={conversation.interrupt} className={secondary}>{radio.controls.interrupt}</button>}
      </div>
      <p className="mt-2 text-xs text-muted-foreground">{words.talkNotice}</p>
      {error && <p role="alert" className="mt-3 text-sm text-tele-warn">{error}</p>}
      {on ? <p className="mt-4 wrap-anywhere">{draft}</p> : children}
    </>
  );
}
