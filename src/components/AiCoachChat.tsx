'use client';

import { useCallback, useState } from 'react';
import type { CoachExchange } from '@/lib/aiCoach';
import { jsonInit, setupsRequest } from '@/lib/setupClient';
import AvatarPanel from './avatars/AvatarPanel';
import { useAvatar } from './avatars/useAvatar';
import CoachConversation from './CoachConversation';
import CoachPlayback from './CoachPlayback';
import CoachQuestion from './CoachQuestion';
import { useLanguage } from './LanguageProvider';
import { useCoachConversation, type CoachAudio } from './useCoachConversation';

// The AI Coach page: the conversation and its history on the left, and the Coach's avatar on the right when the driver
// is offered it (docs/ai-avatars.md). The avatar only runs during a conversation, and the conversation never waits for it
export default function AiCoachChat({ history, avatarOffer }: { history: CoachExchange[]; avatarOffer: { enabled: boolean } | null }) {
  const { t } = useLanguage();
  const [exchanges, setExchanges] = useState(history);
  const [question, setQuestion] = useState('');
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState('');

  const [visual, setVisual] = useState(avatarOffer?.enabled ?? false);
  const [audio, setAudio] = useState<CoachAudio>({ volume: 1, muted: false });
  const { link, refusal, video, audio: avatarAudio, start: startAvatar, stop: stopAvatar, session } = useAvatar('raceCoach');
  const conversation = useCoachConversation({
    avatar: session,
    audio,
    onStart: useCallback(() => { if (visual) startAvatar(); }, [visual, startAvatar]),
    onEnd: useCallback(() => stopAvatar('conversationEnded'), [stopAvatar]),
    onExchange: (exchange) => {
      setError('');
      setExchanges(previous => [exchange, ...previous]);
    },
  });

  function chooseVisual(enabled: boolean) {
    setVisual(enabled);
    if (!enabled) stopAvatar('disabled');
    else if (conversation.turn !== 'off') startAvatar();
    // Kept with the account; a failed save only means the switch is as it was next time
    void setupsRequest('/api/avatars/preference', jsonInit('PUT', { enabled }));
  }

  async function ask() {
    if (!question.trim()) return setError(t.setups.errors.questionMissing);
    setAsking(true);
    setError('');
    const res = await setupsRequest<CoachExchange>('/api/ai-coach', jsonInit('POST', { question }));
    setAsking(false);
    if (!res.ok) return setError(res.error || t.coachChat.failed);
    setExchanges(previous => [res.data, ...previous]);
    setQuestion('');
  }

  const chat = (
    <div className={avatarOffer ? 'min-w-0 space-y-5' : 'max-w-4xl space-y-5'}>
      <div className="rounded-xl bg-card px-6 pb-6 pt-2">
        <CoachConversation disabled={asking} conversation={conversation}>
          <CoachQuestion canSpeak={false} question={question} setQuestion={setQuestion} ask={ask} asking={asking} />
          {error && <p role="alert" className="mt-3 text-sm text-tele-warn">{error}</p>}
        </CoachConversation>
      </div>
      <div className="space-y-4" aria-live="polite">
        {exchanges.map(({ id, question, answer }) => (
          <article key={id} className="space-y-4 rounded-xl bg-card p-6 wrap-anywhere">
            <h2 className="font-semibold">{question}</h2>
            <div className="border-l-2 border-primary pl-4">
              <h3 className="mb-2 text-sm font-bold text-primary-strong">{t.nav.aiCoach}</h3>
              <p className="whitespace-pre-wrap leading-relaxed">{answer}</p>
            </div>
            <CoachPlayback id={id} />
          </article>
        ))}
      </div>
    </div>
  );
  if (!avatarOffer) return chat;
  return (
    <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      {/* First on a small screen, on the right on a large one */}
      <aside className="lg:sticky lg:top-6 lg:order-2">
        <AvatarPanel
          name={t.avatars.characters.raceCoach}
          portrait="/assets/avatars/race-coach.webp"
          link={link}
          refusal={refusal}
          videoRef={video}
          audioRef={avatarAudio}
          onReconnect={startAvatar}
          enabled={visual}
          onEnabled={chooseVisual}
          turn={conversation.turn}
          micMuted={conversation.micMuted}
          onMic={conversation.toggleMic}
          audio={audio}
          onAudio={setAudio}
        />
      </aside>
      {chat}
    </div>
  );
}
