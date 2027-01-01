// Where uploaded videos are (docs/ai-race-director.md, Video library and sharing): the site's general private object
// store, under race-videos/. Videos are big, so they never pass through the web server: the collector sends the parts,
// and a browser gets the file, at addresses this signs for a short while, only after the site's own access check.

import {
  AbortMultipartUploadCommand, CompleteMultipartUploadCommand, CreateMultipartUploadCommand, DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, ListPartsCommand, UploadPartCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { generalStore } from '../objectStorage';

export type StoredPart = { part: number; etag: string; bytes: number };
export interface VideoStorage {
  readonly bucket: string;
  begin(key: string): Promise<string>;
  signPart(key: string, uploadId: string, part: number, bytes: number): Promise<string>;
  // null when the store no longer knows the upload
  parts(key: string, uploadId: string): Promise<StoredPart[] | null>;
  complete(key: string, uploadId: string, parts: StoredPart[]): Promise<void>;
  abort(key: string, uploadId: string): Promise<void>;
  size(key: string): Promise<number | null>;
  head(key: string): Promise<Uint8Array>;
  signGet(key: string, seconds: number, disposition?: string): Promise<string>;
  remove(key: string): Promise<void>;
}

const PART_URL_SECONDS = 3600;
const gone = (error: unknown) =>
  (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404 || ['NoSuchUpload', 'NoSuchKey', 'NotFound'].includes((error as { name?: string }).name ?? '');

type Client = NonNullable<ReturnType<typeof generalStore>>;
export function s3VideoStorage({ client, bucket }: Client): VideoStorage {
  const at = (key: string) => ({ Bucket: bucket, Key: key });
  return {
    bucket,
    async begin(key) {
      const { UploadId } = await client.send(new CreateMultipartUploadCommand({ ...at(key), ContentType: 'video/mp4' }));
      if (!UploadId) throw new Error('The object store gave no upload ID');
      return UploadId;
    },
    // The size is signed too, so what's sent can't be bigger than what was asked for
    signPart: (key, uploadId, part, bytes) =>
      getSignedUrl(client, new UploadPartCommand({ ...at(key), UploadId: uploadId, PartNumber: part, ContentLength: bytes }), { expiresIn: PART_URL_SECONDS, signableHeaders: new Set(['host', 'content-length']) }),
    async parts(key, uploadId) {
      try {
        const page = await client.send(new ListPartsCommand({ ...at(key), UploadId: uploadId, MaxParts: 1000 }));
        return (page.Parts ?? []).flatMap((p) => (p.PartNumber && p.ETag ? [{ part: p.PartNumber, etag: p.ETag, bytes: p.Size ?? 0 }] : []));
      } catch (error) {
        if (gone(error)) return null;
        throw error;
      }
    },
    async complete(key, uploadId, parts) {
      await client.send(new CompleteMultipartUploadCommand({ ...at(key), UploadId: uploadId, MultipartUpload: { Parts: parts.map((p) => ({ PartNumber: p.part, ETag: p.etag })) } }));
    },
    async abort(key, uploadId) {
      await client.send(new AbortMultipartUploadCommand({ ...at(key), UploadId: uploadId })).catch((error) => {
        if (!gone(error)) throw error;
      });
    },
    async size(key) {
      try {
        return (await client.send(new HeadObjectCommand(at(key)))).ContentLength ?? 0;
      } catch (error) {
        if (gone(error)) return null;
        throw error;
      }
    },
    async head(key) {
      const response = await client.send(new GetObjectCommand({ ...at(key), Range: 'bytes=0-63' }));
      return response.Body!.transformToByteArray();
    },
    signGet: (key, seconds, disposition) =>
      getSignedUrl(client, new GetObjectCommand({ ...at(key), ResponseContentType: 'video/mp4', ...(disposition ? { ResponseContentDisposition: disposition } : {}) }), { expiresIn: seconds }),
    async remove(key) {
      await client.send(new DeleteObjectCommand(at(key)));
    },
  };
}

// An in-memory one for tests: put does what the collector's PUT to a signed address does
export function memoryVideoStorage(bucket = 'test-videos') {
  const objects = new Map<string, Uint8Array>();
  const uploads = new Map<string, Map<number, Uint8Array>>();
  let n = 0;
  const storage: VideoStorage & { objects: typeof objects; uploads: typeof uploads; put(url: string, body: Uint8Array): void } = {
    bucket, objects, uploads,
    put(url, body) {
      const [, uploadId, part, bytes] = url.match(/upload=(.+)&part=(\d+)&bytes=(\d+)$/)!;
      if (body.length !== Number(bytes)) throw new Error('403: the size was signed');
      uploads.get(uploadId)!.set(Number(part), body);
    },
    async begin() {
      uploads.set(`up-${++n}`, new Map());
      return `up-${n}`;
    },
    signPart: async (key, uploadId, part, bytes) => `https://store.test/${key}?upload=${uploadId}&part=${part}&bytes=${bytes}`,
    parts: async (_key, uploadId) => (uploads.has(uploadId) ? [...uploads.get(uploadId)!].sort(([a], [b]) => a - b).map(([part, body]) => ({ part, etag: `"${part}"`, bytes: body.length })) : null),
    async complete(key, uploadId, parts) {
      const stored = uploads.get(uploadId)!;
      objects.set(key, Buffer.concat(parts.map((p) => stored.get(p.part)!)));
      uploads.delete(uploadId);
    },
    async abort(_key, uploadId) {
      uploads.delete(uploadId);
    },
    size: async (key) => objects.get(key)?.length ?? null,
    head: async (key) => objects.get(key)!.slice(0, 64),
    signGet: async (key, seconds, disposition) => `https://store.test/${key}?expires=${seconds}${disposition ? `&as=${encodeURIComponent(disposition)}` : ''}`,
    async remove(key) {
      objects.delete(key);
    },
  };
  return storage;
}

const shared = globalThis as typeof globalThis & { __raceVideoStorage?: VideoStorage | null };
export const setVideoStorageForTests = (storage: VideoStorage | null | undefined) => void (shared.__raceVideoStorage = storage);
export function videoStorage(): VideoStorage | null {
  if (shared.__raceVideoStorage !== undefined) return shared.__raceVideoStorage;
  const store = generalStore();
  return store && s3VideoStorage(store);
}

export async function removeStoredVideo(bucket: string, key: string): Promise<void> {
  const storage = videoStorage();
  if (!storage || storage.bucket !== bucket) throw new Error(`Video object is in bucket ${bucket}, which isn't the one configured`);
  await storage.remove(key);
}

