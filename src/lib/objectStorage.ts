import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { DeleteObjectCommand, GetObjectCommand, ListObjectsV2Command, PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { createS3Client } from './s3Client';

// The site's general object store (Cloudflare R2; any S3-compatible store works): Engine Sounds, 3D car models, Download
// My Data's exports and the erasure ledger's copies, never Postgres or Render's filesystem. Everything goes through the
// web server after its own access check, and no browser gets a presigned URL, except AI Race Director's videos, which are too
// big for that (src/lib/raceDirector/videoStorage.ts). Configured by BROADCAST_VIDEO_S3_ENDPOINT,
// _BUCKET, _ACCESS_KEY_ID, _SECRET_ACCESS_KEY and optionally _REGION (default auto, as R2 wants): the names are from the
// Broadcast Video Library it was first made for, which is gone (src/lib/broadcastVideoPurge.ts).

function storageConfig() {
  const endpoint = process.env.BROADCAST_VIDEO_S3_ENDPOINT?.trim();
  const bucket = process.env.BROADCAST_VIDEO_S3_BUCKET?.trim();
  const accessKeyId = process.env.BROADCAST_VIDEO_S3_ACCESS_KEY_ID?.trim();
  const secretAccessKey = process.env.BROADCAST_VIDEO_S3_SECRET_ACCESS_KEY?.trim();
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) return null;
  return { endpoint, bucket, accessKeyId, secretAccessKey, region: process.env.BROADCAST_VIDEO_S3_REGION?.trim() || 'auto' };
}

export const videoStorageConfigured = () => storageConfig() !== null;

let cached: { client: S3Client; bucket: string } | null = null;

function storage(): { client: S3Client; bucket: string } {
  if (cached) return cached;
  const config = storageConfig();
  if (!config) throw new Error('Object storage (BROADCAST_VIDEO_S3_*) is not configured');
  cached = { bucket: config.bucket, client: createS3Client(config) };
  return cached;
}

export const generalStore = () => (videoStorageConfigured() ? storage() : null);

export async function deleteVideoObject(key: string): Promise<void> {
  const { client, bucket } = storage();
  await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
}

// Small files kept in the same store, sent through the web server: the Admin page's Engine Sounds (src/lib/engineAudioAssets.ts)
export async function uploadObjectBytes(key: string, bytes: Buffer, contentType: string): Promise<void> {
  const { client, bucket } = storage();
  await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: bytes, ContentType: contentType, ContentLength: bytes.length }));
}

export async function downloadObjectBytes(key: string): Promise<Buffer> {
  const { client, bucket } = storage();
  const response = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  return Buffer.from(await response.Body!.transformToByteArray());
}

// A stored object as a stream, sent through the web server after its own access check: Download My Data's exports
// (src/lib/personalDataExport.ts), which never get a presigned URL anyone holding it could use
export async function readObjectStream(key: string): Promise<{ body: ReadableStream; size: number | null }> {
  const { client, bucket } = storage();
  const response = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  return { body: response.Body!.transformToWebStream(), size: response.ContentLength ?? null };
}

// Every key under a prefix: the erasure ledger's copies (src/lib/dataErasure.ts)
export async function listObjectKeys(prefix: string): Promise<string[]> {
  const { client, bucket } = storage();
  const keys: string[] = [];
  let token: string | undefined;
  do {
    const page = await client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token }));
    for (const item of page.Contents ?? []) if (item.Key) keys.push(item.Key);
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token);
  return keys;
}

export async function uploadVideoObject(key: string, path: string, contentType: string): Promise<void> {
  const { client, bucket } = storage();
  const { size } = await stat(path);
  await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: createReadStream(path), ContentType: contentType, ContentLength: size }));
}
