'use client';

import { useCallback, useEffect, useState } from 'react';
import { useLanguage } from '@/components/LanguageProvider';
import { api, Badge, errorText, inputClass, Panel, secondaryButton } from './shared';

// Provider Settings (docs/expert-references.md): each telemetry provider, its imports on or off, and its channel
// registry, where an Admin raises (or lowers) a channel's validation status once it has been checked against known data,
// with a note of the evidence. The code's own status is shown beside it, and a revalidation applies the change.

type Channel = {
  providerChannel: string;
  canonical: string;
  group: string;
  kind: 'continuous' | 'discrete' | 'boolean';
  dataType: string;
  sourceUnit: string;
  normalizedUnit: string;
  conversion: string;
  registryValidation: 'validated' | 'observed' | 'unverified';
  validation: 'validated' | 'observed' | 'unverified';
  description: string;
  evidence: string;
  notes: string | null;
};
type Provider = { id: string; displayName: string; enabled: boolean; decoderVersion: string; importMethods: string[]; channels: Channel[] };

export default function ProviderSettings() {
  const { t: dictionary, fmt } = useLanguage();
  const t = dictionary.expertReferences;
  const tp = t.providers;
  const [providers, setProviders] = useState<Provider[] | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    const result = await api<{ providers: Provider[] }>('/api/admin/expert-references/providers');
    if (result.ok) setProviders(result.data.providers);
    else setMessage({ ok: false, text: errorText(t, fmt, result) });
  }, [t, fmt]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loads once when the tab opens
    void load();
  }, [load]);

  const update = async (body: Record<string, unknown>) => {
    const result = await api<{ provider: Provider }>('/api/admin/expert-references/providers', { method: 'PUT', json: body });
    if (result.ok) {
      setProviders((list) => list?.map((p) => (p.id === result.data.provider.id ? result.data.provider : p)) ?? null);
      setMessage({ ok: true, text: tp.saved });
    } else setMessage({ ok: false, text: errorText(t, fmt, result) });
  };

  if (!providers) return message ? <p className="text-sm text-red-600">{message.text}</p> : <p className="text-sm text-muted-foreground">{t.loading}</p>;
  return (
    <div className="space-y-4">
      {message && <div className={`rounded-lg border px-3 py-2 text-sm ${message.ok ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700' : 'border-red-500/40 bg-red-500/10 text-red-600'}`}>{message.text}</div>}
      {providers.map((p) => (
        <Panel
          key={p.id}
          title={p.displayName}
          actions={
            <div className="flex items-center gap-3">
              <span className="text-xs text-muted-foreground">{fmt(tp.decoder, { version: p.decoderVersion })}</span>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={p.enabled} onChange={(e) => update({ providerId: p.id, enabled: e.target.checked })} />
                {p.enabled ? tp.enabled : tp.disabled}
              </label>
            </div>
          }
        >
          <p className="mb-1 text-sm text-muted-foreground">
            {tp.methods}: {p.importMethods.map((m) => t.history.methods[m as keyof typeof t.history.methods] ?? m).join(', ')}
          </p>
          <h4 className="mb-1 mt-4 text-sm font-semibold text-foreground">{tp.channelsTitle}</h4>
          <p className="mb-3 text-sm text-muted-foreground">{tp.channelsHelp}</p>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[80rem] text-sm">
              <thead className="text-xs uppercase tracking-wider text-muted-foreground">
                <tr className="border-b border-border">
                  {[tp.columns.channel, tp.columns.canonical, tp.columns.type, tp.columns.source, tp.columns.normalized, tp.columns.conversion, tp.columns.status, tp.columns.registry, tp.columns.description, tp.columns.notes].map((h) => (
                    <th key={h} className="whitespace-nowrap px-2 py-2 text-left">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {p.channels.map((c) => {
                  const key = `${p.id}:${c.providerChannel}`;
                  return (
                    <tr key={key} className="border-b border-border/60 align-top">
                      <td className="px-2 py-2 font-mono">{c.providerChannel}</td>
                      <td className="px-2 py-2 font-mono">{c.canonical}</td>
                      <td className="px-2 py-2">{tp.kinds[c.kind]}</td>
                      <td className="px-2 py-2">{c.sourceUnit}</td>
                      <td className="px-2 py-2">{c.normalizedUnit}</td>
                      <td className="px-2 py-2 font-mono text-xs">{c.conversion}</td>
                      <td className="px-2 py-2">
                        <select
                          value={c.validation}
                          onChange={(e) => update({ providerId: p.id, channel: { providerChannel: c.providerChannel, validation: e.target.value } })}
                          className="rounded-md border border-border bg-background px-1.5 py-1 text-xs"
                        >
                          {(['validated', 'observed', 'unverified'] as const).map((s) => (
                            <option key={s} value={s}>
                              {t.channelStatus[s]}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="px-2 py-2">
                        <Badge kind={c.registryValidation}>{t.channelStatus[c.registryValidation]}</Badge>
                      </td>
                      <td className="max-w-md px-2 py-2 text-xs text-muted-foreground">
                        <div className="text-foreground">{c.description}</div>
                        {c.evidence && <div className="mt-0.5">{c.evidence}</div>}
                      </td>
                      <td className="px-2 py-2">
                        <div className="flex gap-1">
                          <input value={notes[key] ?? c.notes ?? ''} maxLength={2000} onChange={(e) => setNotes((n) => ({ ...n, [key]: e.target.value }))} className={`${inputClass} min-w-[12rem] py-1 text-xs`} />
                          {notes[key] !== undefined && notes[key] !== (c.notes ?? '') && (
                            <button type="button" className={secondaryButton} onClick={() => update({ providerId: p.id, channel: { providerChannel: c.providerChannel, notes: notes[key] || null } })}>
                              {t.save}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Panel>
      ))}
    </div>
  );
}
