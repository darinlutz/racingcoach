import { Tv } from 'lucide-react';
import Link from 'next/link';
import { redirect } from 'next/navigation';
// The leaderboard's country flags (`fi fi-<code>`, src/lib/countryFlags.ts)
import 'flag-icons/css/flag-icons.min.css';
import LiveRacingWatchers from '@/components/LiveRacingWatchers';
import LiveRacing from '@/components/LiveRacing';
import { readEngineBedConfig } from '@/lib/engineAudioAssets';
import { canUseLighting } from '@/lib/lighting/devices';
import { getDictionary, getLanguage } from '@/lib/i18n/server';
import { withReturnTo } from '@/lib/returnTo';
import { canUseVoiceAi } from '@/lib/roles';
import { getCurrentUser } from '@/lib/session';
import { getEnableAiFeatures } from '@/lib/siteSettings';
import { reporterNameFor } from '@/lib/reporter/store';

// The nav bar's Live Racing page: the drivers running the telemetry collector right now whom the user may watch
// (src/lib/liveRacing.ts), as dots going round each track's map, and who may watch the user. Signed-in users only.
// Its 3D Virtual Circuit tab (docs/virtual-circuit.md) is beside it. Admins get the PTZ camera's buttons over the OBS video (docs/lighting/PTZ_CAMERA.md). Watch on a TV leads to the TV Link page, which pairs a TV for TV Broadcast Mode (src/app/tv/).
export default async function LiveRacingPage() {
  const user = await getCurrentUser();
  if (!user) redirect(withReturnTo('/login', '/live-racing'));
  const [language, enableAiFeatures, engine, reporterName] = await Promise.all([getLanguage(user), getEnableAiFeatures(), readEngineBedConfig(user.id), reporterNameFor(user)]);
  const dictionary = getDictionary(language);

  return (
    // The full width, with a small margin, like the My Sessions page, so the map and both side columns fit
    <section className="py-10 px-3 sm:px-4">
      <div className="w-full space-y-6">
        <div>
          <h1 className="text-3xl font-bold bg-gradient-to-r from-primary-strong via-primary to-primary-strong bg-clip-text text-transparent">
            {dictionary.nav.liveRacing}
          </h1>
          <p className="mt-2 text-muted-foreground">
            {dictionary.liveRacing.intro}{' '}
            <Link href="/tv/link" className="inline-flex items-center gap-1 text-primary hover:underline">
              <Tv size={16} aria-hidden />
              {dictionary.tv.watchOnTv}
            </Link>
          </p>
        </div>
        <LiveRacing announcers={enableAiFeatures && canUseVoiceAi(user)} reporter={reporterName} announcersMembersOnly={enableAiFeatures && !canUseVoiceAi(user)} engine={engine} ptzCamera={canUseLighting(user)} />
        <LiveRacingWatchers />
      </div>
    </section>
  );
}
