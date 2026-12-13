'use client';

import { Check, Pencil, Radio, Trash2, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useConfirm } from '@/components/ConfirmProvider';
import { useLanguage } from '@/components/LanguageProvider';
import { fmt } from '@/lib/i18n/languages';
import { OWN_MEMORY_KINDS, OWN_MEMORY_LIMITS, type OwnMemoryKind, type OwnMemoryView, type OwnSuggestionView } from '@/lib/memory/myMemoriesRules';

// My Memories, inside the Account page's AI Memory card while it's on: the signed-in user's own memories, listed,
// added, changed and deleted through /api/account/ai-memory/memories. Shared memories aren't listed (they aren't
// about the user); the card says they exist. Above them, memories suggested from the driver's Driver Radio wait for
// Keep or Discard (/api/account/ai-memory/suggestions/[id]); nothing suggested is used until it's kept.
export default function MyMemories() {
  const { t, locale } = useLanguage();
  const m = t.aiMemory;
  const ask = useConfirm();
  const [memories, setMemories] = useState<OwnMemoryView[] | null>(null);
  const [suggestions, setSuggestions] = useState<OwnSuggestionView[]>([]);
  const [limit, setLimit] = useState<number>(OWN_MEMORY_LIMITS.perUser);
  const [content, setContent] = useState('');
  const [kind, setKind] = useState<OwnMemoryKind>('preference');
  const [editing, setEditing] = useState<{ id: string; content: string; kind: OwnMemoryKind; version: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);

  // The server's message, its {limit} and {max} already filled in
  const errorText = useCallback((data: { error?: unknown }) => (typeof data.error === 'string' ? data.error : m.memoryErrors.failed), [m]);

  // The user's memories, or an error message
  const fetchList = useCallback(async (): Promise<{ memories: OwnMemoryView[]; suggestions: OwnSuggestionView[]; limit?: number } | { error: string }> => {
    try {
      const response = await fetch('/api/account/ai-memory/memories', { cache: 'no-store' });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) return { error: errorText(data) };
      return { memories: data.memories ?? [], suggestions: data.suggestions ?? [], limit: typeof data.limit === 'number' ? data.limit : undefined };
    } catch {
      return { error: m.memoryErrors.failed };
    }
  }, [errorText, m]);

  const show = useCallback((result: Awaited<ReturnType<typeof fetchList>>) => {
    if ('error' in result) {
      setMemories([]);
      setMessage({ text: result.error, error: true });
      return;
    }
    setMemories(result.memories);
    setSuggestions(result.suggestions);
    if (result.limit !== undefined) setLimit(result.limit);
  }, []);

  const load = useCallback(async () => show(await fetchList()), [fetchList, show]);

  useEffect(() => {
    let current = true;
    void fetchList().then((result) => {
      if (current) show(result);
    });
    return () => {
      current = false;
    };
  }, [fetchList, show]);

  async function send(url: string, method: 'POST' | 'PUT' | 'DELETE', body?: unknown): Promise<Record<string, unknown> | null> {
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch(url, {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        setMessage({ text: errorText(data), error: true });
        return null;
      }
      return data;
    } catch {
      setMessage({ text: m.memoryErrors.failed, error: true });
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function add() {
    const data = await send('/api/account/ai-memory/memories', 'POST', { content, kind });
    if (!data) return;
    setContent('');
    if (data.duplicate) setMessage({ text: m.mine.duplicate, error: false });
    await load();
  }

  async function save() {
    if (!editing) return;
    const data = await send(`/api/account/ai-memory/memories/${editing.id}`, 'PUT', { content: editing.content, kind: editing.kind, expectedVersion: editing.version });
    if (!data) return;
    setEditing(null);
    await load();
  }

  async function decide(id: string, decision: 'keep' | 'discard') {
    if (!(await send(`/api/account/ai-memory/suggestions/${id}`, 'PUT', { decision }))) {
      await load();
      return;
    }
    setSuggestions((list) => list.filter((x) => x.id !== id));
    if (decision === 'keep') await load();
  }

  async function remove(id: string) {
    if (!(await ask.confirm({ message: m.mine.confirmDelete, action: 'delete' }))) return;
    if (!(await send(`/api/account/ai-memory/memories/${id}`, 'DELETE'))) return;
    if (editing?.id === id) setEditing(null);
    setMemories((list) => (list ?? []).filter((x) => x.id !== id));
  }

  const kindName = (k: OwnMemoryView['kind']) => m.kinds[k];
  const kindSelect = (value: OwnMemoryKind, onChange: (k: OwnMemoryKind) => void, label: string) => (
    <select
      aria-label={label}
      className="bg-background border border-border rounded px-2 py-1.5 text-sm text-foreground"
      value={value}
      disabled={busy}
      onChange={(e) => onChange(e.target.value as OwnMemoryKind)}
    >
      {OWN_MEMORY_KINDS.map((k) => (
        <option key={k} value={k}>
          {m.kinds[k]}
        </option>
      ))}
    </select>
  );
  const date = (iso: string) => new Date(iso).toLocaleDateString(locale, { dateStyle: 'medium' });
  const full = memories !== null && memories.length >= limit;

  return (
    <section className="mt-5 border-t border-border pt-4" aria-labelledby="my-memories-title">
      <div className="flex items-baseline justify-between gap-3 mb-1">
        <h3 id="my-memories-title" className="text-foreground font-medium">
          {m.mine.title}
        </h3>
        {memories !== null && <span className="text-xs text-muted-foreground">{fmt(m.mine.count, { count: memories.length, limit })}</span>}
      </div>
      <p className="text-sm text-muted-foreground mb-1">{m.mine.intro}</p>
      <p className="text-xs text-muted-foreground mb-3">{m.mine.shared}</p>

      {suggestions.length > 0 && (
        <div className="mb-4 rounded border border-amber-500/40 p-3" aria-labelledby="my-memories-suggested">
          <h4 id="my-memories-suggested" className="text-sm font-medium text-foreground flex items-center gap-2">
            <Radio className="h-4 w-4 text-amber-400" aria-hidden />
            {m.mine.suggested}
          </h4>
          <p className="text-xs text-muted-foreground mb-2">{m.mine.suggestedIntro}</p>
          <ul className="space-y-2">
            {suggestions.map((s) => (
              <li key={s.id} className="flex gap-3">
                <div className="flex-1 min-w-0">
                  <p className="text-sm text-foreground whitespace-pre-wrap break-words">{s.content}</p>
                  <p className="text-xs text-muted-foreground mt-1 flex flex-wrap gap-x-3">
                    <span>{kindName(s.kind)}</span>
                    <span>{date(s.createdAt)}</span>
                    {s.replaces && <span>{fmt(m.mine.replaces, { text: s.replaces })}</span>}
                  </p>
                </div>
                <div className="flex items-start gap-1 shrink-0">
                  <button
                    type="button"
                    className="flex items-center gap-1 px-2 py-1 rounded bg-primary text-primary-foreground text-xs disabled:opacity-50"
                    disabled={busy}
                    onClick={() => void decide(s.id, 'keep')}
                    data-track="my-memories-keep"
                  >
                    <Check className="h-3.5 w-3.5" aria-hidden />
                    {m.mine.keep}
                  </button>
                  <button
                    type="button"
                    className="flex items-center gap-1 px-2 py-1 rounded border border-border text-xs text-foreground disabled:opacity-50"
                    disabled={busy}
                    onClick={() => void decide(s.id, 'discard')}
                    data-track="my-memories-discard"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden />
                    {m.mine.discard}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      {memories === null ? (
        <p className="text-sm text-muted-foreground">{m.mine.loading}</p>
      ) : memories.length === 0 ? (
        <p className="text-sm text-muted-foreground mb-3">{m.mine.empty}</p>
      ) : (
        <ul className="space-y-2 mb-4">
          {memories.map((memory) =>
            editing?.id === memory.id ? (
              <li key={memory.id} className="rounded border border-primary/60 p-3 space-y-2">
                <textarea
                  className="w-full bg-background border border-border rounded px-2 py-1.5 text-sm text-foreground"
                  rows={3}
                  maxLength={OWN_MEMORY_LIMITS.content}
                  value={editing.content}
                  disabled={busy}
                  onChange={(e) => setEditing({ ...editing, content: e.target.value })}
                  aria-label={m.mine.edit}
                />
                <div className="flex flex-wrap items-center gap-2">
                  {kindSelect(editing.kind, (k) => setEditing({ ...editing, kind: k }), m.mine.kindLabel)}
                  <button type="button" className="px-3 py-1.5 rounded bg-primary text-primary-foreground text-sm disabled:opacity-50" disabled={busy || !editing.content.trim()} onClick={() => void save()} data-track="my-memories-save">
                    {m.mine.save}
                  </button>
                  <button type="button" className="px-3 py-1.5 rounded border border-border text-sm text-foreground" disabled={busy} onClick={() => setEditing(null)}>
                    {m.mine.cancel}
                  </button>
                </div>
              </li>
            ) : (
              <li key={memory.id} className={`rounded border border-border p-3 flex gap-3 ${memory.status === 'inactive' ? 'opacity-60' : ''}`}>
                <div className="flex-1 min-w-0">
                  <p className="text-sm text-foreground whitespace-pre-wrap break-words">{memory.content}{memory.sourceEmail && ` (${memory.sourceEmail})`}</p>
                  <p className="text-xs text-muted-foreground mt-1 flex flex-wrap gap-x-3">
                    <span>{kindName(memory.kind)}</span>
                    <span>{date(memory.updatedAt)}</span>
                    {memory.expiresAt && <span>{fmt(m.mine.until, { date: date(memory.expiresAt) })}</span>}
                    {memory.status === 'pending' && <span className="text-amber-400">{m.mine.pending}</span>}
                    {memory.status === 'inactive' && <span>{m.mine.inactive}</span>}
                  </p>
                </div>
                <div className="flex items-start gap-1 shrink-0">
                  <button
                    type="button"
                    className="p-1.5 rounded text-muted-foreground hover:text-foreground disabled:opacity-50"
                    title={m.mine.edit}
                    aria-label={m.mine.edit}
                    disabled={busy}
                    onClick={() => setEditing({ id: memory.id, content: memory.content, kind: memory.kind === 'other' ? 'semantic' : memory.kind, version: memory.version })}
                    data-track="my-memories-edit"
                  >
                    <Pencil className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    className="p-1.5 rounded text-muted-foreground hover:text-red-400 disabled:opacity-50"
                    title={m.mine.delete}
                    aria-label={m.mine.delete}
                    disabled={busy}
                    onClick={() => void remove(memory.id)}
                    data-track="my-memories-delete"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </li>
            )
          )}
        </ul>
      )}

      {memories !== null && !full && (
        <div className="space-y-2">
          <label htmlFor="my-memories-new" className="block text-sm text-muted-foreground">
            {m.mine.addLabel}
          </label>
          <textarea
            id="my-memories-new"
            className="w-full bg-background border border-border rounded px-2 py-1.5 text-sm text-foreground"
            rows={2}
            maxLength={OWN_MEMORY_LIMITS.content}
            placeholder={m.mine.placeholder}
            value={content}
            disabled={busy}
            onChange={(e) => setContent(e.target.value)}
          />
          <div className="flex flex-wrap items-center gap-2">
            {kindSelect(kind, setKind, m.mine.kindLabel)}
            <button type="button" className="px-3 py-1.5 rounded bg-primary text-primary-foreground text-sm disabled:opacity-50" disabled={busy || !content.trim()} onClick={() => void add()} data-track="my-memories-add">
              {m.mine.add}
            </button>
            <span className="text-xs text-muted-foreground ml-auto">{fmt(m.mine.chars, { count: content.length, max: OWN_MEMORY_LIMITS.content })}</span>
          </div>
        </div>
      )}
      {full && <p className="text-sm text-muted-foreground">{fmt(m.memoryErrors.limitReached, { limit })}</p>}
      {message && (
        <p className={`text-sm mt-2 ${message.error ? 'text-red-400' : 'text-foreground'}`} aria-live="polite">
          {message.text}
        </p>
      )}
    </section>
  );
}
