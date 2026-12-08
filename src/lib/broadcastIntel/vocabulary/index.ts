import type { VocabEntry } from '../types.ts';
import { buildEntries } from './build.ts';
import { DE } from './de.ts';
import { EN_1 } from './en1.ts';
import { EN_2 } from './en2.ts';
import { ES } from './es.ts';
import { FR } from './fr.ts';
import { IT } from './it.ts';
import { PT } from './pt.ts';

// The seed Motorsport Broadcast Vocabulary Library: every language's entries, written into
// racingcoach."BroadcastVocabulary" by src/lib/broadcastIntel/store.ts (by id, refreshed when SEED_VERSION rises).
// Raise SEED_VERSION whenever a seed file changes, so live databases pick the change up; entries an Admin edited keep
// their edits (source 'admin').
export const SEED_VERSION = 1;

export function seedVocabulary(): VocabEntry[] {
  return [
    ...buildEntries('en', [EN_1, EN_2]),
    ...buildEntries('pt', [PT]),
    ...buildEntries('es', [ES]),
    ...buildEntries('de', [DE]),
    ...buildEntries('fr', [FR]),
    ...buildEntries('it', [IT]),
  ];
}
