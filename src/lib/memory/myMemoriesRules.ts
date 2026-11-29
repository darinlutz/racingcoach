// My Memories (the Account page's AI Memory card, src/components/AiMemoryCard.tsx): what a signed-in user may do with
// the memories in their own space, users/u<id>/racingcoach. Pure, no I/O, so `npm run test:memory` runs it directly.
// The store (myMemories.ts) applies it; the shared (global) memories every user's answers draw on are never listed
// or changed here, only in the Admin's Memory Manager.

import type { MemoryStatus } from './rules';

// The kinds of memory a user can write themselves, by the Memory Service's category keys; their names are in the
// dictionaries (aiMemory.kinds). temporary expires after its category's 14 days
export const OWN_MEMORY_KINDS = ['preference', 'goal', 'semantic', 'temporary'] as const;
export type OwnMemoryKind = (typeof OWN_MEMORY_KINDS)[number];

export const OWN_MEMORY_LIMITS = {
  // Characters in one memory a user writes (the service allows 4000; a user's own note is a sentence or two)
  content: 1000,
  // Memories in one user's space, counting ones waiting for review
  perUser: 100,
} as const;

// Statuses a user still sees in their list; Deleted, Rejected and Superseded ones are gone for them
export const OWN_LISTED_STATUSES: readonly MemoryStatus[] = ['Active', 'Approved', 'Pending', 'Archived', 'Expired'];

export type OwnMemoryInput = { content: string; kind: OwnMemoryKind };

export const isOwnKind = (v: unknown): v is OwnMemoryKind => typeof v === 'string' && (OWN_MEMORY_KINDS as readonly string[]).includes(v);

// A memory the user typed, or the reason it's refused ('badContent', 'tooLong', 'badKind')
export function parseOwnMemory(body: Record<string, unknown>): { ok: true; input: OwnMemoryInput } | { ok: false; reason: 'badContent' | 'tooLong' | 'badKind' } {
  const content = typeof body.content === 'string' ? body.content.replace(/\r\n/g, '\n').trim() : '';
  if (!content) return { ok: false, reason: 'badContent' };
  if (content.length > OWN_MEMORY_LIMITS.content) return { ok: false, reason: 'tooLong' };
  if (!isOwnKind(body.kind)) return { ok: false, reason: 'badKind' };
  return { ok: true, input: { content, kind: body.kind } };
}

// Whether a memory is in this user's own space: both the space and the row's owner must be theirs (the database's
// trigger sets user_id from the space's owner, so they always agree; both are checked anyway)
export function ownsMemory(memory: { namespaceId: string; userId: number | null }, userId: number, spaceId: string): boolean {
  return memory.namespaceId === spaceId && memory.userId === userId;
}

// What the card shows for one memory: no scores, sources, versions history or embeddings, only what the user needs
export type OwnMemoryView = {
  id: string;
  content: string;
  kind: OwnMemoryKind | 'other';
  status: 'active' | 'pending' | 'inactive';
  version: number;
  createdAt: string;
  updatedAt: string;
  expiresAt: string | null;
};

export function ownMemoryView(m: { id: string; content: string; categoryKey: string; status: MemoryStatus; isActive: boolean; version: number; createdAt: string; updatedAt: string; expiresAt: string | null }): OwnMemoryView {
  const status = m.status === 'Pending' || m.status === 'Approved' ? 'pending' : m.status === 'Active' && m.isActive ? 'active' : 'inactive';
  return {
    id: m.id,
    content: m.content,
    kind: isOwnKind(m.categoryKey) ? m.categoryKey : 'other',
    status,
    version: m.version,
    createdAt: m.createdAt,
    updatedAt: m.updatedAt,
    expiresAt: m.expiresAt,
  };
}
