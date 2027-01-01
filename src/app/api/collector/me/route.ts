import { NextResponse } from 'next/server';
import { authenticateCollector } from '@/lib/collectorKeys';
import { milestone } from '@/lib/marketing/events';
import { hasAcceptedCurrentPolicies } from '@/lib/policyAcceptances';
import { canUseRaceDirector, readRaceDirectorSettings } from '@/lib/raceDirector/access';
import { collectorLimits } from '@/lib/raceDirector/settings';
import { getUserById } from '@/lib/users';

// Lets the telemetry collector check an upload key when the user enters it, and show whose account
// its laps will go to, and tells it the user's Preferred Units ("standard" or "metric"), which its windows show
// speeds, distances, temperatures and fuel in, Preferred Language ("en", "pt", "es", "de", "fr" or "it"), which its overlays are in,
// and "Beeps before braking" (brakeBeeps) and its volume (brakeBeepsVolume, 10-100), which its window shows and changes
// (PUT /api/collector/brake-beeps), and whether the account has accepted the current Terms of Service and Privacy
// Policy (policiesAccepted; when not, the collector's window asks the user to review them on the website), and the
// account's role ("Admin", "Coach" or "User"; only Coaches and Admins get the collector's Rotation Overlay button),
// and raceDirector, whether the collector records race timelines for AI Race Director (docs/ai-race-director.md),
// and raceDirectorLimits, what an Admin lets it do (collectorLimits; collectors from 1.152.0).
// Authenticated with the key as a bearer token, like /api/collector/laps.
export async function GET(request: Request) {
  try {
    const userId = await authenticateCollector(request);
    const user = userId === null ? null : await getUserById(userId);
    if (!user) {
      return NextResponse.json({ error: 'Missing or unknown upload key' }, { status: 401 });
    }
    const policiesAccepted = await hasAcceptedCurrentPolicies(user.id);
    await milestone(user.id, 'collector_connected');
    const raceDirector = await canUseRaceDirector(user).catch(() => false);
    return NextResponse.json({
      userName: user.userName,
      units: user.units,
      language: user.preferredLanguage,
      brakeBeeps: user.brakeBeeps,
      brakeBeepsVolume: user.brakeBeepsVolume,
      policiesAccepted,
      role: user.role,
      raceDirector,
      raceDirectorLimits: raceDirector ? collectorLimits(await readRaceDirectorSettings()) : null,
    });
  } catch (error) {
    console.error('Collector key check error:', error);
    return NextResponse.json({ error: 'Failed to check the upload key' }, { status: 500 });
  }
}
