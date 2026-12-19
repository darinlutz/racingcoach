import Link from 'next/link';
import { redirect } from 'next/navigation';
import CancelSubscriptionButton from '@/components/CancelSubscriptionButton';
import ChangePasswordButton from '@/components/ChangePasswordButton';
import AiMemoryCard from '@/components/AiMemoryCard';
import CollectorKeyCard from '@/components/CollectorKeyCard';
import CountryPreference from '@/components/CountryPreference';
import DeleteAccountButton from '@/components/DeleteAccountButton';
import InCarCoachInstructionsCard from '@/components/InCarCoachInstructionsCard';
import LanguageSelect from '@/components/LanguageSelect';
import MyAiUsageCard from '@/components/MyAiUsageCard';
import NamePronunciationPreference from '@/components/NamePronunciationPreference';
import EngineerVoicesSection from '@/components/EngineerVoicesSection';
import RaceAnnouncersSection from '@/components/RaceAnnouncersSection';
import { reporterNameFor } from '@/lib/reporter/store';
import SpanishAccentSelect from '@/components/SpanishAccentSelect';
import ThemeToggle from '@/components/ThemeToggle';
import UnitsToggle from '@/components/UnitsToggle';
import { coachVoicesFor, elevenLabsGoldOnly, engineerVoicesFor, getCoachVoice, getEngineerVoices, SPANISH_ACCENTS } from '@/lib/coachVoice';
import { getCollectorKey } from '@/lib/collectorKeys';
import { DISCORD_INVITE_URL, getDiscordConnection } from '@/lib/discord';
import { listEngineAudioAssets } from '@/lib/engineAudioAssets';
import { fmt, LANGUAGE_LOCALES } from '@/lib/i18n/languages';
import { getDictionary } from '@/lib/i18n/server';
import {
  announcerVoicesFor,
  getNamePronunciation,
  getRaceAnnouncerSettings,
  MAX_NAME_PRONUNCIATION,
  MAX_RACE_ANNOUNCER_INSTRUCTIONS,
} from '@/lib/raceAnnouncer';
import { retentionClass, retentionDays } from '@/lib/lapRetentionRules';
import { readOwnAiLimits, readOwnAiUsage } from '@/lib/rateLimits';
import { canUseInCarCoach, canUseRaceStrategist, canUseVoiceAi, isAdmin } from '@/lib/roles';
import { getMemoryConsent } from '@/lib/memory/consent';
import { getConfig as getMemoryConfig } from '@/lib/memory/store';
import { getCurrentUser } from '@/lib/session';
import { getEnableAiFeatures, getShowPricing } from '@/lib/siteSettings';
import { canBuyAnything, getInCarCoachInstructions, MAX_IN_CAR_COACH_INSTRUCTIONS } from '@/lib/users';
import { ACCOUNT_STATUS, MEMBERSHIP_LEVEL } from '@/lib/accountStatus';
import EmailVerificationNotice from '@/components/EmailVerificationNotice';
import 'flag-icons/css/flag-icons.min.css';

// Each level's medal color
function levelBadgeClass(membershipLevel: string): string {
  switch (membershipLevel) {
    case MEMBERSHIP_LEVEL.gold:
      return 'bg-amber-400/15 text-amber-400';
    case MEMBERSHIP_LEVEL.silver:
      return 'bg-slate-300/15 text-slate-300';
    default:
      return 'bg-[#cd7f32]/15 text-[#cd7f32]';
  }
}

// The AI Memory card's state: the user's consent and whether customer capture is on (Memory Manager > System
// Settings). Never fails the page: a Memory Service that can't answer just hides the card.
async function readAiMemory(userId: number) {
  try {
    const [consent, config] = await Promise.all([getMemoryConsent(userId), getMemoryConfig()]);
    return { ...consent, captureOn: config.system.enabled && config.system.customerCaptureEnabled };
  } catch (error) {
    console.error('Account page: could not read AI Memory:', error);
    return null;
  }
}

// What /api/discord/* send back in ?discord= that's good news; the rest are problems
const DISCORD_OK = new Set(['disconnected']);

const selectClass =
  'w-full px-4 py-3 bg-card border border-border rounded-lg text-foreground focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary transition-colors';

export default async function AccountPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const user = await getCurrentUser();
  if (!user) redirect('/login');
  const t = getDictionary(user.preferredLanguage);
  const locale = LANGUAGE_LOCALES[user.preferredLanguage];
  const formatDate = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString(locale, { dateStyle: 'long' }) : '—');

  const { discord: discordResult, emailVerified: emailVerifiedResult, billing: billingResult, verifyEmail } = await searchParams;
  // Arrived from the email's confirmation link (GET /api/auth/verify-email)
  const justVerified = emailVerifiedResult === '1' && user.emailVerified;
  const needsEmailNotice = !user.emailVerified || justVerified || verifyEmail === '1';
  const reporterName = await reporterNameFor(user).catch(() => null);
  const discordText = typeof discordResult === 'string' ? t.account.discordMessages[discordResult] : undefined;
  const discordOk = typeof discordResult === 'string' && DISCORD_OK.has(discordResult);
  const [discord, collectorKey, inCarCoachInstructions, coachVoice, engineerVoices, raceAnnouncers, namePronunciation, engineAssets, showPricing, enableAiFeatures, aiUsage, aiLimits, aiMemory] = await Promise.all([
    getDiscordConnection(user.id),
    getCollectorKey(user.id),
    getInCarCoachInstructions(user.id),
    getCoachVoice(user.id),
    getEngineerVoices(user.id),
    getRaceAnnouncerSettings(user.id),
    getNamePronunciation(user.id),
    listEngineAudioAssets(),
    getShowPricing(),
    getEnableAiFeatures(),
    readOwnAiUsage(user.id),
    readOwnAiLimits(user),
    readAiMemory(user.id),
  ]);
  // Shown once customer capture is on; before that only to Admins (to check it), and always to anyone opted in, so
  // they can turn it off
  const showAiMemory = enableAiFeatures && aiMemory !== null && (aiMemory.captureOn || aiMemory.optedIn || isAdmin(user.role));
  const isSubscribed = user.accountStatus === ACCOUNT_STATUS.subscribed;
  // A canceled subscription keeps its end date: the end of the last paid period
  const showEndDate =
    user.subscriptionEndDate !== null &&
    (isSubscribed || user.accountStatus === ACCOUNT_STATUS.canceled);
  // Everyone but a current Gold subscriber has a plan to buy or upgrade to
  const canUpgrade = canBuyAnything(user);
  // The Admin page's Show Pricing hides View Membership Plans too, like the nav bar's Pricing link
  const showViewPlans = showPricing && canUpgrade;

  return (
    <>
    {needsEmailNotice && <EmailVerificationNotice email={user.emailAddress} verified={justVerified} />}
    <section className="py-12 px-4 bg-gradient-to-b from-background to-background flex justify-center">
      <div className="w-full max-w-2xl bg-secondary rounded-xl border border-border p-6 sm:p-8">
        <h1 className="text-3xl font-bold mb-2 bg-gradient-to-r from-primary-strong via-primary to-primary-strong bg-clip-text text-transparent">
          {t.account.title}
        </h1>
        <p className="text-muted-foreground mb-8">{t.account.intro}</p>

        <dl className="divide-y divide-border bg-card rounded-lg border border-border">
          <div className="flex justify-between gap-4 px-4 py-3">
            <dt className="text-sm font-medium text-muted-foreground">{t.account.email}</dt>
            <dd className="text-foreground font-medium text-right break-all">
              {user.emailAddress}
            </dd>
          </div>
          <div className="flex justify-between gap-4 px-4 py-3">
            <dt className="text-sm font-medium text-muted-foreground">{t.account.name}</dt>
            <dd className="text-foreground font-medium text-right">
              {user.userName}
            </dd>
          </div>
          <div className="flex justify-between items-center gap-4 px-4 py-3">
            <dt className="text-sm font-medium text-muted-foreground">{t.account.membershipLevel}</dt>
            <dd>
              <span
                className={`inline-block px-3 py-1 rounded-full text-sm font-medium ${levelBadgeClass(user.membershipLevel)}`}
              >
                {t.pricing.levelNames[user.membershipLevel] ?? user.membershipLevel}
              </span>
            </dd>
          </div>
          <div className="flex justify-between gap-4 px-4 py-3">
            <dt className="text-sm font-medium text-muted-foreground">{t.account.lapHistory}</dt>
            <dd className="text-foreground font-medium text-right">
              <Link href="/privacy#lap-telemetry-retention" className="hover:text-primary hover:underline">
                {fmt(t.account.lapHistoryValue, { days: retentionDays(retentionClass(user.membershipLevel, user.role)) })}
              </Link>
            </dd>
          </div>
          <div className="flex justify-between gap-4 px-4 py-3">
            <dt className="text-sm font-medium text-muted-foreground">{t.admin.role}</dt>
            <dd className="text-foreground font-medium text-right">
              {t.admin.roles[user.role] ?? user.role}
            </dd>
          </div>
          <div className="flex justify-between gap-4 px-4 py-3">
            <dt className="text-sm font-medium text-muted-foreground">{t.account.signupDate}</dt>
            <dd className="text-foreground font-medium text-right">
              {formatDate(user.signupDate)}
            </dd>
          </div>
          {showEndDate && (
            <div className="flex justify-between gap-4 px-4 py-3">
              <dt className="text-sm font-medium text-muted-foreground">{t.account.subscriptionEndDate}</dt>
              <dd className="text-foreground font-medium text-right">
                {formatDate(user.subscriptionEndDate)}
              </dd>
            </div>
          )}
        </dl>

        {/* Privacy & Data Rights (src/app/account/privacy/): see, download, correct or delete personal data */}
        <Link
          href="/account/privacy"
          className="mt-6 flex items-center justify-between gap-4 bg-card rounded-lg border border-border px-4 py-4 hover:border-primary transition-colors"
        >
          <span className="min-w-0">
            <span className="block font-medium text-foreground">{t.privacyRights.link}</span>
            <span className="block text-sm text-muted-foreground">{t.privacyRights.linkDescription}</span>
          </span>
          <span aria-hidden="true" className="shrink-0 text-primary">→</span>
        </Link>

        {/* Accounts made through Google sign-in have no password to change until Forgot Password sets one */}
        {user.hasPassword && <ChangePasswordButton />}

        {/* The site's language, including what the AI features answer in, Standard / Metric units, and Dark Mode / Light Mode */}
        <div className="mt-6 bg-card rounded-lg border border-border px-4 py-4">
          <h2 className="text-sm font-medium text-muted-foreground mb-3">{t.preferences.title}</h2>
          {/* How the Race Announcers say the user's name; hidden with them when Enable AI Features is off */}
          {enableAiFeatures && (
            <NamePronunciationPreference
              namePronunciation={namePronunciation}
              userName={user.userName}
              maxLength={MAX_NAME_PRONUNCIATION}
              className={selectClass}
            />
          )}
          <LanguageSelect id="preferredLanguage" className={selectClass} />
          <p className="mt-2 text-sm text-muted-foreground">{t.preferences.languageHint}</p>
          {/* The coach voice's Spanish accent, only for Spanish; hidden with the Coach voice when Enable AI Features is off */}
          {enableAiFeatures && (
            <SpanishAccentSelect
              spanishAccent={coachVoice.spanishAccent}
              spanishAccents={SPANISH_ACCENTS}
              className={selectClass}
            />
          )}
          <CountryPreference country={user.country} className={selectClass} />
          <div className="mt-5">
            <UnitsToggle />
          </div>
          <div className="mt-5">
            <ThemeToggle theme={user.theme} />
          </div>
        </div>

        {/* Linked Discord account */}
        <div className="mt-6 bg-card rounded-lg border border-border px-4 py-4">
          <h2 className="text-sm font-medium text-muted-foreground mb-3">{t.account.discord}</h2>
          {discordText && (
            <p
              className={`mb-3 p-3 rounded-lg text-sm ${
                discordOk ? 'bg-green-500/15 text-green-400' : 'bg-primary/15 border border-primary/40 text-red-300'
              }`}
            >
              {discordText}
            </p>
          )}
          {discord ? (
            <div className="flex items-center justify-between gap-4">
              <div className="flex items-center gap-3 min-w-0">
                {discord.avatarUrl && (
                  // eslint-disable-next-line @next/next/no-img-element -- small remote avatar, not worth configuring next/image for
                  <img src={discord.avatarUrl} alt="" width={40} height={40} className="w-10 h-10 rounded-full" />
                )}
                <div className="min-w-0">
                  <p className="text-foreground font-medium truncate">{discord.globalName ?? discord.username}</p>
                  <p className="text-sm text-muted-foreground truncate">
                    {fmt(t.account.discordLinked, { username: discord.username, date: formatDate(discord.connectedAt) })}
                  </p>
                </div>
              </div>
              <div className="flex shrink-0 flex-wrap justify-end gap-2">
                <a
                  href={DISCORD_INVITE_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-4 py-2 text-sm font-semibold rounded-lg text-white bg-[#5865F2] hover:bg-[#4752C4] transition-colors"
                >
                  {t.account.joinServer}
                </a>
                <form action="/api/discord/disconnect" method="POST">
                  <button
                    type="submit"
                    className="px-4 py-2 text-sm font-semibold rounded-lg text-foreground bg-card border border-border hover:border-primary hover:text-primary transition-colors"
                  >
                    {t.account.disconnect}
                  </button>
                </form>
              </div>
            </div>
          ) : (
            <div className="flex items-center justify-between gap-4">
              <p className="text-sm text-muted-foreground">{t.account.linkDiscord}</p>
              {/* A plain link: /api/discord/connect redirects to Discord, then on to the server invite */}
              <a
                href="/api/discord/connect"
                className="shrink-0 px-4 py-2 text-sm font-semibold rounded-lg text-white bg-[#5865F2] hover:bg-[#4752C4] transition-colors"
              >
                {t.account.connectDiscord}
              </a>
            </div>
          )}
        </div>

        <CollectorKeyCard initialKey={collectorKey} />

        {/* Hidden when the Admin page turns Enable AI Features off */}
        {enableAiFeatures && (
          <InCarCoachInstructionsCard
            instructions={inCarCoachInstructions}
            maxLength={MAX_IN_CAR_COACH_INSTRUCTIONS}
            voice={coachVoice.voice}
            voices={coachVoicesFor(user.preferredLanguage, coachVoice.spanishAccent, user)}
            spanishAccent={coachVoice.spanishAccent}
            available={canUseInCarCoach(user)}
            viewPlans={showViewPlans}
          >
            {/* The ElevenLabs voices are for Gold members (elevenLabsGoldOnly) */}
            {elevenLabsGoldOnly(user.preferredLanguage, coachVoice.spanishAccent, user) && (
              <p className="text-xs text-muted-foreground mb-5">{t.inCarCoach.goldVoices}</p>
            )}
            {/* The Setup Engineer's and Race Strategist's Driver Radio voices, for Silver and Gold members
                (canUseInCarCoach, as only they hear the engineers answer), the Race Strategist's for Gold members only
                (canUseRaceStrategist); anyone else is told why */}
            {canUseInCarCoach(user) ? (
              <EngineerVoicesSection
                setupEngineerVoice={engineerVoices.setupEngineer}
                raceStrategistVoice={engineerVoices.raceStrategist}
                setupEngineerVoices={engineerVoicesFor('setupEngineer', user.preferredLanguage, coachVoice.spanishAccent, user)}
                raceStrategistVoices={engineerVoicesFor('raceStrategist', user.preferredLanguage, coachVoice.spanishAccent, user)}
                raceStrategistAvailable={canUseRaceStrategist(user)}
              />
            ) : (
              <div className="mb-5 pb-4 border-b border-border">
                <h3 className="text-sm font-medium text-muted-foreground mb-1">{t.engineerVoices.title}</h3>
                <p className="text-sm text-muted-foreground">{t.engineerVoices.membersOnly}</p>
              </div>
            )}
            {/* The Race Announcers are for Silver and Gold members (canUseVoiceAi); anyone else is told why */}
            {canUseVoiceAi(user) ? (
              <RaceAnnouncersSection
                leadVoice={raceAnnouncers.leadVoice}
                colorVoice={raceAnnouncers.colorVoice}
                leadVoices={announcerVoicesFor('lead', user.preferredLanguage, coachVoice.spanishAccent, user)}
                colorVoices={announcerVoicesFor('color', user.preferredLanguage, coachVoice.spanishAccent, user)}
                reporterVoice={raceAnnouncers.reporterVoice}
                reporterVoices={reporterName ? announcerVoicesFor('reporter', user.preferredLanguage, coachVoice.spanishAccent, user) : null}
                instructions={raceAnnouncers.instructions}
                maxLength={MAX_RACE_ANNOUNCER_INSTRUCTIONS}
                broadcast={raceAnnouncers.broadcast}
                engineAssets={engineAssets.map(({ id, name }) => ({ id, name }))}
              />
            ) : (
              <div className="mb-5 pb-4 border-b border-border">
                <h3 className="text-sm font-medium text-muted-foreground mb-1">{t.raceAnnouncers.title}</h3>
                <p className="text-sm text-muted-foreground">{t.raceAnnouncers.membersOnly}</p>
              </div>
            )}
          </InCarCoachInstructionsCard>
        )}

        {showAiMemory && <AiMemoryCard optedInAt={aiMemory.optedInAt} adminPreview={!aiMemory.captureOn && isAdmin(user.role)} />}

        {enableAiFeatures && <MyAiUsageCard day={aiUsage.day} week={aiUsage.week} limits={aiLimits} />}

        {/* Where My Dashboard's Manage Subscription goes */}
        <div id="subscription" className="scroll-mt-24">
          {showViewPlans && (
            <Link
              href="/pricing"
              className="mt-8 block w-full px-6 py-3 rounded-lg font-semibold text-center text-white bg-gradient-to-r from-primary to-primary-strong hover:from-primary-strong hover:to-primary transition-colors"
            >
              {t.account.viewPlans}
            </Link>
          )}

          {/* Stripe's customer portal: the card and the invoices, for anyone who has paid (src/lib/billingPortal.ts) */}
          {user.stripeCustomerId && (
            <form action="/api/billing-portal" method="POST" className="mt-4">
              <button
                type="submit"
                data-track="manage-billing"
                className="block w-full px-6 py-3 rounded-lg font-semibold text-center text-foreground bg-card border border-border hover:border-primary transition-colors cursor-pointer"
              >
                {t.account.manageBilling}
              </button>
              <p className="mt-2 text-sm text-muted-foreground">{t.account.manageBillingHint}</p>
            </form>
          )}
          {billingResult === 'unavailable' && (
            <p role="alert" className="mt-3 p-3 rounded-lg text-sm bg-primary/15 border border-primary/40 text-foreground">
              {t.account.billingUnavailable}
            </p>
          )}

          {isSubscribed && <CancelSubscriptionButton />}
        </div>

        {/* Admins can't delete their account (the API refuses too) */}
        {!isAdmin(user.role) && <DeleteAccountButton isSubscribed={isSubscribed} hasPassword={user.hasPassword} />}
      </div>
    </section>
    </>
  );
}
