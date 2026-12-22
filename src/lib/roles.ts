// Values of racingcoach."Users".role. Only imports accountStatus.ts (also dependency-free) so client components can
// use it. Subscriptions are tracked by account_status, not by role. Admins set roles on the Admin page.
import { MEMBERSHIP_LEVEL } from './accountStatus';

export const ROLES = {
  admin: 'Admin',
  coach: 'Coach',
  user: 'User',
} as const;

export type Role = (typeof ROLES)[keyof typeof ROLES];

// In the order the Admin page's role box lists them
export const ROLE_VALUES: readonly Role[] = [ROLES.admin, ROLES.coach, ROLES.user];

export const isRole = (value: unknown): value is Role => ROLE_VALUES.includes(value as Role);

export const isAdmin = (role: string | null | undefined) => role === ROLES.admin;

// Coaches and Admins can open every driver's recorded laps; Users only their own and Coaches' (LapViewer in
// collectorLaps.ts)
export const canSeeAllLaps = (role: string | null | undefined) => role === ROLES.admin || role === ROLES.coach;

// Coaches and Admins see the Coach page and write the AI Coach Instructions
export const canCoach = (role: string | null | undefined) => role === ROLES.admin || role === ROLES.coach;

// Coaches and Admins add, edit and delete cars on the Cars & Tracks page's Cars tab; Users can only look at theirs
export const canEditCars = canCoach;

// Coaches and Admins see the Subscribers page (src/app/admin/subscribers/), linked from the Admin and Coach pages
export const canSeeSubscribers = canCoach;

// Subscriber library. Staff manage uploads separately on the Coach page.
export const canUseExpertLaps = (user: { membershipLevel: string }) =>
  user.membershipLevel === MEMBERSHIP_LEVEL.silver || user.membershipLevel === MEMBERSHIP_LEVEL.gold;

// The In-Car AI Coach is for Silver and Gold members (and Admins): the collector's /api/collector/in-car-coach and
// the Account page's In-Car AI Coach Instructions
export const canUseInCarCoach = (user: { membershipLevel: string; role: string }) =>
  user.role === ROLES.admin ||
  user.membershipLevel === MEMBERSHIP_LEVEL.silver ||
  user.membershipLevel === MEMBERSHIP_LEVEL.gold;

// The Race Announcers (Live Racing and TV Broadcast Mode), Live Racing's Hold to Talk voice messages and Driver Radio
// are for the same members, as each makes AI or speech calls all race long
export const canUseVoiceAi = canUseInCarCoach;

// The ElevenLabs voices (the RaceCoach voice, also the Race Engineer's, the Setup Engineer's and Race Strategist's, and
// the Lead and Color Announcers', in every language: GOLD_VOICE_LANGUAGES in src/lib/elevenLabs.ts) are for Gold members
// and Admins; everyone else picks from the Chirp voices
export const canUseGoldVoices = (user: { membershipLevel: string; role: string }) =>
  user.role === ROLES.admin || user.membershipLevel === MEMBERSHIP_LEVEL.gold;

// The Race Strategist (Driver Radio's pit strategy and fuel answers, src/lib/raceStrategist.ts) is for Gold members and
// Admins; a Silver member's strategy question gets a fixed line from the Race Engineer instead (coachSpeech.strategistGoldOnly)
export const canUseRaceStrategist = canUseGoldVoices;

// Visual Coaching (docs/visual-coaching.md) is for Gold members and Admins. A Gold member's lessons compare with
// published expert references only (listCoachingReferences in src/lib/expertReferences/store.ts); editing the
// teaching levels stays an Admin's
export const canUseVisualCoaching = canUseGoldVoices;

// Lap Compare's Provide summary (the AI Lap Summary, /api/lap-summary) is for every signed-in member, Bronze included
// (it counts against their AI limit like any AI call). Kept as a rule so a level can be left out again: anyone it
// refuses sees the checkbox disabled, with a tooltip saying why, and the route answers 403 membershipRequired
export const canUseLapSummary = (user: { membershipLevel: string; role: string }) => Boolean(user);

// How many of the newest stints (sessions) Debrief Coach's recorded laps list shows: 8 for Bronze, 20 for Silver,
// 50 for Gold members, Coaches and Admins (the most anyone sees)
export const STINT_LIMITS = { bronze: 8, silver: 20, max: 50 } as const;

export const recordedStintLimit = (user: { membershipLevel: string; role: string }): number =>
  user.role === ROLES.admin || user.role === ROLES.coach || user.membershipLevel === MEMBERSHIP_LEVEL.gold
    ? STINT_LIMITS.max
    : user.membershipLevel === MEMBERSHIP_LEVEL.silver
      ? STINT_LIMITS.silver
      : STINT_LIMITS.bronze;
