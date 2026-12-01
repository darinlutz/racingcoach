'use client';

import { useState } from 'react';
import AnalysisAnswer from '@/components/AnalysisAnswer';
import { useLanguage } from '@/components/LanguageProvider';
import MembershipRequiredDialog from '@/components/MembershipRequiredDialog';
import { reportRateLimit } from '@/lib/rateLimitClient';

interface SpaceFactQueryProps {
  endpoint: string;
  queryLabel?: string;
  placeholder?: string;
}

// Racecar Analysis's question box. The route picks the models (the Admin page's AI Model Control and embedding
// model), so there's no model choice here; the answer is laid out like Debrief Coach's (AnalysisAnswer)
export default function SpaceFactQuery({
  endpoint,
  queryLabel,
  placeholder,
}: SpaceFactQueryProps) {
  const { t: dictionary } = useLanguage();
  const t = dictionary.qa;
  const [query, setQuery] = useState('');
  const [response, setResponse] = useState('');
  const [references, setReferences] = useState<string[]>([]);
  const [status, setStatus] = useState<'idle' | 'loading' | 'error'>('idle');
  const [message, setMessage] = useState('');
  // Set when the route refused the member (createRagRoute's notForBronze, not used by Racecar Analysis now): whether
  // to offer the Pricing page
  const [membershipRequired, setMembershipRequired] = useState<{ showPricing: boolean } | null>(null);

  const handleAsk = async () => {
    if (!query.trim()) return;

    setStatus('loading');
    setMessage('');

    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ query }),
      });

      const data = await res.json();
      reportRateLimit(res, data);

      if (res.status === 403 && data.code === 'membershipRequired') {
        setMembershipRequired({ showPricing: data.showPricing === true });
        setStatus('idle');
        return;
      }

      if (!res.ok) {
        throw new Error(data.error || t.failed);
      }

      setResponse(data.response);
      setReferences(data.references ?? []);
      setStatus('idle');
    } catch (error) {
      setStatus('error');
      setMessage(error instanceof Error ? error.message : t.failed);
    }
  };

  return (
    <div className="bg-secondary rounded-xl border border-border p-8">
      <MembershipRequiredDialog
        open={membershipRequired !== null}
        showPricing={membershipRequired?.showPricing ?? false}
        onClose={() => setMembershipRequired(null)}
      />
      <label htmlFor="space-fact-query" className="block text-sm font-medium text-foreground mb-2">
        {queryLabel ?? t.spaceLabel}
      </label>
      <textarea
        id="space-fact-query"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={placeholder ?? t.spacePlaceholder}
        rows={3}
        className="w-full px-4 py-3 bg-card border border-border rounded-lg text-foreground placeholder-muted-foreground focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary transition-colors resize-none"
      />

      <button
        type="button"
        onClick={handleAsk}
        disabled={status === 'loading' || !query.trim()}
        className="mt-4 w-full px-4 py-2 bg-gradient-to-r from-primary to-primary-strong text-white font-bold rounded-lg hover:shadow-lg hover:shadow-primary/40 transition-all disabled:opacity-50 disabled:cursor-not-allowed transform hover:scale-105 disabled:hover:scale-100"
      >
        {status === 'loading' ? (
          <span className="flex items-center justify-center gap-2">
            <span className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></span>
            {t.asking}
          </span>
        ) : (
          t.ask
        )}
      </button>

      {message && (
        <div className="mt-4 p-4 rounded-lg bg-primary/15 border border-primary/40 text-red-300">
          {message}
        </div>
      )}

      {response && (
        <div className="mt-6">
          <h3 className="text-sm font-medium text-foreground mb-2">{t.response}</h3>
          <AnalysisAnswer text={response} />
        </div>
      )}

      {references.length > 0 && (
        <div className="mt-6">
          <h3 className="text-sm font-medium text-foreground mb-2">{t.references}</h3>
          <ul className="space-y-2">
            {references.map((ref, index) => (
              <li
                key={index}
                className="p-3 rounded-lg bg-card border border-border text-foreground text-sm"
              >
                {ref}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
