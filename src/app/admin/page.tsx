import Link from 'next/link';
import { notFound } from 'next/navigation';
import AdminNav from '@/components/AdminNav';
import AdminSection, { AdminSectionsProvider, type AdminSectionKey } from '@/components/AdminSection';
import AdminTimeZone from '@/components/AdminTimeZone';
import AiModelCostTable from '@/components/AiModelCostTable';
import AiModelManager from '@/components/AiModelManager';
import LiveVideoControl from '@/components/LiveVideoControl';
import EngineAudioLibrary from '@/components/EngineAudioLibrary';
import ElevenLabsVoiceManager from '@/components/ElevenLabsVoiceManager';
import CollectorLogsViewer from '@/components/CollectorLogsViewer';
import LapRetentionRuns from '@/components/LapRetentionRuns';
import RateLimitManager from '@/components/RateLimitManager';
import MonitoringCard from '@/components/MonitoringCard';
import { readSpendToday } from '@/lib/spendMonitor';
import { readRecentErrors } from '@/lib/errorMonitor';
import SiteSettingsManager from '@/components/SiteSettingsManager';
import PrivacyRequestsLinkCard from '@/components/PrivacyRequestsLinkCard';
import SubscribersLinkCard from '@/components/SubscribersLinkCard';
import { lightingEnabled } from '@/lib/lighting/devices';
import EngineeringKnowledgeManager from '@/components/EngineeringKnowledgeManager';
import CarModelAssetManager from '@/components/CarModelAssetManager';
import CarViewAssetManager from '@/components/CarViewAssetManager';
import UserRoleManager from '@/components/UserRoleManager';
import {
  ACTIVITY_PAGE_SIZE,
  activityFilterParams,
  type ActivityFilters,
  type CountedItem,
  dateInZone,
  describeUserAgent,
  listUsersForAdmin,
  MAX_EXPORT_ROWS,
  parseActivityFilters,
  readActivityReport,
} from '@/lib/activityReport';
import { getAiModels } from '@/lib/aiModels';
import { lapRetentionDryRun, readLapRetentionRuns } from '@/lib/lapRetention';
import { fmt, LANGUAGE_LOCALES } from '@/lib/i18n/languages';
import { getRateLimitSettings, listOverrides, readAverageCallTokens } from '@/lib/rateLimits';
import { getDictionary } from '@/lib/i18n/server';
import { isAdmin } from '@/lib/roles';
import { getCurrentUser } from '@/lib/session';
import { getEnableAiFeatures, getShowPricing, getShowProDriverLesson } from '@/lib/siteSettings';
import { meteredServicesOn } from '@/lib/meteredServices';
import { readRequestCounts } from '@/lib/privacyRequests';

// The site owner's Admin page: a link to Subscribers (src/app/admin/subscribers/), Site Settings (src/components/SiteSettingsManager.tsx), AI Model Control
// (src/components/AiModelManager.tsx; Local AI Server Mode, AI Inference Monitoring and the Local AI Test Console are on
// the AI Lab page, src/app/model-learning/), AI Model Costs (src/components/AiModelCostTable.tsx), Rate Limiting (src/components/RateLimitManager.tsx), Engine Sounds (src/components/EngineAudioLibrary.tsx), User Roles (src/components/UserRoleManager.tsx), Collector Logs
// (src/components/CollectorLogsViewer.tsx), then racingcoach."ActivityLog",
// every page view and click, filtered through the URL (so a filtered view can be bookmarked), with totals,
// the top pages and controls, and a CSV export.
// Only for the Admin role; anyone else gets a 404, so the page's existence isn't advertised.
// Every section is an AdminSection, closed until opened from its bar or its link in AdminNav at the top: a new section
// gets a key in ADMIN_SECTIONS and its name in the dictionaries' admin.nav.sections.

// The page's sections, in order (AdminNav's links and AdminSection's keys): each closed until opened
const ADMIN_SECTIONS: AdminSectionKey[] = [
  'subscribers', 'privacy', 'lighting', 'trackMaps', 'broadcastCameras', 'driverRating', 'visualCoaching', 'raceDirector', 'aiAvatars', 'expertReferences', 'siteSettings', 'monitoring', 'aiModels',
  'aiCosts', 'rateLimits', 'engineSounds', 'elevenLabsVoices', 'broadcastIntelligence', 'liveRadio', 'agentStudio', 'liveVideo', 'userRoles',
  'lapRetention', 'engineeringKnowledge', 'carDrawings', 'carModels', 'collectorLogs', 'activity',
];
// Address parameters that aren't the Activity Log's filters
const NOT_ACTIVITY_PARAMS = new Set(['tz', 'logUser', 'logRun']);

const inputClass =
  'w-full px-3 py-2 bg-card border border-border rounded-lg text-foreground text-sm focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary transition-colors';
const labelClass = 'block text-xs font-medium text-muted-foreground mb-1';
const filterLink = 'text-foreground hover:text-primary underline decoration-border underline-offset-2 transition-colors';

export default async function AdminPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const user = await getCurrentUser();
  if (!user || !isAdmin(user.role)) notFound();

  const params = await searchParams;
  const filters = parseActivityFilters(params);
  const t = getDictionary(user.preferredLanguage);
  const a = t.admin;
  const locale = LANGUAGE_LOCALES[user.preferredLanguage];
  const [report, users, showPricing, showProDriverLesson, enableAiFeatures, meteredServices, aiModels, rateLimits, rateLimitOverrides, averageCallTokens, retentionRuns, privacyCounts] = await Promise.all([
    readActivityReport(filters),
    listUsersForAdmin(),
    getShowPricing(),
    getShowProDriverLesson(),
    getEnableAiFeatures(),
    meteredServicesOn(),
    getAiModels(),
    getRateLimitSettings(),
    listOverrides(),
    readAverageCallTokens(),
    readLapRetentionRuns(),
    readRequestCounts(),
  ]);
  const { summary, topPages, topClicks, rows } = report;
  // The Monitoring section: shown even when one of them can't be read
  const [spendToday, serverErrors] = await Promise.all([
    readSpendToday().catch(() => null),
    readRecentErrors().catch(() => []),
  ]);

  // A filtered view opens its section, so applying filters or following a link in it doesn't close it
  const initiallyOpen: AdminSectionKey[] = [
    ...(Object.keys(params).some((key) => !NOT_ACTIVITY_PARAMS.has(key)) ? (['activity'] as const) : []),
    ...(params.logUser || params.logRun ? (['collectorLogs'] as const) : []),
  ];

  const href = (changes: Partial<ActivityFilters>) => `/admin?${activityFilterParams(filters, changes)}`;
  const number = (n: number) => n.toLocaleString(locale);
  const formatTime = new Intl.DateTimeFormat(locale, { timeZone: filters.timeZone, dateStyle: 'medium', timeStyle: 'medium' });
  const today = dateInZone(filters.timeZone);
  const first = summary.events === 0 ? 0 : (filters.page - 1) * ACTIVITY_PAGE_SIZE + 1;
  const last = Math.min(filters.page * ACTIVITY_PAGE_SIZE, summary.events);

  const presets = [
    { label: a.today, from: today, to: today },
    { label: a.last7, from: dateInZone(filters.timeZone, 6), to: null },
    { label: a.last30, from: dateInZone(filters.timeZone, 29), to: null },
    { label: a.allTime, from: null, to: null },
  ];
  const stats = [
    { label: a.events, value: summary.events },
    { label: a.pageViews, value: summary.pageViews },
    { label: a.clicks, value: summary.clicks },
    { label: a.users, value: summary.users },
    { label: a.visitors, value: summary.visitors },
    { label: a.sessions, value: summary.sessions },
  ];

  return (
    // The admin's own clicks here would only pile up rows about filtering the log
    <section data-no-track className="py-10 px-4">
      <AdminTimeZone current={typeof params.tz === 'string' ? params.tz : null} />
      <AdminSectionsProvider keys={ADMIN_SECTIONS} initiallyOpen={initiallyOpen}>
      <div className="site-container space-y-4">
        <h1 className="text-3xl font-bold bg-gradient-to-r from-primary-strong via-primary to-primary-strong bg-clip-text text-transparent">
          {a.pageTitle}
        </h1>

        <AdminNav sections={ADMIN_SECTIONS} />

        <AdminSection section="subscribers">
          <SubscribersLinkCard t={t.subscribers} timeZone={filters.timeZone} />
        </AdminSection>

        <AdminSection section="privacy">
          <PrivacyRequestsLinkCard t={t.privacyAdmin} counts={privacyCounts} />
        </AdminSection>

        {/* Lighting Control (src/app/admin/lighting/, docs/lighting/README.md); off with LIGHTING_CONTROL=off */}
        <AdminSection section="lighting">
          <div className="bg-secondary rounded-xl border border-border p-4 sm:p-6 flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-xl font-bold text-foreground">{t.lightingControl.title}</h2>
              <p className="text-sm text-muted-foreground">{lightingEnabled() ? t.lightingControl.adminLinkHint : 'LIGHTING_CONTROL=off'}</p>
            </div>
            {lightingEnabled() && (
              <Link href="/admin/lighting" className="px-5 py-2 rounded-lg text-sm font-semibold text-white bg-primary hover:bg-primary-strong transition-colors">
                {t.lightingControl.open}
              </Link>
            )}
          </div>
        </AdminSection>

        {/* Track Map Manager (src/app/admin/track-maps/, docs/track-3d-analysis.md): 3D Track Analysis's calibrations */}
        <AdminSection section="trackMaps">
          <div className="bg-secondary rounded-xl border border-border p-4 sm:p-6 flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-xl font-bold text-foreground">{t.track3d.manager.title}</h2>
              <p className="text-sm text-muted-foreground">{t.track3d.manager.adminLinkHint}</p>
            </div>
            <Link href="/admin/track-maps" className="px-5 py-2 rounded-lg text-sm font-semibold text-white bg-primary hover:bg-primary-strong transition-colors">
              {t.track3d.manager.open}
            </Link>
          </div>
          <div className="mt-4 bg-secondary rounded-xl border border-border p-4 sm:p-6 flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-xl font-bold text-foreground">{t.track3d.mapServices.title}</h2>
              <p className="text-sm text-muted-foreground">{t.track3d.mapServices.adminLinkHint}</p>
            </div>
            <Link href="/admin/map-services" className="px-5 py-2 rounded-lg text-sm font-semibold text-white bg-primary hover:bg-primary-strong transition-colors">
              {t.track3d.mapServices.open}
            </Link>
          </div>
        </AdminSection>

        {/* 3D Camera Manager (src/app/admin/broadcast-cameras/, docs/broadcast-cameras.md): Live Racing's 3D cameras */}
        <AdminSection section="broadcastCameras">
          <div className="bg-secondary rounded-xl border border-border p-4 sm:p-6 flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-xl font-bold text-foreground">{t.broadcastCameras.title}</h2>
              <p className="text-sm text-muted-foreground">{t.broadcastCameras.adminLinkHint}</p>
            </div>
            <Link href="/admin/broadcast-cameras" className="px-5 py-2 rounded-lg text-sm font-semibold text-white bg-primary hover:bg-primary-strong transition-colors">
              {t.broadcastCameras.open}
            </Link>
          </div>
        </AdminSection>

        {/* Driver Rating (src/app/admin/driver-rating/, docs/driver-rating.md): rollout, scoring, inspector, recalculation */}
        <AdminSection section="driverRating">
          <div className="bg-secondary rounded-xl border border-border p-4 sm:p-6 flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-xl font-bold text-foreground">{t.driverRating.admin.title}</h2>
              <p className="text-sm text-muted-foreground">{t.driverRating.admin.adminLinkHint}</p>
            </div>
            <Link href="/admin/driver-rating" className="px-5 py-2 rounded-lg text-sm font-semibold text-white bg-primary hover:bg-primary-strong transition-colors">
              {t.driverRating.admin.open}
            </Link>
          </div>
        </AdminSection>

        {/* Visual Coaching (src/app/admin/visual-coaching/, docs/visual-coaching.md): entitlements, costs, templates, inspector */}
        <AdminSection section="visualCoaching">
          <div className="bg-secondary rounded-xl border border-border p-4 sm:p-6 flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-xl font-bold text-foreground">{t.visualCoaching.admin.title}</h2>
              <p className="text-sm text-muted-foreground">{t.visualCoaching.admin.adminLinkHint}</p>
            </div>
            <Link href="/admin/visual-coaching" className="px-5 py-2 rounded-lg text-sm font-semibold text-white bg-primary hover:bg-primary-strong transition-colors">
              {t.visualCoaching.admin.open}
            </Link>
          </div>
        </AdminSection>

        {/* AI Race Director (src/app/admin/race-director/, docs/ai-race-director.md): who has it, retention and storage */}
        <AdminSection section="raceDirector">
          <div className="bg-secondary rounded-xl border border-border p-4 sm:p-6 flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-xl font-bold text-foreground">{t.raceDirector.admin.title}</h2>
              <p className="text-sm text-muted-foreground">{t.raceDirector.admin.adminLinkHint}</p>
            </div>
            <Link href="/admin/race-director" className="px-5 py-2 rounded-lg text-sm font-semibold text-white bg-primary hover:bg-primary-strong transition-colors">
              {t.raceDirector.admin.open}
            </Link>
          </div>
        </AdminSection>

        {/* AI Avatars (src/app/admin/ai-avatars/, docs/ai-avatars.md): Runway status, usage, costs and limits */}
        <AdminSection section="aiAvatars">
          <div className="bg-secondary rounded-xl border border-border p-4 sm:p-6 flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-xl font-bold text-foreground">{t.avatars.admin.title}</h2>
              <p className="text-sm text-muted-foreground">{t.avatars.admin.adminLinkHint}</p>
            </div>
            <Link href="/admin/ai-avatars" className="px-5 py-2 rounded-lg text-sm font-semibold text-white bg-primary hover:bg-primary-strong transition-colors">
              {t.avatars.admin.open}
            </Link>
          </div>
        </AdminSection>

        {/* Expert References (src/app/admin/expert-references/, docs/expert-references.md): VRS reference laps */}
        <AdminSection section="expertReferences">
          <div className="bg-secondary rounded-xl border border-border p-4 sm:p-6 flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-xl font-bold text-foreground">{t.expertReferences.title}</h2>
              <p className="text-sm text-muted-foreground">{t.expertReferences.adminLinkHint}</p>
            </div>
            <Link href="/admin/expert-references" className="px-5 py-2 rounded-lg text-sm font-semibold text-white bg-primary hover:bg-primary-strong transition-colors">
              {t.expertReferences.open}
            </Link>
          </div>
        </AdminSection>

        <AdminSection section="siteSettings">
          <SiteSettingsManager showPricing={showPricing} showProDriverLesson={showProDriverLesson} enableAiFeatures={enableAiFeatures} meteredServices={meteredServices} />
        </AdminSection>

        <AdminSection section="monitoring">
          <MonitoringCard t={a} spend={spendToday} errors={serverErrors} locale={locale} timeZone={filters.timeZone} />
        </AdminSection>

        <AdminSection section="aiModels">
          <AiModelManager models={aiModels} />
        </AdminSection>

        <AdminSection section="aiCosts">
          <AiModelCostTable t={a} locale={locale} measured={averageCallTokens} />
        </AdminSection>

        <AdminSection section="rateLimits">
          <RateLimitManager settings={rateLimits} overrides={rateLimitOverrides} users={users} timeZone={filters.timeZone} />
        </AdminSection>

        <AdminSection section="engineSounds">
          <EngineAudioLibrary />
        </AdminSection>

        {/* The ElevenLabs voices of each role and language (src/lib/elevenLabsVoices.ts) */}
        <AdminSection section="elevenLabsVoices">
          <ElevenLabsVoiceManager />
        </AdminSection>

        {/* The Broadcast Intelligence Engine's own page (docs/broadcast-intelligence.md) */}
        <AdminSection section="broadcastIntelligence">
          <div className="bg-secondary rounded-xl border border-border p-4 sm:p-6 flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-xl font-bold text-foreground">{t.broadcastIntel.title}</h2>
              <p className="text-sm text-muted-foreground">{t.broadcastIntel.adminLinkHint}</p>
            </div>
            <Link href="/admin/broadcast-intelligence" className="px-5 py-2 rounded-lg text-sm font-semibold text-white bg-primary hover:bg-primary-strong transition-colors">
              {t.broadcastIntel.open}
            </Link>
          </div>
        </AdminSection>

        {/* Live Radio's Intelligent Radio Decision Engine: settings and the decision log (docs/live-radio.md) */}
        <AdminSection section="liveRadio">
          <div className="bg-secondary rounded-xl border border-border p-4 sm:p-6 flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-xl font-bold text-foreground">{t.liveRadio.admin.title}</h2>
              <p className="text-sm text-muted-foreground">{t.liveRadio.admin.linkHint}</p>
            </div>
            <Link href="/admin/live-radio" className="px-5 py-2 rounded-lg text-sm font-semibold text-white bg-primary hover:bg-primary-strong transition-colors">
              {t.liveRadio.admin.open}
            </Link>
          </div>
        </AdminSection>

        {/* Agent Studio: multi-agent workflows, the agent registry, live execution and evaluation (docs/agent-studio.md) */}
        <AdminSection section="agentStudio">
          <div className="bg-secondary rounded-xl border border-border p-4 sm:p-6 flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-xl font-bold text-foreground">{t.agentStudio.title}</h2>
              <p className="text-sm text-muted-foreground">{t.agentStudio.linkHint}</p>
            </div>
            <Link href="/admin/agent-studio" className="px-5 py-2 rounded-lg text-sm font-semibold text-white bg-primary hover:bg-primary-strong transition-colors">
              {t.agentStudio.open}
            </Link>
          </div>
        </AdminSection>

        <AdminSection section="liveVideo">
          <LiveVideoControl />
        </AdminSection>

        <AdminSection section="userRoles">
          <UserRoleManager users={users} currentUserId={user.id} />
        </AdminSection>

        <AdminSection section="lapRetention">
          <LapRetentionRuns
            t={a.lapRetention}
            runs={retentionRuns}
            dryRun={lapRetentionDryRun()}
            locale={locale}
            timeZone={filters.timeZone}
          />
        </AdminSection>

        <AdminSection section="engineeringKnowledge">
          <EngineeringKnowledgeManager />
        </AdminSection>

        {/* The engineering car drawings and their review (docs/car-views.md) */}
        <AdminSection section="carDrawings">
          <CarViewAssetManager />
        </AdminSection>
        {/* The 3D car models and their review (docs/car-models.md) */}
        <AdminSection section="carModels">
          <div className="mb-3">
            <Link href="/admin/car-enhancement-studio" className="inline-block px-5 py-2 rounded-lg text-sm font-semibold border border-border hover:bg-card">{t.carEnhancement.title}</Link>
          </div>
          <CarModelAssetManager />
        </AdminSection>

        <AdminSection section="collectorLogs">
          <CollectorLogsViewer
            initialUser={typeof params.logUser === 'string' ? params.logUser : null}
            initialRun={typeof params.logRun === 'string' ? params.logRun : null}
            timeZone={filters.timeZone}
            locale={locale}
          />
        </AdminSection>

        <AdminSection section="activity">
          <div className="space-y-6">
            <div>
              <h2 className="text-xl font-bold text-foreground mb-1">{a.title}</h2>
              <p className="text-sm text-muted-foreground">{fmt(a.intro, { timeZone: filters.timeZone })}</p>
            </div>

            {/* Filters: a plain GET form, so every view has its own URL */}
            <form action="/admin" method="get" className="bg-secondary rounded-xl border border-border p-4 sm:p-6 space-y-4">
              <input type="hidden" name="tz" value={filters.timeZone} />
              {filters.visitorId && <input type="hidden" name="visitor" value={filters.visitorId} />}
              {filters.sessionId && <input type="hidden" name="session" value={filters.sessionId} />}

              <div className="flex flex-wrap gap-2">
                {presets.map((preset) => {
                  const active = preset.from === filters.from && preset.to === filters.to;
                  return (
                    <Link
                      key={preset.label}
                      href={href({ from: preset.from, to: preset.to })}
                      className={`px-3 py-1.5 rounded-full text-sm font-medium border transition-colors ${
                        active ? 'bg-primary/15 border-primary text-primary' : 'border-border text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      {preset.label}
                    </Link>
                  );
                })}
              </div>

              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <div>
                  <label htmlFor="from" className={labelClass}>{a.from}</label>
                  <input id="from" name="from" type="date" defaultValue={filters.from ?? ''} className={inputClass} />
                </div>
                <div>
                  <label htmlFor="to" className={labelClass}>{a.to}</label>
                  <input id="to" name="to" type="date" defaultValue={filters.to ?? ''} className={inputClass} />
                </div>
                <div>
                  <label htmlFor="user" className={labelClass}>{a.user}</label>
                  <select id="user" name="user" defaultValue={filters.user ?? ''} className={inputClass}>
                    <option value="">{a.everyone}</option>
                    <option value="anonymous">{a.anonymous}</option>
                    <option value="signed-in">{a.signedIn}</option>
                    {users.map((u) => (
                      <option key={u.id} value={String(u.id)}>
                        {u.userName} ({u.emailAddress})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="type" className={labelClass}>{a.event}</label>
                  <select id="type" name="type" defaultValue={filters.eventType ?? ''} className={inputClass}>
                    <option value="">{a.allEvents}</option>
                    <option value="page_view">{a.pageViews}</option>
                    <option value="click">{a.clicks}</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="path" className={labelClass}>{a.pageContains}</label>
                  <input id="path" name="path" defaultValue={filters.path ?? ''} placeholder={a.pagePlaceholder} className={inputClass} />
                </div>
                <div>
                  <label htmlFor="q" className={labelClass}>{a.searchContains}</label>
                  <input id="q" name="q" defaultValue={filters.search ?? ''} placeholder={a.searchPlaceholder} className={inputClass} />
                </div>
                <div>
                  <label htmlFor="ip" className={labelClass}>{a.ipAddress}</label>
                  <input id="ip" name="ip" defaultValue={filters.ipAddress ?? ''} className={inputClass} />
                </div>
                <label className="flex items-center gap-2 text-sm text-foreground self-end pb-2">
                  <input type="checkbox" name="admins" value="include" defaultChecked={filters.includeAdmins} className="accent-primary" />
                  {a.includeAdmins}
                </label>
              </div>

              {(filters.visitorId || filters.sessionId) && (
                <div className="flex flex-wrap gap-2">
                  {filters.visitorId && (
                    <Link href={href({ visitorId: null })} title={a.removeFilter} className="px-3 py-1 rounded-full text-sm bg-primary/15 text-primary">
                      {fmt(a.visitorChip, { id: filters.visitorId.slice(0, 8) })} ✕
                    </Link>
                  )}
                  {filters.sessionId && (
                    <Link href={href({ sessionId: null })} title={a.removeFilter} className="px-3 py-1 rounded-full text-sm bg-primary/15 text-primary">
                      {fmt(a.sessionChip, { id: filters.sessionId.slice(0, 8) })} ✕
                    </Link>
                  )}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-3">
                <button type="submit" className="px-5 py-2 rounded-lg text-sm font-semibold text-white bg-primary hover:bg-primary-strong transition-colors">
                  {a.apply}
                </button>
                <Link href={`/admin?tz=${encodeURIComponent(filters.timeZone)}`} className="px-5 py-2 rounded-lg text-sm font-semibold border border-border text-foreground hover:border-primary transition-colors">
                  {a.reset}
                </Link>
                <a
                  href={`/api/admin/activity/export?${activityFilterParams(filters)}`}
                  className="px-5 py-2 rounded-lg text-sm font-semibold border border-border text-foreground hover:border-primary transition-colors"
                >
                  {a.exportCsv}
                </a>
                <span className="text-xs text-muted-foreground">{fmt(a.exportNote, { max: number(MAX_EXPORT_ROWS) })}</span>
              </div>
            </form>

            {/* Totals for the filtered rows */}
            <div className="grid gap-3 grid-cols-2 sm:grid-cols-3 lg:grid-cols-6">
              {stats.map((stat) => (
                <div key={stat.label} className="bg-secondary rounded-xl border border-border px-4 py-3">
                  <p className="text-xs font-medium text-muted-foreground">{stat.label}</p>
                  <p className="text-2xl font-bold text-foreground tabular-nums">{number(stat.value)}</p>
                </div>
              ))}
            </div>

            <div className="grid gap-4 lg:grid-cols-2">
              <TopList
                title={a.topPages}
                items={topPages}
                empty={a.nothingYet}
                number={number}
                linkFor={(name) => href({ path: name, eventType: 'page_view' })}
              />
              <TopList
                title={a.topClicks}
                items={topClicks}
                empty={a.nothingYet}
                number={number}
                linkFor={(name) => href({ search: name, eventType: 'click' })}
              />
            </div>

            {/* The rows themselves, newest first */}
            <div className="bg-secondary rounded-xl border border-border overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-card text-left text-xs text-muted-foreground">
                    <tr>
                      {[a.time, a.user, a.event, a.page, a.clicked, a.device, a.ipAddress, a.session].map((heading) => (
                        <th key={heading} className="px-3 py-2 font-medium whitespace-nowrap">{heading}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {rows.length === 0 && (
                      <tr>
                        <td colSpan={8} className="px-3 py-8 text-center text-muted-foreground">{a.noRows}</td>
                      </tr>
                    )}
                    {rows.map((row) => {
                      const device = describeUserAgent(row.userAgent);
                      return (
                        <tr key={row.id} className="align-top">
                          <td className="px-3 py-2 whitespace-nowrap text-muted-foreground tabular-nums">
                            {formatTime.format(new Date(row.occurredAt))}
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            {row.userId !== null ? (
                              <Link href={href({ user: String(row.userId) })} title={`${a.onlyUser}: ${row.emailAddress ?? ''}`} className={filterLink}>
                                {row.userName ?? `#${row.userId}`}
                              </Link>
                            ) : (
                              <Link href={href({ visitorId: row.visitorId })} title={a.onlyVisitor} className="text-muted-foreground hover:text-primary transition-colors">
                                {a.anonymousUser} · {row.visitorId.slice(0, 8)}
                              </Link>
                            )}
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            <span
                              className={`inline-block px-2 py-0.5 rounded-full text-xs font-medium ${
                                row.eventType === 'click' ? 'bg-primary/15 text-primary' : 'bg-card text-muted-foreground border border-border'
                              }`}
                            >
                              {row.eventType === 'click' ? a.click : a.pageView}
                            </span>
                          </td>
                          <td className="px-3 py-2 max-w-[260px]">
                            <p className="truncate text-foreground" title={row.pageTitle ? `${row.path}\n${row.pageTitle}` : row.path}>
                              {row.path}
                            </p>
                            {row.eventType === 'page_view' && row.referrer && (
                              <p className="truncate text-xs text-muted-foreground" title={row.referrer}>
                                {fmt(a.cameFrom, { referrer: row.referrer })}
                              </p>
                            )}
                          </td>
                          <td className="px-3 py-2 max-w-[280px]">
                            {row.eventType === 'click' && (
                              <>
                                <p className="truncate text-foreground" title={row.label ?? undefined}>
                                  {row.label ?? row.elementId ?? '—'}
                                </p>
                                <p className="truncate text-xs text-muted-foreground" title={row.targetHref ?? row.elementId ?? undefined}>
                                  {[row.element, row.targetHref ? `→ ${row.targetHref}` : row.elementId && row.label ? `#${row.elementId}` : null]
                                    .filter(Boolean)
                                    .join(' ')}
                                </p>
                              </>
                            )}
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap text-muted-foreground" title={row.userAgent ?? undefined}>
                            <p>{device ?? '—'}</p>
                            {row.viewportWidth && row.viewportHeight && (
                              <p className="text-xs tabular-nums">
                                {row.viewportWidth}×{row.viewportHeight}
                                {row.language ? ` · ${row.language}` : ''}
                              </p>
                            )}
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap tabular-nums">
                            {row.ipAddress ? (
                              <Link href={href({ ipAddress: row.ipAddress })} title={a.onlyIp} className={filterLink}>
                                {row.ipAddress}
                              </Link>
                            ) : (
                              '—'
                            )}
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap font-mono text-xs">
                            <Link href={href({ sessionId: row.sessionId })} title={a.onlySession} className={filterLink}>
                              {row.sessionId.slice(0, 8)}
                            </Link>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-t border-border text-sm">
                <span className="text-muted-foreground">
                  {fmt(a.showing, { first: number(first), last: number(last), total: number(summary.events) })}
                </span>
                <div className="flex gap-2">
                  {filters.page > 1 && (
                    <Link href={href({ page: filters.page - 1 })} className="px-4 py-1.5 rounded-lg border border-border hover:border-primary transition-colors">
                      {a.previous}
                    </Link>
                  )}
                  {last < summary.events && (
                    <Link href={href({ page: filters.page + 1 })} className="px-4 py-1.5 rounded-lg border border-border hover:border-primary transition-colors">
                      {a.next}
                    </Link>
                  )}
                </div>
              </div>
            </div>
          </div>
        </AdminSection>
      </div>
      </AdminSectionsProvider>
    </section>
  );
}

// Top 10 list with bars scaled to the largest count; each name filters the table to it
function TopList({
  title,
  items,
  empty,
  number,
  linkFor,
}: {
  title: string;
  items: CountedItem[];
  empty: string;
  number: (n: number) => string;
  linkFor: (name: string) => string;
}) {
  const max = Math.max(1, ...items.map((item) => item.count));
  return (
    <div className="bg-secondary rounded-xl border border-border p-4">
      <h2 className="text-sm font-medium text-muted-foreground mb-3">{title}</h2>
      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">{empty}</p>
      ) : (
        <ol className="space-y-2">
          {items.map((item) => (
            <li key={item.name}>
              <div className="flex justify-between gap-3 text-sm">
                <Link href={linkFor(item.name)} className="truncate text-foreground hover:text-primary transition-colors" title={item.name}>
                  {item.name}
                </Link>
                <span className="text-muted-foreground tabular-nums">{number(item.count)}</span>
              </div>
              <div className="mt-1 h-1.5 rounded-full bg-card">
                <div className="h-1.5 rounded-full bg-primary" style={{ width: `${(item.count / max) * 100}%` }} />
              </div>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
