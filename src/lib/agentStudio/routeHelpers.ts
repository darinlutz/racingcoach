import { NextResponse } from 'next/server';
import { BodyTooLargeError, readJsonLimited } from '@/lib/requestBody';
import { isAdmin } from '@/lib/roles';
import { getCurrentUser } from '@/lib/session';
import type { User } from '@/lib/users';
import { QueueFullError } from './queue';
import { StudioError } from './service';

// Shared by every /api/admin/agent-studio route: Admins only (404 otherwise, so the routes aren't advertised),
// bodies read with a cap, no caching, and errors mapped without leaking internals.

export const NO_STORE = { 'Cache-Control': 'no-store' };
export const GRAPH_BODY_LIMIT = 256 * 1024;

export const notFound = () => NextResponse.json({ error: 'Not found' }, { status: 404 });
export const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: NO_STORE });

export async function studioAdmin(): Promise<User | null> {
  const user = await getCurrentUser();
  return user && isAdmin(user.role) ? user : null;
}

export async function body(request: Request, limit = 64 * 1024): Promise<Record<string, unknown> | null> {
  try {
    const value = await readJsonLimited(request, limit);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch (error) {
    if (error instanceof BodyTooLargeError) throw new StudioError('tooLarge', 'The request is too large', 413);
    return null;
  }
}

export function failure(error: unknown, what: string) {
  if (error instanceof StudioError) return json({ error: error.message, code: error.code }, error.status);
  if (error instanceof QueueFullError) return json({ error: 'The queue is full; try again shortly', code: 'queueFull' }, 503);
  console.error(`Agent Studio ${what} error:`, error);
  return json({ error: `Failed to ${what}` }, 500);
}

export async function idParam(params: Promise<{ id: string }>): Promise<number | null> {
  const id = Number((await params).id);
  return Number.isInteger(id) && id > 0 ? id : null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export async function uuidParam(params: Promise<{ id: string }>): Promise<string | null> {
  const id = (await params).id;
  return UUID.test(id) ? id : null;
}
