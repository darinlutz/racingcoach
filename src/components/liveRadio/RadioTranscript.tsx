'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Copy } from 'lucide-react';
import type { LiveRadioText } from '@/lib/i18n/dictionaries/liveRadioText';
import { filterTranscript, type TranscriptEntry } from '@/lib/liveRadio/radioClient';

// The Live Radio tab's radio log: everything said, newest at the bottom, with when, who, the lap and corner it was
// said on, how fast the engineer answered and the data it used. Searched, filtered by speaker and copied as text.
// Kept in this browser tab only.
export default function RadioTranscript({ text, entries }: { text: LiveRadioText; entries: TranscriptEntry[] }) {
  const t = text.transcript;
  const [speaker, setSpeaker] = useState<'all' | 'driver' | 'engineer'>('all');
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState<number | null>(null);
  const [copied, setCopied] = useState(false);
  const list = useMemo(() => filterTranscript(entries, speaker, search), [entries, speaker, search]);
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => {
    end.current?.scrollIntoView({ block: 'nearest' });
  }, [list.length]);

  const who = (e: TranscriptEntry) => (e.speaker === 'driver' ? t.driver : e.speaker === 'engineer' ? t.engineer : t.system);
  const time = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

  const copy = async () => {
    const lines = list.map((e) => `[${time(e.at)}] ${who(e)}${e.lap !== null ? ` (${t.lap.replace('{lap}', String(e.lap))})` : ''}: ${e.text}`);
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // The clipboard isn't available here
    }
  };

  return (
    <section className="flex min-h-0 flex-col rounded-xl border border-border bg-card p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="mr-auto text-sm font-bold uppercase tracking-widest text-foreground">{t.title}</h3>
        <div className="flex overflow-hidden rounded-md border border-border text-xs">
          {(['all', 'driver', 'engineer'] as const).map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => setSpeaker(s)}
              className={`px-2.5 py-1 font-semibold ${speaker === s ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'}`}
            >
              {s === 'all' ? t.all : s === 'driver' ? t.driverOnly : t.engineerOnly}
            </button>
          ))}
        </div>
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={t.search}
          aria-label={t.search}
          data-no-track
          className="w-40 rounded-md border border-border bg-background px-2 py-1 text-sm text-foreground"
        />
        <button type="button" onClick={copy} className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-xs font-semibold text-muted-foreground hover:text-foreground">
          <Copy size={14} aria-hidden />
          {copied ? t.copied : t.copy}
        </button>
      </div>
      <div className="mt-3 max-h-[28rem] min-h-[12rem] flex-1 space-y-2 overflow-y-auto pr-1" data-no-track>
        {list.length === 0 && <p className="text-sm text-muted-foreground">{t.empty}</p>}
        {list.map((e) => (
          <div
            key={e.id}
            className={`rounded-lg border-l-4 px-3 py-2 text-sm ${
              e.speaker === 'engineer' ? 'border-sky-500 bg-sky-500/5' : e.speaker === 'driver' ? 'border-primary bg-primary/5' : 'border-border bg-background/40'
            }`}
          >
            <div className="flex flex-wrap items-center gap-x-2 text-[11px] uppercase tracking-wider text-muted-foreground">
              <span className="font-mono tabular-nums">{time(e.at)}</span>
              <span className="font-bold text-foreground">{who(e)}</span>
              {e.lap !== null && <span>{t.lap.replace('{lap}', String(e.lap))}</span>}
              {e.corner && <span>{e.corner}</span>}
              {e.speaker === 'driver' && e.source === 'collector' && <span>{t.sourceCollector}</span>}
              {e.latencyMs !== null && <span className="font-mono">{t.latency.replace('{ms}', String(e.latencyMs))}</span>}
              {e.speaker === 'engineer' && (
                <span>
                  {t.source}: {e.source === 'proactive' ? t.sourceProactive : e.source === 'live' ? t.sourceLive : t.sourceContext}
                </span>
              )}
            </div>
            <p className="mt-1 whitespace-pre-wrap text-foreground">{e.text}</p>
            {e.tools.length > 0 && (
              <div className="mt-1 text-xs text-muted-foreground">
                <span>
                  {t.tools}: {e.tools.map((tool) => tool.name).join(', ')}
                </span>{' '}
                {e.tools.some((tool) => tool.data !== undefined) && (
                  <button type="button" onClick={() => setOpen(open === e.id ? null : e.id)} className="font-semibold text-primary hover:underline">
                    {open === e.id ? t.hideDetails : t.details}
                  </button>
                )}
                {open === e.id && (
                  <pre className="mt-1 max-h-60 overflow-auto rounded bg-background p-2 text-[11px]">
                    {JSON.stringify(
                      e.tools.map((tool) => tool.data),
                      null,
                      2
                    )}
                  </pre>
                )}
              </div>
            )}
          </div>
        ))}
        <div ref={end} />
      </div>
      <p className="mt-2 text-xs text-muted-foreground">{t.sessionOnly}</p>
    </section>
  );
}
