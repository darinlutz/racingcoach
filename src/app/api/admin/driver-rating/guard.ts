import { NextResponse } from 'next/server';
import { isAdmin } from '@/lib/roles';
import { getCurrentUser } from '@/lib/session';

// Admin > Driver Rating's routes: Admin role only; anyone else gets a 404, so the routes aren't advertised
export const NO_STORE = { 'Cache-Control': 'no-store' };
export const notFound = () => NextResponse.json({ error: 'Not found' }, { status: 404 });

export async function ratingAdmin() {
  const user = await getCurrentUser();
  return user && isAdmin(user.role) ? user : null;
}
