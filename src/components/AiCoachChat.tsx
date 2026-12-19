'use client';

import { useState } from 'react';
import type { CoachExchange } from '@/lib/aiCoach';
import { jsonInit, setupsRequest } from '@/lib/setupClient';
import CoachConversation from './CoachConversation';
import CoachPlayback from './CoachPlayback';
import CoachQuestion from './CoachQuestion';
import { useLanguage } from './LanguageProvider';

export default function AiCoachChat({ history }: { history: CoachExchange[] }) {
  const { t } = useLanguage();
  const [exchanges, setExchanges] = useState(history);
  const [question, setQuestion] = useState('');
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState('');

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

  return (
    <div className="max-w-4xl space-y-5">
      <div className="rounded-xl bg-card px-6 pb-6 pt-2">
        <CoachConversation disabled={asking} onExchange={exchange => {
          setError('');
          setExchanges(previous => [exchange, ...previous]);
        }}>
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
}
