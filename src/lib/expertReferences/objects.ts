import fs from 'node:fs/promises';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { query } from '../db';
import { isLiveServer } from '../serverEnvironment';
import { telemetryStore, type TelemetryObjectStore } from '../telemetryStorage';
import { sha256Hex, STORAGE_PROVIDERS } from '../telemetryStorageRules';
import { PENDING_GRACE_SQL } from '../telemetryStorageSchema';
import { OBJECT_FILE, referenceObjectKey, type ObjectKind } from './schema';

// Where an Expert Reference's files are kept (docs/expert-references.md): the private telemetry bucket (Cloudflare R2,
// TELEMETRY_S3_*), whose token only the server has, so every read goes through the library's own checks. For local
// development without it, EXPERT_REFERENCE_DEV_STORAGE_DIR stands in (never on the live server). Large telemetry is
// never put in Postgres. Tests set their own store with setReferenceStoreForTests.

export class ReferenceStorageNotConfiguredError extends Error {
  constructor() {
    super('Expert reference storage is not configured (TELEMETRY_S3_* or EXPERT_REFERENCE_DEV_STORAGE_DIR)');
  }
}

// The largest object read back (a raw response is at most 32 MB, compressed far smaller)
const MAX_OBJECT_BYTES = 64 * 1024 * 1024;

function diskStore(dir: string): TelemetryObjectStore {
  const root = path.resolve(dir);
  const file = (key: string) => {
    const resolved = path.resolve(root, key);
    if (!resolved.startsWith(root + path.sep)) throw new Error('Bad reference object key');
    return resolved;
  };
  return {
    provider: 'disk',
    bucket: 'local',
    async putObject(key, body) {
      await fs.mkdir(path.dirname(file(key)), { recursive: true });
      await fs.writeFile(file(key), body);
    },
    async getObject(key) {
      return fs.readFile(file(key)).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
    },
    async headObject(key) {
      const stat = await fs.stat(file(key)).catch(() => null);
      return stat ? { size: stat.size, metadata: {} } : null;
    },
    async deleteObject(key) {
      await fs.rm(file(key), { force: true });
    },
    async listObjects() {
      return { objects: [] };
    },
  };
}

let testStore: TelemetryObjectStore | null | undefined;
export const setReferenceStoreForTests = (store: TelemetryObjectStore | null | undefined) => {
  testStore = store;
};

export function referenceStore(): TelemetryObjectStore | null {
  if (testStore !== undefined) return testStore;
  const store = telemetryStore();
  if (store) return store;
  const dir = process.env.EXPERT_REFERENCE_DEV_STORAGE_DIR?.trim();
  return dir && !isLiveServer() ? diskStore(dir) : null;
}

export type StoredObject = { kind: ObjectKind; key: string; bytes: number; sha256: string };

const CONTENT_TYPES: Record<ObjectKind, string> = {
  raw: 'application/gzip',
  decoded: 'application/gzip',
  normalized: 'application/gzip',
  csv: 'application/gzip',
  conditions: 'application/json',
  validation: 'application/json',
};

// The bytes stored for a file: the .gz kinds compressed, the small JSON ones as they are
export function encodeObject(kind: ObjectKind, content: string): Buffer {
  return OBJECT_FILE[kind].endsWith('.gz') ? gzipSync(content) : Buffer.from(content, 'utf8');
}
export function decodeObject(kind: ObjectKind, bytes: Buffer): string {
  return (OBJECT_FILE[kind].endsWith('.gz') ? gunzipSync(bytes) : bytes).toString('utf8');
}

// Writes a reference's files. In the bucket, each gets a 'pending' cleanup entry first, so a file whose row never
// commits is deleted later; the caller removes the entries in the transaction that saves the row (dropPending).
// Throws on any failure, after trying to delete what it wrote.
export async function putReferenceObjects(
  store: TelemetryObjectStore,
  ownerId: number,
  referenceId: string,
  files: Partial<Record<ObjectKind, string>>
): Promise<StoredObject[]> {
  const written: StoredObject[] = [];
  try {
    for (const [kind, content] of Object.entries(files) as [ObjectKind, string][]) {
      const key = referenceObjectKey(ownerId, referenceId, kind);
      const body = encodeObject(kind, content);
      const sha256 = sha256Hex(body);
      if (store.provider === STORAGE_PROVIDERS.r2) {
        await query(
          `INSERT INTO racingcoach."TelemetryObjectCleanup" (storage_provider, storage_bucket, storage_key, user_id, reason, not_before)
           VALUES ($1, $2, $3, $4, 'pending', now() + ${PENDING_GRACE_SQL})
           ON CONFLICT (storage_bucket, storage_key) DO UPDATE
             SET not_before = GREATEST(racingcoach."TelemetryObjectCleanup".not_before, now() + ${PENDING_GRACE_SQL})`,
          [store.provider, store.bucket, key, ownerId]
        );
      }
      await store.putObject(key, body, { contentType: CONTENT_TYPES[kind], metadata: { sha256, kind: `expert-reference-${kind}`, 'user-id': String(ownerId) } });
      const head = await store.headObject(key);
      if (!head || head.size !== body.length) throw new Error(`The stored ${kind} object ${head ? `is ${head.size} bytes, expected ${body.length}` : 'is missing'}`);
      written.push({ kind, key, bytes: body.length, sha256 });
    }
    return written;
  } catch (error) {
    await deleteObjects(store, written.map((o) => o.key));
    throw error;
  }
}

export async function deleteObjects(store: TelemetryObjectStore, keys: string[]): Promise<void> {
  for (const key of keys) {
    try {
      await store.deleteObject(key);
    } catch (error) {
      // The cleanup queue has it (pending or deleted) and retries
      console.error('Expert reference object delete failed:', error instanceof Error ? error.message : error);
    }
  }
}

export async function readObject(store: TelemetryObjectStore, kind: ObjectKind, key: string): Promise<string | null> {
  const bytes = await store.getObject(key, MAX_OBJECT_BYTES);
  return bytes ? decodeObject(kind, bytes) : null;
}
