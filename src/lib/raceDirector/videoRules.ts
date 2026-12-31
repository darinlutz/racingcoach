// The video library's rules (docs/ai-race-director.md, Video library and sharing). Pure: no I/O.

import { cleanText } from './edits.ts';

// What the collector made a video for (VideoTarget.cs): its shape, size and length are fitted there
export const VIDEO_TARGETS = ['none', 'youtube', 'shorts', 'reels', 'tiktok', 'discord'] as const;
export type VideoTarget = (typeof VIDEO_TARGETS)[number];

// S3 takes parts of 5 MB or more, at most 10,000
export const PART_BYTES = 16 * 1024 * 1024;
export const PARTS_A_CALL = 8;
export const VIDEOS_A_DRIVER = 500;
export const NAME_LENGTH = 120;
// An upload nobody finished
export const UPLOAD_HOURS = 48;
export const SHARE_DAYS = [7, 30, null] as const;

export type VideoDetails = {
  name: string; bytes: number; sha256: string; seconds: number; width: number; height: number; fps: number;
  raceId: string | null; productionId: string | null; target: VideoTarget;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const number = (value: unknown, min: number, max: number) => (typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max ? value : null);

export const cleanName = (value: unknown): string | null => (typeof value === 'string' && cleanText(value, NAME_LENGTH)) || null;

// What the collector says of a finished video, or the field that isn't right
export function videoDetails(raw: unknown): VideoDetails | { invalid: string } {
  const v = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const name = cleanName(v.name);
  const bytes = number(v.bytes, 1000, 1e12);
  const seconds = number(v.seconds, 0.5, 6 * 3600);
  const [width, height, fps] = [number(v.width, 16, 8192), number(v.height, 16, 8192), number(v.fps, 1, 240)];
  if (!name) return { invalid: 'name' };
  if (bytes === null || !Number.isInteger(bytes)) return { invalid: 'bytes' };
  if (typeof v.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(v.sha256)) return { invalid: 'sha256' };
  if (seconds === null || width === null || height === null || fps === null) return { invalid: 'video' };
  for (const key of ['raceId', 'storyboardId']) if (v[key] != null && !(typeof v[key] === 'string' && UUID.test(v[key]))) return { invalid: key };
  return {
    name, bytes, sha256: v.sha256, seconds, width: Math.round(width), height: Math.round(height), fps,
    raceId: (v.raceId as string | undefined) ?? null, productionId: (v.storyboardId as string | undefined) ?? null,
    target: VIDEO_TARGETS.includes(v.target as VideoTarget) ? (v.target as VideoTarget) : 'none',
  };
}

export const partCount = (bytes: number) => Math.ceil(bytes / PART_BYTES);
export const partSize = (bytes: number, part: number) => (part < partCount(bytes) ? PART_BYTES : bytes - PART_BYTES * (partCount(bytes) - 1));

export function wantedParts(raw: unknown, bytes: number): number[] | null {
  const parts = (raw as { parts?: unknown } | null)?.parts;
  if (!Array.isArray(parts) || parts.length === 0 || parts.length > PARTS_A_CALL) return null;
  return parts.every((p) => Number.isInteger(p) && p >= 1 && p <= partCount(bytes)) ? [...new Set(parts as number[])] : null;
}

// Every MP4 starts with a box of type ftyp
export const looksLikeMp4 = (head: Uint8Array) => head.length >= 12 && String.fromCharCode(...head.slice(4, 8)) === 'ftyp';

// How long a signed address to a video lasts: enough to watch it a few times over. Stopping a link stops new ones being
// given out; one already given lasts this long
export const watchSeconds = (seconds: number) => Math.round(Math.min(2 * 3600, Math.max(15 * 60, seconds * 3)));
export const DOWNLOAD_SECONDS = 15 * 60;

// As a file name anywhere; the header gets it in both ways browsers read
export function downloadHeader(name: string): string {
  const file = `${name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').replace(/^\.+|[. ]+$/g, '') || 'video'}.mp4`;
  const ascii = file.normalize('NFKD').replace(/[^\x20-\x7e]/g, '');
  const encoded = encodeURIComponent(file).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii.replace(/["\\]/g, '')}"; filename*=UTF-8''${encoded}`;
}

export type ShareChoice = { days: number | null; download: boolean };
export function shareChoice(raw: unknown): ShareChoice | null {
  const v = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  if (!(SHARE_DAYS as readonly unknown[]).includes(v.days) || typeof v.download !== 'boolean') return null;
  return { days: v.days as number | null, download: v.download };
}
export const isShareToken = (token: string) => /^[A-Za-z0-9_-]{43}$/.test(token);
