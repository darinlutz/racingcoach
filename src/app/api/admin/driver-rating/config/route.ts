import { NextResponse } from 'next/server';
import { DEFAULT_DRIVER_RATING_CONFIG } from '@/lib/driverRating/config';
import { activateConfig, ConfigInvalidError, listConfigs, saveConfig } from '@/lib/driverRating/store';
import { JSON_BODY_LIMIT, readJsonLimited } from '@/lib/requestBody';
import { NO_STORE, notFound, ratingAdmin } from '../guard';

// Scoring Configuration: the versions (GET), a new version (POST { config, note }, validated: weights total 100,
// bands ascending, anchors in order; never changes an existing version), and activating one (PUT { version, confirm:
// "ACTIVATE" }), which queues a rebuild of every rating under it
export async function GET() {
  const admin = await ratingAdmin();
  if (!admin) return notFound();
  try {
    return NextResponse.json({ versions: await listConfigs(), defaults: DEFAULT_DRIVER_RATING_CONFIG }, { headers: NO_STORE });
  } catch (error) {
    console.error('Driver rating configurations read error:', error);
    return NextResponse.json({ error: 'Failed to read the configurations' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const admin = await ratingAdmin();
  if (!admin) return notFound();
  const body = await readJsonLimited(request, JSON_BODY_LIMIT).catch(() => null);
  if (!body || typeof body.config !== 'object' || body.config === null) return NextResponse.json({ error: 'Expected { config, note }' }, { status: 400 });
  try {
    const saved = await saveConfig(body.config, typeof body.note === 'string' ? body.note : '', admin.id);
    return NextResponse.json({ version: saved }, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof ConfigInvalidError) return NextResponse.json({ error: 'Invalid configuration', problems: error.problems }, { status: 422 });
    console.error('Driver rating configuration save error:', error);
    return NextResponse.json({ error: 'Failed to save the configuration' }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  const admin = await ratingAdmin();
  if (!admin) return notFound();
  const body = await readJsonLimited(request, JSON_BODY_LIMIT).catch(() => null);
  if (!body || !Number.isInteger(body.version)) return NextResponse.json({ error: 'Expected { version, confirm }' }, { status: 400 });
  if (body.confirm !== 'ACTIVATE') return NextResponse.json({ error: 'Type ACTIVATE to confirm' }, { status: 400 });
  try {
    const activated = await activateConfig(body.version, admin.id, true);
    if (!activated) return NextResponse.json({ error: 'No such version' }, { status: 404 });
    const { jobId } = activated;
    return NextResponse.json({ version: activated, jobId }, { headers: NO_STORE });
  } catch (error) {
    console.error('Driver rating configuration activation error:', error);
    return NextResponse.json({ error: 'Failed to activate the configuration' }, { status: 500 });
  }
}
