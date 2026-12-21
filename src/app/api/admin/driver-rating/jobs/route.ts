import { NextResponse } from 'next/server';
import { findDriver } from '@/lib/driverRating/admin';
import { cancelJob, createJob, listJobs, type JobKind } from '@/lib/driverRating/jobs';
import { JSON_BODY_LIMIT, readJsonLimited } from '@/lib/requestBody';
import { NO_STORE, notFound, ratingAdmin } from '../guard';

const KINDS: JobKind[] = ['backfill', 'rebuild', 'recalculate'];

// Recalculation tools: the jobs (GET), a new one (POST { kind, driver?, dryRun, confirm }) and canceling one (DELETE
// ?id=). A job over every driver that writes needs confirm "RECALCULATE"; a dry run only counts.
export async function GET() {
  const admin = await ratingAdmin();
  if (!admin) return notFound();
  try {
    return NextResponse.json({ jobs: await listJobs() }, { headers: NO_STORE });
  } catch (error) {
    console.error('Driver rating jobs read error:', error);
    return NextResponse.json({ error: 'Failed to read the jobs' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const admin = await ratingAdmin();
  if (!admin) return notFound();
  const body = await readJsonLimited(request, JSON_BODY_LIMIT).catch(() => null);
  if (!body || !KINDS.includes(body.kind)) return NextResponse.json({ error: 'Expected { kind }' }, { status: 400 });
  const dryRun = body.dryRun === true;
  try {
    let userId: number | null = null;
    if (typeof body.driver === 'string' && body.driver.trim()) {
      const driver = await findDriver(body.driver.slice(0, 200));
      if (!driver) return NextResponse.json({ error: 'No such driver' }, { status: 404 });
      userId = driver.id;
    }
    if (userId === null && !dryRun && body.confirm !== 'RECALCULATE') {
      return NextResponse.json({ error: 'Type RECALCULATE to confirm a job over every driver' }, { status: 400 });
    }
    if (body.assessmentId !== undefined && (!userId || body.kind !== 'recalculate' || !Number.isSafeInteger(body.assessmentId))) {
      return NextResponse.json({ error: 'Expected a driver and session' }, { status: 400 });
    }
    const id = await createJob(body.kind, { userId, dryRun, assessmentId: body.assessmentId }, admin.id);
    return NextResponse.json({ id }, { headers: NO_STORE });
  } catch (error) {
    console.error('Driver rating job create error:', error);
    return NextResponse.json({ error: 'Failed to create the job' }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  const admin = await ratingAdmin();
  if (!admin) return notFound();
  const id = Number(new URL(request.url).searchParams.get('id'));
  if (!Number.isInteger(id)) return NextResponse.json({ error: 'Expected ?id=' }, { status: 400 });
  return NextResponse.json({ canceled: await cancelJob(id, admin.id) }, { headers: NO_STORE });
}
