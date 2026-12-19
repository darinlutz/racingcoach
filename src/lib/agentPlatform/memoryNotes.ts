// Shared technical notes for agents (Phase 11). Pure. Driver/user memories stay in the Memory Service with consent.
// Unverified model text is never treated as fact until an Admin approves it.

export const MEMORY_SCOPES = ['shared', 'circuit'] as const;
export type MemoryScope = (typeof MEMORY_SCOPES)[number];

export const MEMORY_SERVICE_NAMESPACE = 'ai-lab/experiments';

const FORBIDDEN = /user|driver|email|@|users\/u\d+/i;

export type MemoryProposal = {
  scope: MemoryScope;
  key: string;
  body: string;
  confidence: number | null;
  provenance: string;
};

export function isMemoryScope(value: unknown): value is MemoryScope {
  return typeof value === 'string' && (MEMORY_SCOPES as readonly string[]).includes(value);
}

export function parseMemoryProposal(raw: unknown, provenance: string): MemoryProposal | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'memory missing' };
  const value = raw as Record<string, unknown>;
  if (!isMemoryScope(value.scope)) return { error: 'memory scope' };
  if (typeof value.key !== 'string' || !value.key.trim()) return { error: 'memory key' };
  if (typeof value.body !== 'string' || !value.body.trim()) return { error: 'memory body' };
  const key = value.key.trim().slice(0, 80);
  const body = value.body.trim().slice(0, 2000);
  if (FORBIDDEN.test(key) || FORBIDDEN.test(body) || FORBIDDEN.test(provenance)) return { error: 'memory personal' };
  const confidence =
    typeof value.confidence === 'number' && Number.isFinite(value.confidence)
      ? Math.min(1, Math.max(0, value.confidence))
      : null;
  return { scope: value.scope, key, body, confidence, provenance: provenance.trim().slice(0, 200) };
}

export function memoryMayWriteUser(permissions: { writeUser?: boolean } | null | undefined): false {
  void permissions;
  return false;
}

export function sharedNoteFromFindings(findings: unknown, jobId: string, circuit: string | null): MemoryProposal | null {
  if (!findings || typeof findings !== 'object') return null;
  const value = findings as Record<string, unknown>;
  if (value.sharedNote) {
    const parsed = parseMemoryProposal(value.sharedNote, `job:${jobId}`);
    return 'error' in parsed ? null : parsed;
  }
  if (typeof value.note !== 'string' || !value.note.trim()) return null;
  const parsed = parseMemoryProposal(
    {
      scope: circuit ? 'circuit' : 'shared',
      key: circuit ? `circuit:${circuit}` : `job:${jobId.slice(0, 8)}`,
      body: value.note,
      confidence: 0.4,
    },
    `job:${jobId}`
  );
  return 'error' in parsed ? null : parsed;
}
