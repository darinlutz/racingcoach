import { NextResponse } from 'next/server';
import { ZodError } from 'zod';
import { verify } from '@/lib/carEnhancement/auth';
import { StudioError } from '@/lib/carEnhancement/rules';
import { workerAction } from '@/lib/carEnhancement/worker';
import { BodyTooLargeError, readBodyLimited } from '@/lib/requestBody';
import { GLB_LIMITS } from '@/lib/carModels/glb';

const MAX = Math.ceil(GLB_LIMITS.bytes * 4 / 3) + 64 * 1024;
const fail = (status: number) => NextResponse.json({ error: 'Not found' }, { status });

// Mac car-enhancement worker. HMAC purpose `agent`, CAR_ENHANCEMENT_SECRET. No session.
export async function POST(request: Request) {
  try {
    const body = await readBodyLimited(request, MAX);
    if (!verify(body, request.headers, process.env.CAR_ENHANCEMENT_SECRET ?? '')) return fail(404);
    return NextResponse.json(await workerAction(JSON.parse(body.toString('utf8'))), {
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch (error) {
    if (error instanceof BodyTooLargeError) return NextResponse.json({ error: 'Too large' }, { status: 413 });
    if (error instanceof SyntaxError || error instanceof ZodError) return NextResponse.json({ error: 'Invalid request' }, { status: 400 });
    if (error instanceof StudioError) return NextResponse.json({ error: error.message }, { status: 409 });
    console.error('Car enhancement worker error:', error);
    return NextResponse.json({ error: 'Failed' }, { status: 500 });
  }
}
