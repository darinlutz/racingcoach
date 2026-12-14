import type { ConsentCategory } from './cookieConsent.ts';

// Every cookie and browser storage item RacingCoach.app's pages set, from the audit in docs/cookie-consent.md. The
// Cookie Policy's tables (src/lib/legal.ts) and the preference center's lists are made from it, and withdrawing
// consent removes the browser storage of the categories withdrawn. Add a row here (and update the Cookie Policy's
// version) before adding anything that stores or reads information in the browser; a new optional category also
// goes in OFFERED_CATEGORIES (src/lib/cookieConsent.ts). Imports only a type, so Node runs it directly.

export type StorageKind = 'cookie' | 'localStorage' | 'sessionStorage';

export type InventoryItem = {
  name: string;
  kind: StorageKind;
  category: ConsentCategory;
  provider: string;
  firstParty: boolean;
  httpOnly?: boolean;
  duration: string;
  purpose: string;
};

export const COOKIE_INVENTORY: InventoryItem[] = [
  {
    name: 'session',
    kind: 'cookie',
    category: 'necessary',
    provider: 'RacingCoach.app',
    firstParty: true,
    httpOnly: true,
    duration: '7 days, or until you log out',
    purpose: 'Keeps you signed in after you log in. Holds a random token; the server stores only a hash of it.',
  },
  {
    name: 'cookie_consent',
    kind: 'cookie',
    category: 'necessary',
    provider: 'RacingCoach.app',
    firstParty: true,
    httpOnly: true,
    duration: '180 days',
    purpose: 'Remembers your cookie choices, so optional cookies stay off (or on) as you chose and you are not asked again on every page.',
  },
  {
    name: 'google_oauth_state',
    kind: 'cookie',
    category: 'necessary',
    provider: 'RacingCoach.app',
    firstParty: true,
    httpOnly: true,
    duration: '10 minutes',
    purpose: 'Set only when you choose to sign in with Google. Protects the sign-in against forgery (OAuth state and PKCE verifier).',
  },
  {
    name: 'discord_oauth_state',
    kind: 'cookie',
    category: 'necessary',
    provider: 'RacingCoach.app',
    firstParty: true,
    httpOnly: true,
    duration: '10 minutes',
    purpose: 'Set only when you choose to connect your Discord account. Protects the connection against forgery (OAuth state).',
  },
  {
    name: 'language',
    kind: 'cookie',
    category: 'necessary',
    provider: 'RacingCoach.app',
    firstParty: true,
    duration: '1 year',
    purpose: 'The site language you chose (English, Portuguese, Spanish, German, French or Italian), set when you pick it, sign up or log in, so pages stay in that language.',
  },
  {
    name: 'theme',
    kind: 'cookie',
    category: 'necessary',
    provider: 'RacingCoach.app',
    firstParty: true,
    duration: '1 year',
    purpose: 'The Dark Mode or Light Mode you chose with the Theme toggle.',
  },
  {
    name: 'units',
    kind: 'cookie',
    category: 'necessary',
    provider: 'RacingCoach.app',
    firstParty: true,
    duration: '1 year',
    purpose: 'The Standard or Metric units you chose.',
  },
  {
    name: 'liveRacing.leadAnnouncer, liveRacing.colorAnnouncer, liveRacing.satelliteOpacity, liveRacing.circleMap, liveRacing.videoView, liveRacing.syncMapToVideo, liveRacing.tab, virtualCircuit.settings',
    kind: 'localStorage',
    category: 'necessary',
    provider: 'RacingCoach.app',
    firstParty: true,
    duration: 'Until you clear your browser data',
    purpose:
      'The Lead Announcer and Color Announcer checkboxes you ticked, how see-through you set the satellite map, whether the map is shown as the track, a circle or in 3D, and the live video view (track map, video or both) and whether the map follows the video, on the Live Racing page, which of its tabs you last had open, and the camera, graphics quality, time of day and display choices on its 3D Virtual Circuit tab (signed-in users only).',
  },
  {
    name: 'setups.drawingDebug',
    kind: 'localStorage',
    category: 'necessary',
    provider: 'RacingCoach.app',
    firstParty: true,
    duration: 'Until you clear your browser data',
    purpose: 'Whether the SVG debug switch on the Setups page’s engineering drawings is on (Admins only).',
  },
  {
    name: 'track3d.preferences',
    kind: 'localStorage',
    category: 'necessary',
    provider: 'RacingCoach.app',
    firstParty: true,
    duration: 'Until you clear your browser data',
    purpose:
      'The camera, car display and playback settings you saved with Save as my preferred settings in Lap Compare’s 3D Track Analysis (signed-in users only); nothing is stored until you press it.',
  },
  {
    name: 'setups.suspensionDrawing',
    kind: 'sessionStorage',
    category: 'necessary',
    provider: 'RacingCoach.app',
    firstParty: true,
    duration: 'Until the browser tab is closed',
    purpose: 'Whether the Setups page’s Suspension tab shows the 2D engineering drawings or the interactive 3D car, kept while you move between its tabs.',
  },
  {
    name: 'tv_pairing',
    kind: 'cookie',
    category: 'necessary',
    provider: 'RacingCoach.app',
    firstParty: true,
    httpOnly: true,
    duration: '10 minutes',
    purpose: 'Set only on a TV opening RacingCoach.app TV. Lets only that TV collect its sign-in once you enter its pairing code. Holds a random secret; the server stores only a hash of it.',
  },
  {
    name: 'tv_session',
    kind: 'cookie',
    category: 'necessary',
    provider: 'RacingCoach.app',
    firstParty: true,
    httpOnly: true,
    duration: '30 days, or until you unpair the TV',
    purpose: 'Keeps a paired TV signed in to RacingCoach.app TV, for watching Live Racing and its commentary only. Holds a random token; the server stores only a hash of it.',
  },
  {
    name: 'tv.screenEdges, tv.commentary, tv.leadAnnouncer, tv.colorAnnouncer, tv.volume, tv.muted, tv.satellite, tv.circleMap, tv.virtualCircuit, tv.videoSound',
    kind: 'localStorage',
    category: 'necessary',
    provider: 'RacingCoach.app',
    firstParty: true,
    duration: 'Until you clear your browser data',
    purpose: 'On a TV using RacingCoach.app TV: the screen edges, commentary, announcer, volume, mute, satellite map, track map or circle, 3D Virtual Circuit and live video sound choices made with the remote.',
  },
  {
    name: 'visitor_id',
    kind: 'cookie',
    category: 'analytics',
    provider: 'RacingCoach.app',
    firstParty: true,
    httpOnly: true,
    duration: '1 year',
    purpose: 'A random ID that recognizes your browser across visits in our own activity log of page views and clicks, including before you sign up or log in.',
  },
  {
    name: 'activitySessionId',
    kind: 'sessionStorage',
    category: 'analytics',
    provider: 'RacingCoach.app',
    firstParty: true,
    duration: 'Until the browser tab is closed',
    purpose: 'A random ID that groups the page views and clicks of one browser tab in our activity log.',
  },
  {
    name: '_ga, _ga_*', kind: 'cookie', category: 'analytics', provider: 'Google Analytics', firstParty: true,
    duration: 'Up to 180 days', purpose: 'Recognizes a browser and groups visits into sessions for audience and conversion measurement.',
  },
  {
    name: '_gcl_*', kind: 'cookie', category: 'marketing', provider: 'Google Ads', firstParty: true,
    duration: 'Up to 90 days', purpose: 'Relates ad clicks to signups and purchases, not personalized advertising.',
  },
  {
    name: '_gcl_ls', kind: 'localStorage', category: 'marketing', provider: 'Google Ads', firstParty: true,
    duration: 'Until cleared or withdrawn', purpose: 'Stores ad click information for conversion measurement.',
  },
];

// Browser storage keys (not cookies) of one category, for removing them when consent is withdrawn
export function storageKeysOf(category: ConsentCategory, kind: 'localStorage' | 'sessionStorage'): string[] {
  return COOKIE_INVENTORY.filter((item) => item.category === category && item.kind === kind).flatMap((item) =>
    item.name.split(',').map((name) => name.trim())
  );
}
