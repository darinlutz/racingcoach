'use client';

import { useState } from 'react';
import { MailCheck } from 'lucide-react';
import Button from '@/components/Button';
import { useLanguage } from '@/components/LanguageProvider';
import { fmt } from '@/lib/i18n/languages';

// After Create an Account, and on the Account page while the address isn't confirmed (src/lib/emailVerification.ts):
// AI coaching, the telemetry collector's upload key and membership plans wait for it. Not on every signed-in page.
// Resend Link emails a new link (POST /api/auth/verify-email, a few an hour). With `verified`, the address was just
// confirmed: it says so once. `embedded` is the signup card; otherwise a full-width bar.
export default function EmailVerificationNotice({
  email,
  verified = false,
  embedded = false,
}: {
  email: string;
  verified?: boolean;
  embedded?: boolean;
}) {
  const { t } = useLanguage();
  const v = t.emailVerification;
  const [state, setState] = useState<'idle' | 'sending' | 'sent'>('idle');
  const [error, setError] = useState('');

  const shell = embedded ? 'rounded-lg border border-border bg-card' : 'border-b border-border bg-card';
  const inner = embedded ? 'p-4' : 'site-container py-3';

  if (verified) {
    return (
      <section role="status" className={shell}>
        <p className={`${inner} flex items-center gap-2 text-sm`}>
          <MailCheck className="w-4 h-4 text-primary shrink-0" aria-hidden />
          {v.verified}
        </p>
      </section>
    );
  }

  const resend = async () => {
    setState('sending');
    setError('');
    try {
      const response = await fetch('/api/auth/verify-email', { method: 'POST' });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(body.error || v.sendFailed);
        setState('idle');
        return;
      }
      setState('sent');
    } catch {
      setError(v.sendFailed);
      setState('idle');
    }
  };

  return (
    <section role="region" aria-label={v.emailHeading} className={shell}>
      <div className={`${inner} flex flex-col gap-2 md:flex-row md:items-center md:gap-6`}>
        <p className="flex-1 min-w-0 flex items-start gap-2 text-sm">
          <MailCheck className="w-4 h-4 mt-0.5 text-primary shrink-0" aria-hidden />
          <span>
            {fmt(v.notice, { email })}
            {state === 'sent' && <span className="block mt-1 text-muted-foreground">{v.sent}</span>}
            {error && <span role="alert" className="block mt-1 text-primary">{error}</span>}
          </span>
        </p>
        <Button
          variant="racing"
          size="sm"
          onClick={resend}
          disabled={state !== 'idle'}
          className="self-start md:self-center"
          data-track="resend-verification"
        >
          {state === 'sending' ? v.resending : v.resend}
        </Button>
      </div>
    </section>
  );
}
