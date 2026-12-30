import { SIMULATOR_SCHEMA } from './simulatorSchema';
import { SETUP_SCHEMA } from './setupSchema';
import { isLiveServer } from './serverEnvironment';
import { DRIVER_RATING_SCHEMA, launchDriverRating, recalculateForPrecision } from './driverRating/schema';
import { RACE_DIRECTOR_SCHEMA } from './raceDirector/raceDirectorSchema';
import { VISUAL_COACHING_PRACTICE_SCHEMA, VISUAL_LESSON_NARRATION_SCHEMA, VISUAL_LESSON_PROGRESS_SCHEMA, VISUAL_LESSON_SCHEMA } from './visualLessonSchema';
import { LIGHTING_SCHEMA } from './lighting/lightingSchema';
import { AGENT_STUDIO_SCHEMA } from './agentStudio/schema';
import { CAR_VIEW_SCHEMA } from './carViews/carViewSchema';
import { TRACK_MAP_SCHEMA } from './track3d/trackMapSchema';
import { TRACK_CAMERA_SCHEMA } from './broadcastCameras/cameraSchema';
import { MAP_USAGE_SCHEMA } from './track3d/mapUsageSchema';
import { LIVE_RADIO_SCHEMA } from './liveRadioSchema';
import { AVATAR_SCHEMA } from './avatars/schema';
import { CAR_SETUP_LIBRARY_SCHEMA } from './carSetupLibrarySchema';
import { TELEMETRY_STORAGE_SCHEMA } from './telemetryStorageSchema';
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { PoolClient } from 'pg';
import { isUniqueViolation, query, transaction } from './db';
import { ROLES, type Role } from './roles';
import {
  ACCOUNT_STATUS,
  canBuyPlan,
  canUpgrade,
  LEGACY_SUBSCRIBED_STATUSES,
  MEMBERSHIP_LEVEL,
  PLANS,
  type MembershipLevel,
  type Plan,
} from './accountStatus';
import { addAccCars, addTemerario, fixMazdaCars, mergeOwnerCars, recategorizeCars, seedDefaultCars } from './defaultCars';
import { seedTrackAnalysis } from './defaultTrackAnalysis';
import { seedDefaultTracks } from './defaultTracks';
import { dropTrackLengthsTable } from './trackLengths';
import { addRallycrossCategory, appendTrackCorners, categorizeTracks, fixTrackCategories, removeLegacyTracks, renameTrackIds, seedTrackCorners } from './trackCorners';
import { cleanCountry } from './countryCodes';
import { DEFAULT_LANGUAGE, isLanguage, type Language } from './i18n/languages';
import { DEFAULT_THEME, isTheme, type Theme } from './theme';
import { DEFAULT_BRAKE_BEEPS_VOLUME, isBrakeBeepsVolume } from './brakeBeepsVolume';
import { DEFAULT_UNITS, isUnits, type Units } from './units';
import type { PolicyVersions } from './policyVersions';
import { ENGINE_AUDIO_SCHEMA } from './engineAudioDb';
import { END_LAPSED_MEMBERSHIPS_SQL, LAP_RETENTION_SCHEMA } from './lapRetentionDb';
import { PRIVACY_SCHEMA } from './privacyDb';
import { MARKETING_SCHEMA } from './marketing/schema';
import { ANONYMIZE_DELETED_ACCOUNT_ACTIVITY_SQL, anonymizeParams } from './activityRetention';

const scryptAsync = promisify(scrypt) as (password: string, salt: Buffer, keylen: number) => Promise<Buffer>;

const KEY_LENGTH = 64;

export type User = {
  id: number;
  userName: string;
  emailAddress: string;
  accountStatus: string;
  // One of MEMBERSHIP_LEVEL: Bronze, Silver or Gold
  membershipLevel: string;
  signupDate: string | null;
  subscriptionEndDate: string | null;
  stripeSubscriptionId: string | null;
  stripeCustomerId: string | null;
  // One of ROLES
  role: string;
  // The language the site and its AI features use for this user
  preferredLanguage: Language;
  // The Country picked at sign-up or in My Settings, as an alpha-2 code (src/lib/countryCodes.ts); null is Not Specified
  country: string | null;
  // Dark Mode or Light Mode for the whole site
  theme: Theme;
  // Standard (feet, mph, °F) or Metric (meters, kph, °C) for the whole site
  units: Units;
  // "Play beeps before braking": the telemetry collector beeps on the approach to each target brakepoint
  brakeBeeps: boolean;
  // How loud those beeps play, as a percentage of full volume (MIN_BRAKE_BEEPS_VOLUME to 100)
  brakeBeepsVolume: number;
  // False for an account made by signing in with another service (e.g. Google) that hasn't set a password since
  // (Forgot Password sets one); the Account page hides Change Password for it
  hasPassword: boolean;
  // Whether the account's email address has been confirmed (src/lib/emailVerification.ts). AI features, upload keys,
  // checkout and the owner's email-based privileges need it
  emailVerified: boolean;
};

const USER_COLUMNS =
  'id, user_name, email_address, account_status, membership_level, signup_date, subscription_end_date, stripe_subscription_id, stripe_customer_id, role, preferred_language, country, theme, units, brake_beeps, brake_beeps_volume, has_password, email_verified_at';

// The site owner is made Admin on sign-up; everyone else is a User
export const OWNER_EMAIL = 'darinlutz@yahoo.com';

// The site owner's own accounts, the only ones that share the owner's iRacePlan connection (createUser)
export const IRACEPLAN_SHARED_ACCOUNTS = [OWNER_EMAIL, 'darinlutz648@gmail.com'];

// Dates are stored as ISO 8601 UTC strings, so they compare correctly as text.
// One month from `from`, clamped so Jan 31 becomes Feb 28/29 rather than Mar 3.
export function oneMonthFrom(from: Date = new Date()): string {
  const end = new Date(from);
  end.setUTCDate(1);
  end.setUTCMonth(end.getUTCMonth() + 1);
  const lastDay = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() + 1, 0)).getUTCDate();
  end.setUTCDate(Math.min(from.getUTCDate(), lastDay));
  return end.toISOString();
}

// One year from `from`, clamped so Feb 29 becomes Feb 28 rather than Mar 1.
export function oneYearFrom(from: Date = new Date()): string {
  const end = new Date(from);
  end.setUTCDate(1);
  end.setUTCFullYear(end.getUTCFullYear() + 1);
  const lastDay = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() + 1, 0)).getUTCDate();
  end.setUTCDate(Math.min(from.getUTCDate(), lastDay));
  return end.toISOString();
}

export function canBuy(user: User, plan: Plan): boolean {
  return canBuyPlan(user.accountStatus, user.membershipLevel, plan);
}

// False only for a current Gold subscriber
export function canBuyAnything(user: User): boolean {
  return canUpgrade(user.accountStatus, user.membershipLevel);
}

export class EmailTakenError extends Error {
  constructor() {
    super('An account with that email address already exists');
  }
}

let schemaReady: Promise<void> | null = null;

// The racingcoach schema holds the site's accounts and everything tied to one:
// Users and their UserPictures, Track Data's Tracks and their TrackFocusAreas (shared by every user), each user's own Friends and LiveRacingWatchers,
// the Cars (shared by every user), each user's IRacePlanConnections and RaceResults (from iRacePlan and the collector), DiscordConnections, GoogleConnections, saved
// DebriefSessions and LapSummaries, the telemetry collector's CollectorKeys, uploaded CollectorLaps, CollectorLogs and CollectorLogReviews, sign-in Sessions,
// PasswordResets links, TV Broadcast Mode's TvPairings and TvSessions, CancellationReason feedback, the ActivityLog of page views and clicks, and the
// PolicyAcceptances of the Terms of Service and Privacy Policy, the CookieConsents audit trail, and the Subscribers
// page's copy of Stripe (StripeSubscriptions, StripeDiscounts and StripeWebhookEvents, see stripeBilling.ts).
export function ensureUserSchema(): Promise<void> {
  if (!schemaReady) {
    schemaReady = transaction(async (client) => {
      // Concurrent CREATE ... IF NOT EXISTS can still collide in Postgres
      // when several server instances boot at once, so serialize them.
      await client.query("SELECT pg_advisory_xact_lock(hashtext('racingcoach_user_schema'))");
      await client.query('CREATE SCHEMA IF NOT EXISTS racingcoach');
      await client.query(`CREATE TABLE IF NOT EXISTS racingcoach."Users" (
        id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        user_name TEXT NOT NULL,
        email_address TEXT NOT NULL,
        password TEXT NOT NULL,
        account_status TEXT NOT NULL DEFAULT '${ACCOUNT_STATUS.unsubscribed}',
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        stripe_customer_id TEXT,
        stripe_subscription_id TEXT,
        signup_date TEXT,
        subscription_end_date TEXT,
        role TEXT NOT NULL DEFAULT '${ROLES.user}'
      )`);
      // Bronze, Silver or Gold (MEMBERSHIP_LEVEL). When the column is added, accounts that already paid
      // (before there were levels) are Silver, the level that matches what they bought.
      const [{ level_missing: levelMissing }] = (
        await client.query(`SELECT NOT EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'racingcoach' AND table_name = 'Users' AND column_name = 'membership_level'
        ) AS level_missing`)
      ).rows;
      if (levelMissing) {
        await client.query(
          `ALTER TABLE racingcoach."Users" ADD COLUMN membership_level TEXT NOT NULL DEFAULT '${MEMBERSHIP_LEVEL.bronze}'`
        );
        await client.query(
          `UPDATE racingcoach."Users" SET membership_level = $1
           WHERE (account_status = ANY($2) AND (subscription_end_date > $3 OR subscription_end_date IS NULL))
              OR (account_status = $4 AND subscription_end_date > $3)`,
          [
            MEMBERSHIP_LEVEL.silver,
            [ACCOUNT_STATUS.subscribed, ...LEGACY_SUBSCRIBED_STATUSES],
            new Date().toISOString(),
            ACCOUNT_STATUS.canceled,
          ]
        );
      }
      // The language the site and its AI features use for the user: en, pt, es, de, fr or it (src/lib/i18n/languages.ts)
      await client.query(
        `ALTER TABLE racingcoach."Users" ADD COLUMN IF NOT EXISTS preferred_language TEXT NOT NULL DEFAULT '${DEFAULT_LANGUAGE}'`
      );
      // The Country from the Create an Account page and My Settings: an alpha-2 code (src/lib/countryCodes.ts); NULL is Not Specified
      await client.query('ALTER TABLE racingcoach."Users" ADD COLUMN IF NOT EXISTS country TEXT');
      // Dark Mode or Light Mode for the whole site: dark or light (src/lib/theme.ts)
      await client.query(
        `ALTER TABLE racingcoach."Users" ADD COLUMN IF NOT EXISTS theme TEXT NOT NULL DEFAULT '${DEFAULT_THEME}'`
      );
      // Preferred Units for the whole site: standard (feet, mph, °F) or metric (meters, kph, °C) (src/lib/units.ts)
      await client.query(
        `ALTER TABLE racingcoach."Users" ADD COLUMN IF NOT EXISTS units TEXT NOT NULL DEFAULT '${DEFAULT_UNITS}'`
      );
      // The user's own In-Car AI Coach Instructions from the Account page (empty for none)
      await client.query(
        `ALTER TABLE racingcoach."Users" ADD COLUMN IF NOT EXISTS in_car_coach_instructions TEXT NOT NULL DEFAULT ''`
      );
      // "Beeps before braking" in the collector's window: the telemetry collector beeps 300, 200 and 100 ft
      // before each focus area's target brakepoint and higher at it (BrakeBeeps.cs). Yes by default, which
      // adding the column also sets for every existing user.
      await client.query(`ALTER TABLE racingcoach."Users" ADD COLUMN IF NOT EXISTS brake_beeps BOOLEAN NOT NULL DEFAULT true`);
      // Their volume, the collector window's slider under it: a percentage of full volume, 62 for a new account
      // (accounts from before keep theirs)
      await client.query(
        `ALTER TABLE racingcoach."Users" ADD COLUMN IF NOT EXISTS brake_beeps_volume INTEGER NOT NULL DEFAULT ${DEFAULT_BRAKE_BEEPS_VOLUME}`
      );
      await client.query(
        `ALTER TABLE racingcoach."Users" ALTER COLUMN brake_beeps_volume SET DEFAULT ${DEFAULT_BRAKE_BEEPS_VOLUME}`
      );
      // The Chirp 3 HD voice the In-Car AI Coach speaks with (src/lib/coachVoice.ts); empty for the default one
      await client.query(`ALTER TABLE racingcoach."Users" ADD COLUMN IF NOT EXISTS coach_voice TEXT NOT NULL DEFAULT ''`);
      // Its accent for Spanish: latinAmerica or spain (src/lib/coachVoice.ts); empty for the default one
      await client.query(`ALTER TABLE racingcoach."Users" ADD COLUMN IF NOT EXISTS coach_spanish_accent TEXT NOT NULL DEFAULT ''`);
      // How the In-Car AI Coach's voice says names, from the user's In-Car AI Coach Instructions (inCarCoachPlan,
      // src/lib/inCarCoach.ts): [{ written, spoken }], applied by /api/collector/speech (src/lib/coachVoice.ts)
      await client.query(
        `ALTER TABLE racingcoach."Users" ADD COLUMN IF NOT EXISTS coach_pronunciations JSONB NOT NULL DEFAULT '[]'::jsonb`
      );
      // The Race Announcers' voices (Lead and Color; empty for the default, their ElevenLabs voices) and the user's
      // Race Announcer Instructions, which the RaceAnnouncer agent follows on the Live Racing page (src/lib/raceAnnouncer.ts)
      await client.query(`ALTER TABLE racingcoach."Users" ADD COLUMN IF NOT EXISTS announcer_lead_voice TEXT NOT NULL DEFAULT ''`);
      await client.query(`ALTER TABLE racingcoach."Users" ADD COLUMN IF NOT EXISTS announcer_color_voice TEXT NOT NULL DEFAULT ''`);
      // The Trackside & Pit Lane Reporter's voice (src/lib/reporter/), empty for its ElevenLabs voice
      await client.query(`ALTER TABLE racingcoach."Users" ADD COLUMN IF NOT EXISTS announcer_reporter_voice TEXT NOT NULL DEFAULT ''`);
      await client.query(
        `ALTER TABLE racingcoach."Users" ADD COLUMN IF NOT EXISTS race_announcer_instructions TEXT NOT NULL DEFAULT ''`
      );
      // The voices the Setup Engineer and Race Strategist answer Driver Radio in (engineer voices, src/lib/coachVoice.ts);
      // empty for the default, their ElevenLabs voices
      await client.query(`ALTER TABLE racingcoach."Users" ADD COLUMN IF NOT EXISTS setup_engineer_voice TEXT NOT NULL DEFAULT ''`);
      await client.query(`ALTER TABLE racingcoach."Users" ADD COLUMN IF NOT EXISTS race_strategist_voice TEXT NOT NULL DEFAULT ''`);
      // How the Race Announcers say the user's name, from the Account page's Name Pronunciation (src/lib/raceAnnouncer.ts);
      // empty for their name as written
      await client.query(`ALTER TABLE racingcoach."Users" ADD COLUMN IF NOT EXISTS name_pronunciation TEXT NOT NULL DEFAULT ''`);
      // When the user turned on AI Memory on the Account page (src/lib/memory/consent.ts); NULL until they opt in, and
      // again once they turn it off. Without it, their own memory space is neither read nor written by the AI.
      await client.query(`ALTER TABLE racingcoach."Users" ADD COLUMN IF NOT EXISTS ai_memory_opt_in_at TIMESTAMPTZ`);
      // The Race Broadcast preferences (src/lib/broadcastSettings.ts); missing keys are the defaults
      await client.query(
        `ALTER TABLE racingcoach."Users" ADD COLUMN IF NOT EXISTS broadcast_settings JSONB NOT NULL DEFAULT '{}'::jsonb`
      );
      // The optional promo code typed on the Create an Account page (src/lib/promoCode.ts); NULL for none
      await client.query('ALTER TABLE racingcoach."Users" ADD COLUMN IF NOT EXISTS promo_code TEXT');
      // False until an account made through Google sign-in (or another such service) sets a password of its own
      await client.query('ALTER TABLE racingcoach."Users" ADD COLUMN IF NOT EXISTS has_password BOOLEAN NOT NULL DEFAULT true');
      // When the account's email address was confirmed (src/lib/emailVerification.ts), NULL until then. Accounts from
      // before verification existed get the time the column was added (its default, dropped straight after), so only
      // new signups have to confirm theirs
      const verifiedColumn = await client.query(
        `SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'racingcoach' AND table_name = 'Users' AND column_name = 'email_verified_at'`
      );
      if (verifiedColumn.rows.length === 0) {
        await client.query('ALTER TABLE racingcoach."Users" ADD COLUMN email_verified_at TIMESTAMPTZ DEFAULT now()');
        await client.query('ALTER TABLE racingcoach."Users" ALTER COLUMN email_verified_at DROP DEFAULT');
      }
      // The links emailed to confirm an address: a hash of the token only, like PasswordResets
      await client.query(`CREATE TABLE IF NOT EXISTS racingcoach."EmailVerifications" (
        token_hash TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES racingcoach."Users"(id) ON DELETE CASCADE,
        expires_at TIMESTAMPTZ NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`);
      await client.query(
        'CREATE INDEX IF NOT EXISTS email_verifications_user_id_idx ON racingcoach."EmailVerifications" (user_id)'
      );
      // Email addresses are unique regardless of case
      await client.query(
        'CREATE UNIQUE INDEX IF NOT EXISTS users_email_address_key ON racingcoach."Users" (lower(email_address))'
      );
      await client.query(
        'CREATE INDEX IF NOT EXISTS users_stripe_subscription_id_idx ON racingcoach."Users" (stripe_subscription_id)'
      );
      // Monthly Subscription and Lifetime Subscription are now both Subscribed
      await client.query('UPDATE racingcoach."Users" SET account_status = $1 WHERE account_status = ANY($2)', [
        ACCOUNT_STATUS.subscribed,
        LEGACY_SUBSCRIBED_STATUSES,
      ]);
      // Each user's own picture on My Dashboard (src/lib/profilePictures.ts); no row is the red helmet
      await client.query(`CREATE TABLE IF NOT EXISTS racingcoach."UserPictures" (
        user_id INTEGER PRIMARY KEY REFERENCES racingcoach."Users"(id) ON DELETE CASCADE,
        image BYTEA NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`);
      // Each friend belongs to one user. `seq` records insertion order for listing.
      await client.query(`CREATE TABLE IF NOT EXISTS racingcoach."Friends" (
        id TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES racingcoach."Users"(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        country TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        seq BIGINT GENERATED BY DEFAULT AS IDENTITY
      )`);
      await client.query('CREATE INDEX IF NOT EXISTS friends_user_id_idx ON racingcoach."Friends" (user_id, seq)');
      // Who may watch each driver on the Live Racing page (liveRacing.ts): accounts the driver added by email
      await client.query(`CREATE TABLE IF NOT EXISTS racingcoach."LiveRacingWatchers" (
        user_id INTEGER NOT NULL REFERENCES racingcoach."Users"(id) ON DELETE CASCADE,
        watcher_id INTEGER NOT NULL REFERENCES racingcoach."Users"(id) ON DELETE CASCADE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (user_id, watcher_id)
      )`);
      await client.query(
        'CREATE INDEX IF NOT EXISTS live_racing_watchers_watcher_id_idx ON racingcoach."LiveRacingWatchers" (watcher_id)'
      );
      await client.query(`CREATE TABLE IF NOT EXISTS racingcoach."Sessions" (
        token_hash TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES racingcoach."Users"(id) ON DELETE CASCADE,
        expires_at BIGINT NOT NULL
      )`);
      await client.query('CREATE INDEX IF NOT EXISTS sessions_user_id_idx ON racingcoach."Sessions" (user_id)');
      // TV Broadcast Mode (tvAuth.ts): a TV's pairing code waiting for a signed-in user to enter it, and the paired
      // TVs' own limited sessions (only the /api/tv routes accept them)
      await client.query(`CREATE TABLE IF NOT EXISTS racingcoach."TvPairings" (
        id SERIAL PRIMARY KEY,
        code_hash TEXT NOT NULL UNIQUE,
        device_hash TEXT NOT NULL,
        label TEXT NOT NULL,
        user_id INTEGER REFERENCES racingcoach."Users"(id) ON DELETE CASCADE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        expires_at TIMESTAMPTZ NOT NULL,
        approved_at TIMESTAMPTZ
      )`);
      await client.query(`CREATE TABLE IF NOT EXISTS racingcoach."TvSessions" (
        id SERIAL PRIMARY KEY,
        token_hash TEXT NOT NULL UNIQUE,
        user_id INTEGER NOT NULL REFERENCES racingcoach."Users"(id) ON DELETE CASCADE,
        label TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        expires_at TIMESTAMPTZ NOT NULL,
        last_seen_at TIMESTAMPTZ,
        revoked_at TIMESTAMPTZ
      )`);
      await client.query('CREATE INDEX IF NOT EXISTS tv_sessions_user_id_idx ON racingcoach."TvSessions" (user_id)');
      await client.query(`CREATE TABLE IF NOT EXISTS racingcoach."PasswordResets" (
        token_hash TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES racingcoach."Users"(id) ON DELETE CASCADE,
        expires_at BIGINT NOT NULL
      )`);
      await client.query(
        'CREATE INDEX IF NOT EXISTS password_resets_user_id_idx ON racingcoach."PasswordResets" (user_id)'
      );
      // Users used to have their own tracks and focus areas ("UsersTracks" and "UsersFocusAreas", and
      // before that "Tracks" with a user_id and "FocusAreas"); everyone now uses Tracks and TrackFocusAreas
      await client.query('DROP TABLE IF EXISTS racingcoach."UsersFocusAreas", racingcoach."UsersTracks", racingcoach."FocusAreas"');
      const [{ tracks_has_user_id: tracksHasUserId }] = (
        await client.query(`SELECT EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'racingcoach' AND table_name = 'Tracks' AND column_name = 'user_id'
        ) AS tracks_has_user_id`)
      ).rows;
      if (tracksHasUserId) await client.query('DROP TABLE racingcoach."Tracks"');
      // Track Data: the tracks (DEFAULT_TRACKS, seeded once) and their focus areas, shared by every user and
      // not tied to any. track_key is the iRacing track key (e.g. "monza full") and track_name the name
      // Garage 61 puts in its CSV file names (TrackFileName); both are unique.
      const [{ tracks_missing: tracksMissing }] = (
        await client.query(`SELECT to_regclass('racingcoach."Tracks"') IS NULL AS tracks_missing`)
      ).rows;
      // config_name and number_of_corners come from TracksNumberOfCorners (appendTrackCorners, below)
      const [{ tracks_lack_corners: tracksLackCorners }] = (
        await client.query(`SELECT NOT EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'racingcoach' AND table_name = 'Tracks' AND column_name = 'config_name'
        ) AS tracks_lack_corners`)
      ).rows;
      // track_category is worked out from the names and number_of_corners (categorizeTracks, below)
      const [{ tracks_lack_category: tracksLackCategory }] = (
        await client.query(`SELECT NOT EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'racingcoach' AND table_name = 'Tracks' AND column_name = 'track_category'
        ) AS tracks_lack_category`)
      ).rows;
      // Racecar Analysis's average speed, typical lap time and notes (DEFAULT_TRACK_ANALYSIS, filled in below)
      const [{ tracks_lack_analysis: tracksLackAnalysis }] = (
        await client.query(`SELECT NOT EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'racingcoach' AND table_name = 'Tracks' AND column_name = 'analysis_notes'
        ) AS tracks_lack_analysis`)
      ).rows;
      await client.query(`CREATE TABLE IF NOT EXISTS racingcoach."Tracks" (
        id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        track_key TEXT NOT NULL,
        track_name TEXT NOT NULL,
        config_name TEXT,
        number_of_corners INTEGER CHECK (number_of_corners > 0),
        track_category TEXT CHECK (track_category IN ('Dirt', 'Oval', 'Road Course', 'Rallycross')),
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`);
      // Tracks used to have notes
      await client.query('ALTER TABLE racingcoach."Tracks" DROP COLUMN IF EXISTS notes');
      // iRacing's length of the layout (WeekendInfo.TrackLength), sent by the collector with its laps (trackLengths.ts)
      await client.query(
        'ALTER TABLE racingcoach."Tracks" ADD COLUMN IF NOT EXISTS track_length_feet DOUBLE PRECISION CHECK (track_length_feet > 0)'
      );
      // Where the layout is, for Track Data's satellite pictures (trackLocations.ts): iRacing's location
      // (WeekendInfo.TrackLatitude/TrackLongitude), sent by the collector with its laps, and the extent of a lap's Lat/Lon
      for (const column of ['track_latitude', 'track_longitude', 'track_south', 'track_west', 'track_north', 'track_east']) {
        await client.query(`ALTER TABLE racingcoach."Tracks" ADD COLUMN IF NOT EXISTS ${column} DOUBLE PRECISION`);
      }
      // The layout's outline for Live Racing's maps (trackOutlines.ts), from the first clean lap with track positions
      await client.query('ALTER TABLE racingcoach."Tracks" ADD COLUMN IF NOT EXISTS track_outline JSONB');
      // Measured pit road and pit lane (virtualCircuit/measuredPit.ts): from a driven pit lap's position and OnPitRoad
      await client.query('ALTER TABLE racingcoach."Tracks" ADD COLUMN IF NOT EXISTS pit_road JSONB');
      await client.query('ALTER TABLE racingcoach."Tracks" ADD COLUMN IF NOT EXISTS config_name TEXT');
      await client.query(
        'ALTER TABLE racingcoach."Tracks" ADD COLUMN IF NOT EXISTS number_of_corners INTEGER CHECK (number_of_corners > 0)'
      );
      await client.query(
        `ALTER TABLE racingcoach."Tracks" ADD COLUMN IF NOT EXISTS track_category TEXT
         CHECK (track_category IN ('Dirt', 'Oval', 'Road Course', 'Rallycross'))`
      );
      // Racecar Analysis's details of the track (trackAnalysis.ts), kept by Coaches and Admins in Track and Focus
      // Area Maintenance: its average lap speed in mph, typical lap time in seconds and notes on its downforce level,
      // layout, braking zones, overtaking and tire wear. Only Racecar Analysis reads them (the notes column dropped above
      // was Track Data's own).
      await client.query(
        'ALTER TABLE racingcoach."Tracks" ADD COLUMN IF NOT EXISTS average_speed_mph DOUBLE PRECISION CHECK (average_speed_mph > 0)'
      );
      await client.query(
        'ALTER TABLE racingcoach."Tracks" ADD COLUMN IF NOT EXISTS typical_lap_seconds DOUBLE PRECISION CHECK (typical_lap_seconds > 0)'
      );
      await client.query('ALTER TABLE racingcoach."Tracks" ADD COLUMN IF NOT EXISTS analysis_notes TEXT');
      await client.query(
        'CREATE UNIQUE INDEX IF NOT EXISTS tracks_track_key_key ON racingcoach."Tracks" (lower(track_key))'
      );
      await client.query(
        'CREATE UNIQUE INDEX IF NOT EXISTS tracks_track_name_key ON racingcoach."Tracks" (lower(track_name))'
      );
      // Any number of focus areas per track: position runs from 1 in order around the lap and is unique per track.
      // start_point/end_point are fractions of a lap (LapDistPct). Focus areas have no brakepoint, brake pressure
      // or throttle targets: those come only from each driver's Target Lap (targetLapTargets.ts).
      await client.query(`CREATE TABLE IF NOT EXISTS racingcoach."TrackFocusAreas" (
        id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        track_id INTEGER NOT NULL REFERENCES racingcoach."Tracks"(id) ON DELETE CASCADE,
        position SMALLINT NOT NULL CHECK (position >= 1),
        name TEXT NOT NULL,
        start_point DOUBLE PRECISION NOT NULL CHECK (start_point >= 0 AND start_point <= 1),
        end_point DOUBLE PRECISION NOT NULL CHECK (end_point >= 0 AND end_point <= 1),
        CHECK (start_point < end_point),
        UNIQUE (track_id, position)
      )`);
      // Focus areas used to have their own targets, and notes
      await client.query(`ALTER TABLE racingcoach."TrackFocusAreas"
        DROP COLUMN IF EXISTS brake_point_feet,
        DROP COLUMN IF EXISTS max_brake_pct,
        DROP COLUMN IF EXISTS throttle_point_feet,
        DROP COLUMN IF EXISTS notes`);
      // Tracks used to have at most 8 focus areas
      await client.query(`DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'racingcoach."TrackFocusAreas"'::regclass
                     AND conname = 'TrackFocusAreas_position_check' AND pg_get_constraintdef(oid) LIKE '%8%') THEN
          ALTER TABLE racingcoach."TrackFocusAreas" DROP CONSTRAINT "TrackFocusAreas_position_check";
          ALTER TABLE racingcoach."TrackFocusAreas" ADD CONSTRAINT "TrackFocusAreas_position_check" CHECK (position >= 1);
        END IF;
      END $$`);
      // The default tracks are seeded when Tracks is first created
      if (tracksMissing) await seedDefaultTracks(client);
      // The number of corners per lap of every iRacing track layout (TRACK_CORNERS, seeded once), not
      // tied to any user. track_id is the layout's name in iRacing's session info (WeekendInfo.TrackName,
      // e.g. "monza full"), NULL when not known. config_name is iRacing's layout name ("Default" for
      // single-layout tracks); track and layout together are unique, and so is track_id.
      const [{ track_id_type: trackIdType }] = (
        await client.query(
          `SELECT (SELECT data_type FROM information_schema.columns WHERE table_schema = 'racingcoach'
             AND table_name = 'TracksNumberOfCorners' AND column_name = 'track_id') AS track_id_type`
        )
      ).rows;
      await client.query(`CREATE TABLE IF NOT EXISTS racingcoach."TracksNumberOfCorners" (
        id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        track_id TEXT,
        track_name TEXT NOT NULL,
        config_name TEXT NOT NULL,
        number_of_corners INTEGER NOT NULL CHECK (number_of_corners > 0)
      )`);
      // An older copy kept iRacing's numeric track ID here, or had no track_id at all
      await client.query('ALTER TABLE racingcoach."TracksNumberOfCorners" ADD COLUMN IF NOT EXISTS track_id TEXT');
      if (trackIdType && trackIdType !== 'text') {
        await client.query('DROP INDEX IF EXISTS racingcoach.tracks_number_of_corners_track_id_key');
        await client.query(
          'ALTER TABLE racingcoach."TracksNumberOfCorners" ALTER COLUMN track_id TYPE TEXT USING NULL'
        );
      }
      await client.query(
        'CREATE UNIQUE INDEX IF NOT EXISTS tracks_number_of_corners_track_config_key ON racingcoach."TracksNumberOfCorners" (lower(track_name), lower(config_name))'
      );
      await client.query(
        'CREATE UNIQUE INDEX IF NOT EXISTS tracks_number_of_corners_track_id_key ON racingcoach."TracksNumberOfCorners" (lower(track_id))'
      );
      // Seeded when the table is first created, or given its track IDs when an older copy lacks them
      if (trackIdType !== 'text') await seedTrackCorners(client);
      // Once, when Tracks gets its config_name and number_of_corners columns
      if (tracksLackCorners) await appendTrackCorners(client);
      // Databases that got the "[Legacy]" layouts before appendTrackCorners left them out
      await removeLegacyTracks(client);
      // Databases seeded with track IDs TRACK_CORNERS has since corrected (e.g. wildwest)
      await renameTrackIds(client);
      // Once, when Tracks gets its track_category column (after the layouts above are appended)
      if (tracksLackCategory) await categorizeTracks(client);
      // Tracks the corner count put in the wrong category (e.g. Concord Speedway's half mile, an oval)
      await fixTrackCategories(client);
      // The Rallycross Track Type: once, the tracks with "rally" in their name or track ID move to it
      await addRallycrossCategory(client);
      // Once, when Tracks gets its Racecar Analysis columns: the values Track_Information.xlsx had
      if (tracksLackAnalysis) await seedTrackAnalysis(client);
      // Each user's own iRacePlan API key (Settings > API Keys on iraceplan.com) and their iRacing
      // customer ID, read from iRacePlan when the key is saved
      await client.query(`CREATE TABLE IF NOT EXISTS racingcoach."IRacePlanConnections" (
        user_id INTEGER PRIMARY KEY REFERENCES racingcoach."Users"(id) ON DELETE CASCADE,
        api_key TEXT NOT NULL,
        iracing_customer_id INTEGER NOT NULL,
        iracing_name TEXT NOT NULL,
        connected_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        synced_at TIMESTAMPTZ
      )`);
      // One row per race result synced from iRacePlan (one per planning) or uploaded by the telemetry
      // collector. Positions are 1-based, lap times are in seconds, and NULL means the value was not
      // reported. has_result is false for races iRacePlan has no result for this driver in, so they are
      // not fetched again.
      await client.query(`CREATE TABLE IF NOT EXISTS racingcoach."RaceResults" (
        id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES racingcoach."Users"(id) ON DELETE CASCADE,
        iraceplan_planning_id BIGINT NOT NULL,
        start_time TIMESTAMPTZ NOT NULL,
        series TEXT NOT NULL,
        category TEXT,
        track TEXT NOT NULL,
        car TEXT NOT NULL,
        team_race BOOLEAN NOT NULL DEFAULT false,
        has_result BOOLEAN NOT NULL DEFAULT true,
        old_irating INTEGER,
        new_irating INTEGER,
        old_safety_rating REAL,
        new_safety_rating REAL,
        start_position INTEGER,
        finish_position INTEGER,
        laps_complete INTEGER,
        laps_led INTEGER,
        incidents INTEGER,
        best_lap_seconds REAL,
        average_lap_seconds REAL,
        reason_out TEXT,
        synced_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        UNIQUE (user_id, iraceplan_planning_id)
      )`);
      await client.query(
        'ALTER TABLE racingcoach."RaceResults" ADD COLUMN IF NOT EXISTS has_result BOOLEAN NOT NULL DEFAULT true'
      );
      await client.query(
        'CREATE INDEX IF NOT EXISTS race_results_user_id_start_time_idx ON racingcoach."RaceResults" (user_id, start_time)'
      );
      // Races the telemetry collector saw (source 'collector', see saveCollectorRaceResult in raceHistory.ts)
      // have no iRacePlan planning; they are keyed by iRacing's subsession and session number instead.
      // results_final is iRacing's ResultsOfficial (the result can't change any more); official_race is
      // whether the race counts for iRating and safety rating.
      await client.query('ALTER TABLE racingcoach."RaceResults" ALTER COLUMN iraceplan_planning_id DROP NOT NULL');
      await client.query(`ALTER TABLE racingcoach."RaceResults"
        ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'iraceplan',
        ADD COLUMN IF NOT EXISTS subsession_id BIGINT,
        ADD COLUMN IF NOT EXISTS session_num INTEGER,
        ADD COLUMN IF NOT EXISTS series_id INTEGER,
        ADD COLUMN IF NOT EXISTS iracing_customer_id INTEGER,
        ADD COLUMN IF NOT EXISTS results_final BOOLEAN,
        ADD COLUMN IF NOT EXISTS official_race BOOLEAN`);
      await client.query(
        `CREATE UNIQUE INDEX IF NOT EXISTS race_results_user_id_subsession_key
         ON racingcoach."RaceResults" (user_id, subsession_id, session_num) WHERE subsession_id IS NOT NULL`
      );
      // The one list of cars, seeded once from DEFAULT_CARS and kept by Coaches and Admins in the Cars tab, not tied
      // to any user. racing_discipline is one of RACING_DISCIPLINES. Dimensions in inches, weights in pounds (wet
      // weight includes the driver), displacement in liters; NULL means the value is not known. car_name is unique.
      const [{ cars_missing: carsMissing, cars_users_exists: carsUsersExists }] = (
        await client.query(`SELECT to_regclass('racingcoach."Cars"') IS NULL AS cars_missing,
          to_regclass('racingcoach."CarsUsers"') IS NOT NULL AS cars_users_exists`)
      ).rows;
      await client.query(`CREATE TABLE IF NOT EXISTS racingcoach."Cars" (
        id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        car_name TEXT NOT NULL,
        racing_discipline TEXT,
        length_in DOUBLE PRECISION CHECK (length_in > 0),
        width_in DOUBLE PRECISION CHECK (width_in > 0),
        wheelbase_in DOUBLE PRECISION CHECK (wheelbase_in > 0),
        dry_weight_lbs INTEGER CHECK (dry_weight_lbs > 0),
        wet_weight_lbs INTEGER CHECK (wet_weight_lbs > 0),
        displacement_liters DOUBLE PRECISION CHECK (displacement_liters > 0),
        rpm_limit INTEGER CHECK (rpm_limit > 0),
        torque_lb_ft INTEGER CHECK (torque_lb_ft > 0),
        power_bhp INTEGER CHECK (power_bhp > 0),
        notes TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`);
      await client.query('CREATE UNIQUE INDEX IF NOT EXISTS cars_car_name_key ON racingcoach."Cars" (lower(car_name))');
      await client.query('ALTER TABLE racingcoach."Cars" ADD COLUMN IF NOT EXISTS racing_discipline TEXT');
      if (carsMissing || carsUsersExists) await seedDefaultCars(client);
      // Users used to have their own copies of the cars ("CarsUsers", and "CarData" before it). The site owner's edits
      // and added cars carry over into Cars, once; everyone else's copies go
      if (carsUsersExists) await mergeOwnerCars(client, OWNER_EMAIL);
      await client.query('DROP TABLE IF EXISTS racingcoach."CarsUsers", racingcoach."CarData"');
      // Why each monthly subscriber canceled, one row per cancellation. The user's name and email are
      // copied in; Delete Account (deleteUser) clears them and keeps the feedback (user_id is then set NULL).
      // reason is one of CANCELLATION_REASONS' labels; stripe_subscription_id is the confirmation number.
      await client.query(`CREATE TABLE IF NOT EXISTS racingcoach."CancellationReason" (
        id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        user_id INTEGER REFERENCES racingcoach."Users"(id) ON DELETE SET NULL,
        user_name TEXT,
        email_address TEXT,
        canceled_at TIMESTAMPTZ NOT NULL,
        reason TEXT NOT NULL,
        notes TEXT,
        stripe_subscription_id TEXT NOT NULL,
        subscription_end_date TEXT
      )`);
      // The name and email used to be required, so a deleted account's feedback couldn't be kept without them
      await client.query(`ALTER TABLE racingcoach."CancellationReason"
        ALTER COLUMN user_name DROP NOT NULL,
        ALTER COLUMN email_address DROP NOT NULL`);
      await client.query(
        'CREATE INDEX IF NOT EXISTS cancellation_reason_user_id_idx ON racingcoach."CancellationReason" (user_id)'
      );
      // Each user's linked Discord account (Discord OAuth2, identify scope). A Discord account can be
      // linked to only one user. No Discord tokens are kept.
      await client.query(`CREATE TABLE IF NOT EXISTS racingcoach."DiscordConnections" (
        user_id INTEGER PRIMARY KEY REFERENCES racingcoach."Users"(id) ON DELETE CASCADE,
        discord_user_id TEXT NOT NULL UNIQUE,
        discord_username TEXT NOT NULL,
        discord_global_name TEXT,
        discord_avatar TEXT,
        connected_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`);
      // Each user's Google account for Sign in with Google (src/lib/googleAuth.ts), by Google's account ID (sub)
      await client.query(`CREATE TABLE IF NOT EXISTS racingcoach."GoogleConnections" (
        user_id INTEGER PRIMARY KEY REFERENCES racingcoach."Users"(id) ON DELETE CASCADE,
        google_sub TEXT NOT NULL UNIQUE,
        google_email TEXT NOT NULL,
        connected_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`);
      // Each Debrief Coach run by a signed-in user: the session the browser measured from the lap CSVs
      // (the CSVs themselves are not uploaded) and the coach's debrief, both as sent and returned by
      // /api/debrief-coach. Read back by the Discord bot's /coach debrief. best_lap_seconds is the session's
      // fastest lap.
      await client.query(`CREATE TABLE IF NOT EXISTS racingcoach."DebriefSessions" (
        id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES racingcoach."Users"(id) ON DELETE CASCADE,
        track TEXT NOT NULL,
        car TEXT NOT NULL,
        lap_count INTEGER NOT NULL,
        best_lap_seconds REAL NOT NULL,
        session JSONB NOT NULL,
        debrief JSONB NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`);
      await client.query(
        'CREATE INDEX IF NOT EXISTS debrief_sessions_user_id_created_at_idx ON racingcoach."DebriefSessions" (user_id, created_at)'
      );
      // Each AI lap summary by a signed-in user (lapSummaryHistory.ts): kind is 'lap' (Lap Compare), 'multiLap'
      // (Multi-Lap Analysis) or 'stint' (Stint Analysis), input the measurements the browser sent and summary the
      // coach's answer. Measured from laps, so they expire like Debrief Coach runs (lapRetentionDb.ts).
      await client.query(`CREATE TABLE IF NOT EXISTS racingcoach."LapSummaries" (
        id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES racingcoach."Users"(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('lap', 'multiLap', 'stint')),
        track TEXT NOT NULL,
        input TEXT NOT NULL,
        summary TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        expires_at TIMESTAMPTZ NOT NULL
      )`);
      await client.query(
        'CREATE INDEX IF NOT EXISTS lap_summaries_user_id_created_at_idx ON racingcoach."LapSummaries" (user_id, created_at)'
      );
      await client.query('CREATE INDEX IF NOT EXISTS lap_summaries_expires_at_idx ON racingcoach."LapSummaries" (expires_at)');
      // Each user's upload key for the telemetry collector (collector/), one per user. Only a hash of
      // the key is kept; key_prefix is its first characters, shown on the Account page to tell keys apart.
      await client.query(`CREATE TABLE IF NOT EXISTS racingcoach."CollectorKeys" (
        user_id INTEGER PRIMARY KEY REFERENCES racingcoach."Users"(id) ON DELETE CASCADE,
        key_hash TEXT NOT NULL UNIQUE,
        key_prefix TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        last_used_at TIMESTAMPTZ
      )`);
      // One row per lap uploaded by the collector: what it wrote to the lap's session.json entry, plus the
      // lap CSV itself, gzip-compressed (csv_bytes is its uncompressed size). client_lap_id is the
      // collector's own ID for the lap, so a retried upload is recognised as a duplicate. Lap times are in
      // seconds; iracing_session_id and iracing_subsession_id are 0 for offline sessions.
      await client.query(`CREATE TABLE IF NOT EXISTS racingcoach."CollectorLaps" (
        id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES racingcoach."Users"(id) ON DELETE CASCADE,
        client_lap_id UUID NOT NULL,
        track TEXT NOT NULL,
        car TEXT NOT NULL,
        driver TEXT NOT NULL,
        iracing_session_id BIGINT NOT NULL,
        iracing_subsession_id BIGINT NOT NULL,
        session_num INTEGER NOT NULL,
        session_type TEXT NOT NULL,
        lap_number INTEGER NOT NULL,
        lap_time_seconds DOUBLE PRECISION NOT NULL,
        sample_count INTEGER NOT NULL,
        missing_samples INTEGER NOT NULL,
        incidents INTEGER NOT NULL,
        pit_road BOOLEAN NOT NULL,
        off_track BOOLEAN NOT NULL,
        recorded_at TIMESTAMPTZ NOT NULL,
        uploaded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        csv_bytes INTEGER NOT NULL,
        csv_gzip BYTEA NOT NULL,
        UNIQUE (user_id, client_lap_id)
      )`);
      // True when the CSV has Lat/Lon columns, which the collector adds from iRacing's .ibt file after the session
      await client.query(
        'ALTER TABLE racingcoach."CollectorLaps" ADD COLUMN IF NOT EXISTS has_position BOOLEAN NOT NULL DEFAULT false'
      );
      // iRacing's track key (WeekendInfo.TrackName), which finds the Track Data track when the names differ
      await client.query('ALTER TABLE racingcoach."CollectorLaps" ADD COLUMN IF NOT EXISTS track_key TEXT');
      // The weather at the end of the lap and the session's track usage (LapConditions in src/lib/collectorLaps.ts),
      // shown with each session in Debrief Coach's recorded laps; NULL for laps from collectors before 1.40.0
      await client.query('ALTER TABLE racingcoach."CollectorLaps" ADD COLUMN IF NOT EXISTS conditions JSONB');
      // The lap left pit road (Pit (out) in the recorded laps) and the flags iRacing showed during it
      // (LAP_FLAGS in src/lib/raceFlags.ts); false and NULL for laps from collectors before 1.107.0
      await client.query('ALTER TABLE racingcoach."CollectorLaps" ADD COLUMN IF NOT EXISTS pit_out BOOLEAN NOT NULL DEFAULT false');
      await client.query('ALTER TABLE racingcoach."CollectorLaps" ADD COLUMN IF NOT EXISTS flags TEXT[]');
      // Each timing sector's time in seconds (NULL for a sector not driven in full), the recorded laps' sector boxes;
      // NULL for laps from collectors before 1.110.0
      await client.query('ALTER TABLE racingcoach."CollectorLaps" ADD COLUMN IF NOT EXISTS sector_times DOUBLE PRECISION[]');
      // The car's setup name and whether the session's setup is fixed, and on a run's last lap the tires as iRacing read
      // them in the pit stall (tireReadingSchema in collectorLaps.ts), Session Debrief's Fuel & Tires; NULL for laps from
      // collectors before 1.111.0
      await client.query('ALTER TABLE racingcoach."CollectorLaps" ADD COLUMN IF NOT EXISTS setup_name TEXT');
      await client.query('ALTER TABLE racingcoach."CollectorLaps" ADD COLUMN IF NOT EXISTS setup_fixed BOOLEAN');
      await client.query('ALTER TABLE racingcoach."CollectorLaps" ADD COLUMN IF NOT EXISTS tire_reading JSONB');
      // Track lengths used to be in their own table; they're iRacing's, in "Tracks".track_length_feet, now
      await dropTrackLengthsTable(client);
      await client.query(
        'CREATE INDEX IF NOT EXISTS collector_laps_user_id_recorded_at_idx ON racingcoach."CollectorLaps" (user_id, recorded_at)'
      );
      // Which simulator each lap is from, and other simulators' tracks and cars (simulatorSchema.ts)
      for (const statement of SIMULATOR_SCHEMA) await client.query(statement);
      // Lap telemetry retention: each lap's and Debrief Coach run's expiry, kept in step with the owner's membership
      // level, and the cleanup job's tables (lapRetentionDb.ts)
      for (const statement of LAP_RETENTION_SCHEMA) await client.query(statement);
      // Where each lap's CSV is (Postgres or the telemetry object store), and the queue of objects to delete
      // (telemetryStorageSchema.ts, docs/telemetry-storage.md)
      for (const statement of TELEMETRY_STORAGE_SCHEMA) await client.query(statement);
      // The Admin page's Engine Sounds (engineAudioDb.ts)
      for (const statement of ENGINE_AUDIO_SCHEMA) await client.query(statement);
      // The Setups page's setups, revisions, values, inspections and Setup Engineer proposals (setupSchema.ts)
      for (const statement of SETUP_SCHEMA) await client.query(statement);
      // Driver Rating: session assessments, the rating, its history and configurations (driverRating/schema.ts)
      for (const statement of DRIVER_RATING_SCHEMA) await client.query(statement);
      // Visual Coaching's AI-written lessons (visualLessonSchema.ts, docs/visual-coaching.md)
      for (const statement of VISUAL_LESSON_SCHEMA) await client.query(statement);
      // and their narration's audio (Phase 4)
      for (const statement of VISUAL_LESSON_NARRATION_SCHEMA) await client.query(statement);
      // progress, saved lessons and practice (Phase 6)
      for (const statement of VISUAL_LESSON_PROGRESS_SCHEMA) await client.query(statement);
      for (const statement of VISUAL_COACHING_PRACTICE_SCHEMA) await client.query(statement);
      // AI Race Director: race timelines, events and storyboards (raceDirectorSchema.ts, docs/ai-race-director.md)
      for (const statement of RACE_DIRECTOR_SCHEMA) await client.query(statement);
      await client.query(`CREATE TABLE IF NOT EXISTS racingcoach."CoachQuestions" (
        id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES racingcoach."Users"(id) ON DELETE CASCADE,
        question TEXT NOT NULL,
        answer TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`);
      await client.query('CREATE INDEX IF NOT EXISTS coach_questions_user ON racingcoach."CoachQuestions" (user_id, created_at DESC)');
      // Resolve the current account email without making a second copy of proposals or personal identifiers.
      await client.query(`CREATE OR REPLACE VIEW racingcoach."CoachConversationLog" AS
        SELECT u.email_address, q.* FROM racingcoach."Users" u JOIN (
          SELECT user_id, 'raceCoach' AS speaker, id, created_at, question, to_jsonb(answer) AS answer
          FROM racingcoach."CoachQuestions"
          UNION ALL
          SELECT user_id, 'setupEngineer', id, created_at, question, answer || jsonb_build_object('changes', changes)
          FROM racingcoach."SetupProposals"
        ) q ON q.user_id = u.id`);
      // The engineering car drawings and their review history (carViews/carViewSchema.ts, docs/car-views.md)
      for (const statement of CAR_VIEW_SCHEMA) await client.query(statement);
      // 3D Track Analysis's track map configurations: each track's calibration onto the imagery (track3d/trackMapSchema.ts)
      for (const statement of TRACK_MAP_SCHEMA) await client.query(statement);
      // The 3D Camera Manager's custom broadcast cameras and their history (broadcastCameras/cameraSchema.ts)
      for (const statement of TRACK_CAMERA_SCHEMA) await client.query(statement);
      // 3D Map Services' usage records: map sessions and provider errors (track3d/mapUsageSchema.ts)
      for (const statement of MAP_USAGE_SCHEMA) await client.query(statement);
      // RacingCoach Live Radio's connections to the Race Engineer agent: usage and latency, no words (liveRadioSchema.ts)
      for (const statement of LIVE_RADIO_SCHEMA) await client.query(statement);
      // AI avatars' sessions at Runway: usage, cost and latency, no words (avatars/schema.ts, docs/ai-avatars.md)
      for (const statement of AVATAR_SCHEMA) await client.query(statement);
      // The iRacing Setups library: setups an Admin's collector imported, and each import (carSetupLibrarySchema.ts)
      for (const statement of CAR_SETUP_LIBRARY_SCHEMA) await client.query(statement);
      // The lighting agents and their pairing codes (lighting/lightingSchema.ts, docs/lighting/README.md)
      for (const statement of LIGHTING_SCHEMA) await client.query(statement);
      // Agent Studio's registry, workflows, executions, queue and approvals (agentStudio/schema.ts, docs/agent-studio.md)
      for (const statement of AGENT_STUDIO_SCHEMA) await client.query(statement);
      // The telemetry collector's activity log, sent as it's written (src/lib/collectorLogs.ts). A run is one start
      // of the collector; seq numbers its lines, so a batch sent twice is stored once
      await client.query(`CREATE TABLE IF NOT EXISTS racingcoach."CollectorLogs" (
        id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES racingcoach."Users"(id) ON DELETE CASCADE,
        run_id UUID NOT NULL,
        seq INTEGER NOT NULL,
        logged_at TIMESTAMPTZ NOT NULL,
        received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        is_error BOOLEAN NOT NULL DEFAULT false,
        message TEXT NOT NULL,
        collector_version TEXT,
        UNIQUE (user_id, run_id, seq)
      )`);
      await client.query(
        'CREATE INDEX IF NOT EXISTS collector_logs_user_id_logged_at_idx ON racingcoach."CollectorLogs" (user_id, logged_at)'
      );
      // The log review agent's verdicts on those lines (src/lib/collectorLogReview.ts): one row per review of a
      // run's new lines (from_seq to to_seq), and when a problem was emailed to the site owner
      await client.query(`CREATE TABLE IF NOT EXISTS racingcoach."CollectorLogReviews" (
        id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES racingcoach."Users"(id) ON DELETE CASCADE,
        run_id UUID NOT NULL,
        from_seq INTEGER NOT NULL,
        to_seq INTEGER NOT NULL,
        reviewed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        problem BOOLEAN NOT NULL,
        title TEXT,
        explanation TEXT,
        fix TEXT,
        emailed_at TIMESTAMPTZ
      )`);
      await client.query(
        'CREATE INDEX IF NOT EXISTS collector_log_reviews_user_id_run_id_idx ON racingcoach."CollectorLogReviews" (user_id, run_id)'
      );
      // Every page view and click on the site (src/lib/activityLog.ts). user_id is null for visitors who
      // aren't signed in; visitor_id ties their rows together (and to the account they later sign up for),
      // session_id groups one browser tab's visit. occurred_at is when it happened in the browser,
      // logged_at when it reached the server (events are sent in batches). user_id has no foreign key: deleting an
      // account (deleteUser) anonymizes its rows instead, and IP addresses and browser details go after 13 months
      // (activityRetention.ts).
      await client.query(`CREATE TABLE IF NOT EXISTS racingcoach."ActivityLog" (
        id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        occurred_at TIMESTAMPTZ NOT NULL,
        logged_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        user_id INTEGER,
        visitor_id UUID NOT NULL,
        session_id UUID NOT NULL,
        event_type TEXT NOT NULL,
        path TEXT NOT NULL,
        page_title TEXT,
        referrer TEXT,
        element TEXT,
        element_id TEXT,
        label TEXT,
        target_href TEXT,
        viewport_width INTEGER,
        viewport_height INTEGER,
        language TEXT,
        ip_address TEXT,
        user_agent TEXT
      )`);
      // user_id used to reference Users ON DELETE CASCADE, which would delete a deleted account's activity
      await client.query(`DO $$ DECLARE fk TEXT; BEGIN
        FOR fk IN SELECT conname FROM pg_constraint
                  WHERE conrelid = 'racingcoach."ActivityLog"'::regclass AND contype = 'f' LOOP
          EXECUTE format('ALTER TABLE racingcoach."ActivityLog" DROP CONSTRAINT %I', fk);
        END LOOP;
      END $$`);
      await client.query('CREATE INDEX IF NOT EXISTS activity_log_occurred_at_idx ON racingcoach."ActivityLog" (occurred_at)');
      await client.query(
        'CREATE INDEX IF NOT EXISTS activity_log_user_id_occurred_at_idx ON racingcoach."ActivityLog" (user_id, occurred_at)'
      );
      await client.query(
        'CREATE INDEX IF NOT EXISTS activity_log_visitor_id_occurred_at_idx ON racingcoach."ActivityLog" (visitor_id, occurred_at)'
      );
      // Site-wide settings the Admin page changes (src/lib/siteSettings.ts), one row per setting
      await client.query(`CREATE TABLE IF NOT EXISTS racingcoach."SiteSettings" (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_by INTEGER REFERENCES racingcoach."Users"(id) ON DELETE SET NULL
      )`);
      // ACC's cars with pictures join Cars once (marked in SiteSettings, so deleting one later sticks)
      await addAccCars(client);
      await addTemerario(client);
      // The Car Types NASCAR, Rallycross and Off-Road replaced Oval and Dirt Road: existing cars moved once
      await recategorizeCars(client);
      // The Global Mazda MX-5 Cup's name, and iRacing's 2010 MX-5s back once (defaultCars.ts)
      await fixMazdaCars(client);
      // Every AI call a user or visitor made, for the Admin page's Rate Limiting section (src/lib/rateLimits.ts):
      // allowed or blocked (reason), and its weight against the limit. counted is false once the call failed (a
      // refund) or an admin reset the usage, so it no longer counts against the limit but stays in the report.
      // user_id is null for visitors who aren't signed in, who are counted by ip_address
      await client.query(`CREATE TABLE IF NOT EXISTS racingcoach."AiUsage" (
        id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        occurred_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        user_id INTEGER REFERENCES racingcoach."Users"(id) ON DELETE CASCADE,
        ip_address TEXT,
        feature TEXT NOT NULL,
        tier TEXT NOT NULL,
        weight INTEGER NOT NULL,
        allowed BOOLEAN NOT NULL,
        reason TEXT,
        counted BOOLEAN NOT NULL DEFAULT true,
        failed BOOLEAN NOT NULL DEFAULT false
      )`);
      // Tables made before counted was added get it here. A failed call was refunded, so it doesn't count
      const [{ counted_missing: countedMissing }] = (
        await client.query(`SELECT NOT EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'racingcoach' AND table_name = 'AiUsage' AND column_name = 'counted'
        ) AS counted_missing`)
      ).rows;
      if (countedMissing) {
        await client.query('ALTER TABLE racingcoach."AiUsage" ADD COLUMN counted BOOLEAN NOT NULL DEFAULT true');
        await client.query('UPDATE racingcoach."AiUsage" SET counted = false WHERE failed');
      }
      // The OpenAI tokens each AI call used, added up over its model calls, and the model it used
      // (src/lib/aiTokenUsage.ts). Calls from before these columns, and calls with no chat model, have 0
      await client.query(`ALTER TABLE racingcoach."AiUsage"
        ADD COLUMN IF NOT EXISTS input_tokens BIGINT NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS cached_input_tokens BIGINT NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS output_tokens BIGINT NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS model_calls INTEGER NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS model TEXT`);
      await client.query('CREATE INDEX IF NOT EXISTS ai_usage_occurred_at_idx ON racingcoach."AiUsage" (occurred_at)');
      await client.query('CREATE INDEX IF NOT EXISTS ai_usage_user_id_occurred_at_idx ON racingcoach."AiUsage" (user_id, occurred_at)');
      await client.query('CREATE INDEX IF NOT EXISTS ai_usage_ip_address_occurred_at_idx ON racingcoach."AiUsage" (ip_address, occurred_at)');
      // The Rate Limiting section's overrides: one user's or one IP address's own limit, unlimited or blocked
      await client.query(`CREATE TABLE IF NOT EXISTS racingcoach."RateLimitOverrides" (
        id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        user_id INTEGER REFERENCES racingcoach."Users"(id) ON DELETE CASCADE,
        ip_address TEXT,
        mode TEXT NOT NULL,
        limit_count INTEGER,
        period TEXT NOT NULL DEFAULT 'day',
        note TEXT NOT NULL DEFAULT '',
        expires_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        created_by INTEGER REFERENCES racingcoach."Users"(id) ON DELETE SET NULL,
        CHECK ((user_id IS NULL) <> (ip_address IS NULL))
      )`);
      await client.query(
        'CREATE UNIQUE INDEX IF NOT EXISTS rate_limit_overrides_user_id_idx ON racingcoach."RateLimitOverrides" (user_id) WHERE user_id IS NOT NULL'
      );
      await client.query(
        'CREATE UNIQUE INDEX IF NOT EXISTS rate_limit_overrides_ip_address_idx ON racingcoach."RateLimitOverrides" (ip_address) WHERE ip_address IS NOT NULL'
      );
      // Each version of the Terms of Service and Privacy Policy (src/lib/policyVersions.ts) a user accepted,
      // when, and how (source: signing up, the website's notice after a policy changed, or the collector's
      // installer; src/lib/policyAcceptances.ts). Accounts from before the policies have none
      await client.query(`CREATE TABLE IF NOT EXISTS racingcoach."PolicyAcceptances" (
        id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES racingcoach."Users"(id) ON DELETE CASCADE,
        policy TEXT NOT NULL,
        version TEXT NOT NULL,
        accepted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        UNIQUE (user_id, policy, version)
      )`);
      await client.query(
        `ALTER TABLE racingcoach."PolicyAcceptances" ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'signup'`
      );
      // A copy of each of this app's Stripe subscriptions (src/lib/stripeBilling.ts), re-read from Stripe on every
      // webhook event about it and by the Admin page's Sync from Stripe. A user has one row per subscription, so an
      // upgrade (a new subscription) keeps the old one. Users still holds the account's status and level; this is
      // only for the Subscribers page. Amounts are in the currency's minor units (cents): original_amount is the
      // price per billing period before discounts, current_amount Stripe's preview of the next invoice (null when
      // there won't be one). user_id is null until the subscription can be tied to an account, and after the account
      // is deleted: Delete Account keeps the billing history (deleteUser), with the former account's ID in
      // deleted_user_id and when in account_deleted_at.
      await client.query(`CREATE TABLE IF NOT EXISTS racingcoach."StripeSubscriptions" (
        stripe_subscription_id TEXT PRIMARY KEY,
        user_id INTEGER REFERENCES racingcoach."Users"(id) ON DELETE SET NULL,
        stripe_customer_id TEXT NOT NULL,
        livemode BOOLEAN NOT NULL,
        plan TEXT,
        stripe_product_id TEXT,
        stripe_price_id TEXT,
        status TEXT NOT NULL,
        currency TEXT NOT NULL,
        original_amount INTEGER,
        billing_interval TEXT,
        billing_interval_count INTEGER,
        current_amount INTEGER,
        next_invoice_at TIMESTAMPTZ,
        start_date TIMESTAMPTZ NOT NULL,
        current_period_start TIMESTAMPTZ,
        current_period_end TIMESTAMPTZ,
        cancel_at_period_end BOOLEAN NOT NULL DEFAULT false,
        cancel_at TIMESTAMPTZ,
        canceled_at TIMESTAMPTZ,
        ended_at TIMESTAMPTZ,
        latest_invoice_id TEXT,
        latest_invoice_status TEXT,
        latest_invoice_total INTEGER,
        last_payment_at TIMESTAMPTZ,
        last_payment_failed_at TIMESTAMPTZ,
        imported BOOLEAN NOT NULL DEFAULT false,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        synced_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`);
      await client.query(
        'CREATE INDEX IF NOT EXISTS stripe_subscriptions_user_id_idx ON racingcoach."StripeSubscriptions" (user_id, start_date)'
      );
      // When a disputed or fully refunded payment ended the subscription's paid access, and which it was
      // (revokeForReversedPayment in src/lib/stripeBilling.ts)
      await client.query(
        `ALTER TABLE racingcoach."StripeSubscriptions" ADD COLUMN IF NOT EXISTS access_revoked_at TIMESTAMPTZ,
           ADD COLUMN IF NOT EXISTS access_revoked_reason TEXT`
      );
      // Every discount Stripe applied to one of those subscriptions or its invoices, one row per Stripe discount
      // (discount_key is its di_ ID, or checkout:<session>:<coupon> when only the Checkout Session showed it). Rows are
      // history: they are never deleted, and the code and coupon details are kept even after the code is disabled or
      // deleted in Stripe, the discount runs out (expires_at) or is taken off the subscription (removed_at).
      // at_signup marks discounts applied by the checkout that started the subscription. promotion_code is what the
      // subscriber typed (e.g. LAUNCH25); code_status is 'known', 'coupon' (applied without a code, e.g. in the
      // Dashboard) or 'unknown' (Stripe no longer says which code it was).
      await client.query(`CREATE TABLE IF NOT EXISTS racingcoach."StripeDiscounts" (
        id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        discount_key TEXT NOT NULL UNIQUE,
        stripe_subscription_id TEXT NOT NULL,
        user_id INTEGER REFERENCES racingcoach."Users"(id) ON DELETE SET NULL,
        stripe_customer_id TEXT,
        stripe_checkout_session_id TEXT,
        at_signup BOOLEAN NOT NULL,
        stripe_coupon_id TEXT,
        stripe_promotion_code_id TEXT,
        promotion_code TEXT,
        code_status TEXT NOT NULL CHECK (code_status IN ('known', 'coupon', 'unknown')),
        coupon_name TEXT,
        percent_off NUMERIC(6, 3),
        amount_off INTEGER,
        amount_off_currency TEXT,
        duration TEXT,
        duration_in_months INTEGER,
        applied_at TIMESTAMPTZ NOT NULL,
        expires_at TIMESTAMPTZ,
        removed_at TIMESTAMPTZ,
        first_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`);
      await client.query(
        'CREATE INDEX IF NOT EXISTS stripe_discounts_subscription_idx ON racingcoach."StripeDiscounts" (stripe_subscription_id)'
      );
      await client.query('CREATE INDEX IF NOT EXISTS stripe_discounts_user_id_idx ON racingcoach."StripeDiscounts" (user_id)');
      // Billing history outlives the account (like CancellationReason): deleted_user_id is the deleted account's ID,
      // so its subscriptions and discounts still count as one subscriber. These tables first deleted with the account.
      for (const table of ['StripeSubscriptions', 'StripeDiscounts']) {
        await client.query(`ALTER TABLE racingcoach."${table}"
          ADD COLUMN IF NOT EXISTS deleted_user_id INTEGER,
          ADD COLUMN IF NOT EXISTS account_deleted_at TIMESTAMPTZ`);
        await client.query(`DO $$ DECLARE fk TEXT; BEGIN
          FOR fk IN SELECT conname FROM pg_constraint
                    WHERE conrelid = 'racingcoach."${table}"'::regclass AND contype = 'f' AND confdeltype = 'c' LOOP
            EXECUTE format('ALTER TABLE racingcoach."${table}" DROP CONSTRAINT %I', fk);
            ALTER TABLE racingcoach."${table}" ADD FOREIGN KEY (user_id) REFERENCES racingcoach."Users"(id) ON DELETE SET NULL;
          END LOOP;
        END $$`);
      }
      await client.query(
        'CREATE INDEX IF NOT EXISTS stripe_discounts_code_idx ON racingcoach."StripeDiscounts" (upper(promotion_code))'
      );
      // Stripe webhook events already handled, so a redelivered event is skipped (processed_at is null while one is
      // being handled). Kept 90 days; Stripe stops retrying an event after 3 days.
      await client.query(`CREATE TABLE IF NOT EXISTS racingcoach."StripeWebhookEvents" (
        event_id TEXT PRIMARY KEY,
        event_type TEXT NOT NULL,
        event_created TIMESTAMPTZ NOT NULL,
        received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        processed_at TIMESTAMPTZ
      )`);
      await client.query(
        'CREATE INDEX IF NOT EXISTS stripe_webhook_events_received_at_idx ON racingcoach."StripeWebhookEvents" (received_at)'
      );
      // The cookie consent audit trail (src/lib/cookieConsentRecords.ts): one row per choice, never overwritten. No IP
      // address or user agent. Consent evidence outlives the account (like CancellationReason), so user_id is set NULL
      // when it's deleted; rows are purged after the retention period instead.
      await client.query(`CREATE TABLE IF NOT EXISTS racingcoach."CookieConsents" (
        id UUID PRIMARY KEY,
        browser_id UUID NOT NULL,
        user_id INTEGER REFERENCES racingcoach."Users"(id) ON DELETE SET NULL,
        user_linked_at TIMESTAMPTZ,
        recorded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        action TEXT NOT NULL CHECK (action IN ('accepted', 'rejected', 'customized', 'withdrawn', 'updated')),
        categories JSONB NOT NULL,
        cookie_policy_version TEXT NOT NULL,
        banner_version TEXT NOT NULL,
        purposes_version INTEGER NOT NULL,
        notice_language TEXT NOT NULL,
        region TEXT NOT NULL,
        country TEXT,
        method TEXT NOT NULL CHECK (method IN ('banner', 'preferenceCenter'))
      )`);
      await client.query('CREATE INDEX IF NOT EXISTS cookie_consents_browser_idx ON racingcoach."CookieConsents" (browser_id)');
      await client.query('CREATE INDEX IF NOT EXISTS cookie_consents_user_idx ON racingcoach."CookieConsents" (user_id)');
      await client.query('CREATE INDEX IF NOT EXISTS cookie_consents_recorded_at_idx ON racingcoach."CookieConsents" (recorded_at)');
      // Data subject rights: privacy requests, their history, jobs, exports and the erasure ledger (privacyDb.ts)
      for (const statement of PRIVACY_SCHEMA) await client.query(statement);
      for (const statement of MARKETING_SCHEMA) await client.query(statement);
      if (isLiveServer()) {
        const jobId = await launchDriverRating(client);
        if (jobId) console.log(`Driver Rating launch: everyone, historical backfill job ${jobId}`);
        const precisionJob = await recalculateForPrecision(client);
        if (precisionJob) console.log(`Driver Rating: recalculating every rating to two decimal places, job ${precisionJob}`);
      }
      const removed = await removeSharedIRacePlanConnections(client);
      if (removed.connections) {
        console.log(`Removed the site owner's iRacePlan connection from ${removed.connections} accounts (${removed.races} synced races)`);
      }
    }).catch((error) => {
      schemaReady = null;
      throw error;
    });
  }
  return schemaReady;
}

// Accounts used to start with a copy of the site owner's iRacePlan connection (its API key, iRacing customer ID and
// name), which disclosed the owner's identity and credential. Only IRACEPLAN_SHARED_ACCOUNTS keep one; the other copies
// go, with the races synced through them (the owner's races). Run by ensureUserSchema; nothing matches once they're gone.
export async function removeSharedIRacePlanConnections(client: {
  query: (sql: string, params?: unknown[]) => Promise<{ rowCount: number | null }>;
}): Promise<{ connections: number; races: number }> {
  const copies = `SELECT c.user_id FROM racingcoach."IRacePlanConnections" c
    JOIN racingcoach."Users" u ON u.id = c.user_id
    JOIN racingcoach."IRacePlanConnections" o ON o.user_id = (SELECT id FROM racingcoach."Users" WHERE lower(email_address) = $1)
    WHERE lower(u.email_address) <> ALL($2) AND (c.api_key = o.api_key OR c.iracing_customer_id = o.iracing_customer_id)`;
  const races = await client.query(`DELETE FROM racingcoach."RaceResults" WHERE source = 'iraceplan' AND user_id IN (${copies})`, [
    OWNER_EMAIL,
    IRACEPLAN_SHARED_ACCOUNTS,
  ]);
  const connections = await client.query(`DELETE FROM racingcoach."IRacePlanConnections" WHERE user_id IN (${copies})`, [
    OWNER_EMAIL,
    IRACEPLAN_SHARED_ACCOUNTS,
  ]);
  return { connections: connections.rowCount ?? 0, races: races.rowCount ?? 0 };
}

// Stored as "scrypt$<salt hex>$<hash hex>" so the format is self-describing.
async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scryptAsync(password, salt, KEY_LENGTH);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, saltHex, hashHex] = stored.split('$');
  if (scheme !== 'scrypt' || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = await scryptAsync(password, Buffer.from(saltHex, 'hex'), expected.length);
  return timingSafeEqual(actual, expected);
}

function rowToUser(row: Record<string, unknown>): User {
  return {
    id: Number(row.id),
    userName: row.user_name as string,
    emailAddress: row.email_address as string,
    accountStatus: row.account_status as string,
    membershipLevel: (row.membership_level as string | null) ?? MEMBERSHIP_LEVEL.bronze,
    role: row.role as string,
    preferredLanguage: isLanguage(row.preferred_language) ? row.preferred_language : DEFAULT_LANGUAGE,
    country: cleanCountry(row.country),
    theme: isTheme(row.theme) ? row.theme : DEFAULT_THEME,
    units: isUnits(row.units) ? row.units : DEFAULT_UNITS,
    brakeBeeps: row.brake_beeps !== false,
    brakeBeepsVolume: brakeBeepsVolume(row.brake_beeps_volume),
    hasPassword: row.has_password !== false,
    emailVerified: row.email_verified_at != null,
    signupDate: (row.signup_date as string | null) ?? null,
    subscriptionEndDate: (row.subscription_end_date as string | null) ?? null,
    stripeSubscriptionId: (row.stripe_subscription_id as string | null) ?? null,
    stripeCustomerId: (row.stripe_customer_id as string | null) ?? null,
  };
}

// Every account starts as a User; admins change roles on the Admin page. The site owner's address becomes Admin only
// once it's confirmed (ownerPrivileges), so registering it first gets nobody anything

export async function createUser(input: {
  userName: string;
  emailAddress: string;
  // Null for an account made by signing in with another service: it gets a random password nobody knows
  password: string | null;
  preferredLanguage: Language;
  country: string | null;
  promoCode: string | null;
  acceptedPolicies: PolicyVersions;
  // True when the address is already proven, e.g. by Google sign-in (its email_verified claim)
  emailVerified?: boolean;
}): Promise<User> {
  await ensureUserSchema();
  const passwordHash = await hashPassword(input.password ?? randomBytes(32).toString('hex'));
  try {
    // The account starts at the Bronze level, with its own copy of the default cars to edit in
    // the Car Data tab
    return await transaction(async (client) => {
      const { rows } = await client.query(
        `INSERT INTO racingcoach."Users"
           (user_name, email_address, password, account_status, membership_level, signup_date, role, preferred_language,
            promo_code, has_password, country, email_verified_at)
         VALUES ($1, $2, $3, $6, $8, $4, $5, $7, $9, $10, $11, CASE WHEN $12::boolean THEN now() END)
         RETURNING ${USER_COLUMNS}`,
        [
          input.userName,
          input.emailAddress,
          passwordHash,
          new Date().toISOString(),
          ROLES.user,
          ACCOUNT_STATUS.unsubscribed,
          input.preferredLanguage,
          MEMBERSHIP_LEVEL.bronze,
          input.promoCode,
          input.password !== null,
          input.country,
          input.emailVerified === true,
        ]
      );
      let user = rowToUser(rows[0]);
      // Creating the account accepts the Terms of Service and Privacy Policy versions the signup form showed
      for (const [policy, version] of Object.entries(input.acceptedPolicies)) {
        await client.query(
          'INSERT INTO racingcoach."PolicyAcceptances" (user_id, policy, version) VALUES ($1, $2, $3)',
          [user.id, policy, version]
        );
      }
      if (input.emailVerified) user = await ownerPrivileges(client, user);
      return user;
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new EmailTakenError();
    }
    throw error;
  }
}

// What the site owner's own addresses get, once confirmed: OWNER_EMAIL the Admin role, and the owner's other accounts
// (IRACEPLAN_SHARED_ACCOUNTS) a copy of the owner's iRacePlan API key, so Race Trends works straight away (nobody else
// gets it, as it carries the owner's iRacing identity). Never by the address alone: anyone can sign up with an address
// they don't own, so this runs only when it has been proven (an emailed link, or Google). Returns the user as it is now.
async function ownerPrivileges(client: PoolClient, user: User): Promise<User> {
  const email = user.emailAddress.trim().toLowerCase();
  await client.query(
    `INSERT INTO racingcoach."IRacePlanConnections" (user_id, api_key, iracing_customer_id, iracing_name)
     SELECT $1, c.api_key, c.iracing_customer_id, c.iracing_name
     FROM racingcoach."IRacePlanConnections" c
     JOIN racingcoach."Users" u ON u.id = c.user_id
     WHERE lower(u.email_address) = $2 AND u.id <> $1 AND $3 = ANY($4)
     ON CONFLICT DO NOTHING`,
    [user.id, OWNER_EMAIL, email, IRACEPLAN_SHARED_ACCOUNTS]
  );
  if (email !== OWNER_EMAIL || user.role === ROLES.admin) return user;
  const { rows } = await client.query(`UPDATE racingcoach."Users" SET role = $2 WHERE id = $1 RETURNING ${USER_COLUMNS}`, [
    user.id,
    ROLES.admin,
  ]);
  return rowToUser(rows[0]);
}

// For a sign-in that proves the address (Google) on an account whose address was never confirmed: whoever made the
// account may not own the address, so their password and every session are cleared (has_password false, so the
// Account page hides Change Password until Forgot Password sets one) and the address is marked confirmed. Returns the
// account as it is now, or null when it no longer exists.
export async function claimUnverifiedAccount(userId: number): Promise<User | null> {
  await ensureUserSchema();
  const passwordHash = await hashPassword(randomBytes(32).toString('hex'));
  await transaction(async (client) => {
    await client.query(
      'UPDATE racingcoach."Users" SET password = $1, has_password = false WHERE id = $2 AND email_verified_at IS NULL',
      [passwordHash, userId]
    );
    await client.query('DELETE FROM racingcoach."Sessions" WHERE user_id = $1', [userId]);
    await client.query('DELETE FROM racingcoach."PasswordResets" WHERE user_id = $1', [userId]);
    await client.query('DELETE FROM racingcoach."CollectorKeys" WHERE user_id = $1', [userId]);
  });
  return markEmailVerified(userId);
}

// Records that the account's email address is confirmed (an emailed link, or a Google sign-in for it), and gives the
// owner's addresses their privileges. Returns the account, or null when it no longer exists.
export async function markEmailVerified(userId: number): Promise<User | null> {
  await ensureUserSchema();
  return transaction(async (client) => {
    const { rows } = await client.query(
      `UPDATE racingcoach."Users" SET email_verified_at = COALESCE(email_verified_at, now()) WHERE id = $1
       RETURNING ${USER_COLUMNS}`,
      [userId]
    );
    if (!rows[0]) return null;
    await client.query('DELETE FROM racingcoach."EmailVerifications" WHERE user_id = $1', [userId]);
    return ownerPrivileges(client, rowToUser(rows[0]));
  });
}

// Returns the user only when the email exists and the password matches.
export async function authenticateUser(emailAddress: string, password: string): Promise<User | null> {
  await ensureUserSchema();
  const [row] = await query(
    `SELECT ${USER_COLUMNS}, password FROM racingcoach."Users" WHERE lower(email_address) = lower($1)`,
    [emailAddress]
  );
  if (!row) return null;
  const ok = await verifyPassword(password, row.password as string);
  return ok ? rowToUser(row) : null;
}

// Whether the password is the user's current one (the Account page's Change Password checks it first).
export async function verifyUserPassword(userId: number, password: string): Promise<boolean> {
  await ensureUserSchema();
  const [row] = await query('SELECT password FROM racingcoach."Users" WHERE id = $1', [userId]);
  return row ? verifyPassword(password, row.password as string) : false;
}

export async function getUserByEmail(emailAddress: string): Promise<User | null> {
  await ensureUserSchema();
  const [row] = await query(`SELECT ${USER_COLUMNS} FROM racingcoach."Users" WHERE lower(email_address) = lower($1)`, [
    emailAddress,
  ]);
  return row ? rowToUser(row) : null;
}

export class RoleChangeError extends Error {
  constructor(readonly reason: 'not-found' | 'own-role' | 'last-admin') {
    super(`Role change refused: ${reason}`);
  }
}

// Sets a user's role from the Admin page. An admin can't change their own role (so they can't lock
// themselves out), and the last Admin can't be demoted. Returns the user's name and new role.
export async function setUserRole(userId: number, role: Role, changedBy: number): Promise<{ userName: string; role: Role }> {
  await ensureUserSchema();
  if (userId === changedBy) throw new RoleChangeError('own-role');
  return transaction(async (client) => {
    // Locks the Admin rows too, so two admins demoting each other at once can't leave none
    const { rows } = await client.query(
      'SELECT id, user_name, role FROM racingcoach."Users" WHERE id = $1 OR role = $2 FOR UPDATE',
      [userId, ROLES.admin]
    );
    const target = rows.find((row) => Number(row.id) === userId);
    if (!target) throw new RoleChangeError('not-found');
    const admins = rows.filter((row) => row.role === ROLES.admin).length;
    if (target.role === ROLES.admin && role !== ROLES.admin && admins <= 1) throw new RoleChangeError('last-admin');
    await client.query('UPDATE racingcoach."Users" SET role = $1 WHERE id = $2', [role, userId]);
    return { userName: target.user_name as string, role };
  });
}

// Sets a user's membership level from the Admin page's User Roles section. Stripe still changes it
// when the user buys a plan, and getUserById drops a Subscribed or Canceled account back to Bronze once
// its subscription end date has passed. Returns the user's name, or null when there's no such user.
export async function setMembershipLevel(userId: number, membershipLevel: MembershipLevel): Promise<string | null> {
  await ensureUserSchema();
  const [row] = await query('UPDATE racingcoach."Users" SET membership_level = $1 WHERE id = $2 RETURNING user_name', [
    membershipLevel,
    userId,
  ]);
  return row ? (row.user_name as string) : null;
}

export async function setPreferredLanguage(userId: number, language: Language): Promise<void> {
  await ensureUserSchema();
  await query('UPDATE racingcoach."Users" SET preferred_language = $1 WHERE id = $2', [language, userId]);
}

export async function setCountry(userId: number, country: string | null): Promise<void> {
  await ensureUserSchema();
  await query('UPDATE racingcoach."Users" SET country = $1 WHERE id = $2', [country, userId]);
}

export async function setTheme(userId: number, theme: Theme): Promise<void> {
  await ensureUserSchema();
  await query('UPDATE racingcoach."Users" SET theme = $1 WHERE id = $2', [theme, userId]);
}

export async function setUnits(userId: number, units: Units): Promise<void> {
  await ensureUserSchema();
  await query('UPDATE racingcoach."Users" SET units = $1 WHERE id = $2', [units, userId]);
}

export async function setBrakeBeeps(userId: number, brakeBeeps: boolean): Promise<void> {
  await ensureUserSchema();
  await query('UPDATE racingcoach."Users" SET brake_beeps = $1 WHERE id = $2', [brakeBeeps, userId]);
}

function brakeBeepsVolume(value: unknown): number {
  const volume = Number(value);
  return isBrakeBeepsVolume(volume) ? volume : DEFAULT_BRAKE_BEEPS_VOLUME;
}

export async function setBrakeBeepsVolume(userId: number, volume: number): Promise<void> {
  await ensureUserSchema();
  await query('UPDATE racingcoach."Users" SET brake_beeps_volume = $1 WHERE id = $2', [volume, userId]);
}

// The longest In-Car AI Coach Instructions a user can save
export const MAX_IN_CAR_COACH_INSTRUCTIONS = 4000;

// What the user tells their In-Car AI Coach to do and not to do, e.g. "Play a sound when I cross
// the start/finish line". Empty when they haven't written any.
export async function getInCarCoachInstructions(userId: number): Promise<string> {
  await ensureUserSchema();
  const rows = await query('SELECT in_car_coach_instructions FROM racingcoach."Users" WHERE id = $1', [userId]);
  return (rows[0]?.in_car_coach_instructions as string | undefined) ?? '';
}

export async function setInCarCoachInstructions(userId: number, instructions: string): Promise<void> {
  await ensureUserSchema();
  await query('UPDATE racingcoach."Users" SET in_car_coach_instructions = $1 WHERE id = $2', [instructions, userId]);
}

// Also signs the user out everywhere, since an old session may belong to
// whoever knew the previous password.
export async function updatePassword(userId: number, password: string): Promise<void> {
  await ensureUserSchema();
  const passwordHash = await hashPassword(password);
  await transaction(async (client) => {
    await client.query('UPDATE racingcoach."Users" SET password = $1, has_password = true WHERE id = $2', [passwordHash, userId]);
    await client.query('DELETE FROM racingcoach."Sessions" WHERE user_id = $1', [userId]);
  });
}

export async function getUserById(id: number): Promise<User | null> {
  await ensureUserSchema();
  // A subscription whose end date has passed (e.g. a failed renewal) is expired, and the account is back
  // at Bronze. A canceled one keeps its level until the end of the period it paid for. The lap retention job
  // (lapRetention.ts) does the same for every account each hour.
  await query(END_LAPSED_MEMBERSHIPS_SQL, [new Date().toISOString(), id]);
  const [row] = await query(`SELECT ${USER_COLUMNS} FROM racingcoach."Users" WHERE id = $1`, [id]);
  return row ? rowToUser(row) : null;
}

// Stripe purchases only change account_status and membership_level; the role
// (Admin, Coach or User) never changes with a subscription.

// Links a completed Checkout Session to the user who started it and sets the
// plan's level (Silver or Gold). The paid period is one month or one year from
// now, depending on the plan, until syncSubscription (called next) sets Stripe's own
// period end (stripeProjection.ts); an upgrade starts a new period the same way.
export async function startSubscription(
  userId: number,
  stripeCustomerId: string,
  stripeSubscriptionId: string,
  plan: Plan
): Promise<void> {
  await ensureUserSchema();
  await query(
    `UPDATE racingcoach."Users" SET stripe_customer_id = $1, stripe_subscription_id = $2, account_status = $5,
       membership_level = $6, subscription_end_date = $3
     WHERE id = $4`,
    [
      stripeCustomerId,
      stripeSubscriptionId,
      PLANS[plan].period === 'annual' ? oneYearFrom() : oneMonthFrom(),
      userId,
      ACCOUNT_STATUS.subscribed,
      PLANS[plan].level,
    ]
  );
}

// After Stripe has canceled the user's subscription: marks the account Canceled (keeping
// subscription_end_date, the end of the paid period) and saves why they canceled.
export async function recordCancellation(
  user: User,
  cancellation: { reason: string; notes: string | null; canceledAt: string; stripeSubscriptionId: string }
): Promise<void> {
  await ensureUserSchema();
  await transaction(async (client) => {
    await client.query('UPDATE racingcoach."Users" SET account_status = $1 WHERE id = $2', [
      ACCOUNT_STATUS.canceled,
      user.id,
    ]);
    await client.query(
      `INSERT INTO racingcoach."CancellationReason"
         (user_id, user_name, email_address, canceled_at, reason, notes, stripe_subscription_id, subscription_end_date)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        user.id,
        user.userName,
        user.emailAddress,
        cancellation.canceledAt,
        cancellation.reason,
        cancellation.notes,
        cancellation.stripeSubscriptionId,
        user.subscriptionEndDate,
      ]
    );
  });
}

// The Account page's Delete Account: deletes the user and everything tied to them (laps, logs, Car Data, races,
// Debrief Coach runs, Discord link, keys, sessions...; those tables cascade from Users). Their cancellation
// feedback is kept without the copy of their name and email, and so is their billing history (StripeSubscriptions
// and StripeDiscounts, for the Subscribers page), marked with the former account's ID. Its ActivityLog rows are anonymized.
export async function deleteUser(userId: number): Promise<void> {
  await ensureUserSchema();
  await transaction((client) => deleteUserWith(client, userId));
}

// deleteUser on a caller's transaction (dataErasure.ts records the deletion in the same one). Its privacy requests
// stay as the record of how they were handled, with the account's ID in deleted_user_id and its contact details gone.
export async function deleteUserWith(client: { query: (sql: string, params?: unknown[]) => Promise<unknown> }, userId: number): Promise<void> {
  await client.query(
    'UPDATE racingcoach."CancellationReason" SET user_name = NULL, email_address = NULL WHERE user_id = $1',
    [userId]
  );
  // Deleting the user then sets their user_id to NULL
  for (const table of ['StripeSubscriptions', 'StripeDiscounts']) {
    await client.query(
      `UPDATE racingcoach."${table}" SET deleted_user_id = user_id, account_deleted_at = now() WHERE user_id = $1`,
      [userId]
    );
  }
  await client.query(
    `UPDATE racingcoach."PrivacyRequests" SET deleted_user_id = user_id, requester_email = NULL, requester_name = NULL, updated_at = now()
     WHERE user_id = $1`,
    [userId]
  );
  // The website activity log has no foreign key, so it's anonymized here (activityRetention.ts)
  await client.query(ANONYMIZE_DELETED_ACCOUNT_ACTIVITY_SQL, anonymizeParams(userId));
  await client.query('DELETE FROM racingcoach."Users" WHERE id = $1', [userId]);
}

// The longest name an account can have (the Create an Account page's limit too)
export const MAX_USER_NAME_LENGTH = 100;

// Correcting the account's name from Privacy & Data Rights (Article 16)
export async function setUserName(userId: number, userName: string): Promise<void> {
  await ensureUserSchema();
  await query('UPDATE racingcoach."Users" SET user_name = $1 WHERE id = $2', [userName, userId]);
}

export async function setStatusBySubscriptionId(
  stripeSubscriptionId: string,
  accountStatus: string
): Promise<void> {
  await ensureUserSchema();
  await query('UPDATE racingcoach."Users" SET account_status = $1 WHERE stripe_subscription_id = $2', [
    accountStatus,
    stripeSubscriptionId,
  ]);
}
