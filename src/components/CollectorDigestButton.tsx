'use client';

import { useState } from 'react';
import type { Dictionary } from '@/lib/i18n/dictionaries/en';
import { fmt } from '@/lib/i18n/languages';

// The Monitoring section's Send now for the daily Collector Status email (POST /api/admin/collector-digest)
export default function CollectorDigestButton({ t }: { t: Dictionary['admin'] }) {
  const [state, setState] = useState<{ busy: boolean; message: string | null }>({ busy: false, message: null });
  const send = async () => {
    setState({ busy: true, message: null });
    try {
      const response = await fetch('/api/admin/collector-digest', { method: 'POST' });
      const body = await response.json().catch(() => ({}));
      setState({ busy: false, message: response.ok && body.status ? fmt(t.monitorDigestSent, { status: body.status }) : t.monitorDigestFailed });
    } catch {
      setState({ busy: false, message: t.monitorDigestFailed });
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-3">
      <button
        type="button"
        onClick={send}
        disabled={state.busy}
        className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-50"
      >
        {state.busy ? t.monitorDigestSending : t.monitorDigestSend}
      </button>
      {state.message && (
        <p className="text-sm text-muted-foreground" role="status">
          {state.message}
        </p>
      )}
    </div>
  );
}
