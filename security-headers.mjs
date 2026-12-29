// The HTTP security headers on every response (next.config.js headers()). Plain JavaScript with no imports, so
// next.config.js and the tests (scripts/launch-hardening.test.mjs) share it. docs/launch-readiness-audit-2026-11-07.md
// F-24.
//
// Two Content-Security-Policies:
// - ENFORCED: what can't break a working page. frame-ancestors 'none' stops the site being framed (clickjacking of
//   Delete Account, Change Password or the Admin page); object-src, base-uri; form-action allows the site and Stripe,
//   as Chrome checks form-action on the redirect too (Pricing's form posts to /api/create-checkout-session, which
//   redirects to checkout.stripe.com; Manage Billing's to /api/billing-portal, which redirects to billing.stripe.com).
// - REPORT_ONLY: the whole policy, which browsers only report against (to /api/csp-report, logged as "CSP report"),
//   so it can be enforced once a while of real use shows nothing legitimate would be blocked. Scripts still need
//   'unsafe-inline': Next.js's own inline scripts would need a nonce per response to drop it.
// The browser only leaves the site for Stripe checkout and the sign-in providers (navigations, which CSP doesn't
// govern), privacy exports downloaded from Cloudflare R2 and
// Cloudflare Stream's live video (played from customer-<code>.cloudflarestream.com).

const R2 = 'https://*.r2.cloudflarestorage.com';
// Cloudflare Stream's live video (docs/live-video.md): hls.js fetches the playlists and segments, and Safari plays
// them as media itself
const STREAM = 'https://*.cloudflarestream.com';
// Cesium ion's terrain for 3D Track Analysis (docs/track-3d-analysis.md), only when CESIUM_ION_TOKEN is set: the
// browser asks api.cesium.com for the asset's endpoint and streams the terrain from assets.ion.cesium.com
const LIVEKIT = 'wss://*.livekit.cloud https://*.livekit.cloud';
const CESIUM_ION = 'https://api.cesium.com https://assets.ion.cesium.com';
// Google's Photorealistic 3D Tiles (3D Map Services, phase 7), only for viewers the Admin page allows them: the browser
// fetches the root tileset and every tile (glTF, textures inside) from tile.googleapis.com itself
const GOOGLE_TILES = 'https://tile.googleapis.com';
const MEASUREMENT = 'https://www.googletagmanager.com https://*.google-analytics.com https://*.analytics.google.com https://www.google.com https://www.googleadservices.com https://googleads.g.doubleclick.net https://pagead2.googlesyndication.com https://stats.g.doubleclick.net';

export const ENFORCED_CSP = [
  "frame-ancestors 'none'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self' https://checkout.stripe.com https://billing.stripe.com",
].join('; ');

export function reportOnlyCsp({ dev = false } = {}) {
  return [
    "default-src 'self'",
    // Next.js's inline scripts; the dev server also evaluates code and talks over a WebSocket
    `script-src 'self' 'unsafe-inline' https://www.googletagmanager.com https://www.googleadservices.com https://www.google.com${dev ? " 'unsafe-eval'" : ''}`,
    "style-src 'self' 'unsafe-inline'",
    // The profile picture cropper and the 3D view draw to canvases (blob: and data: images); the Account page shows
    // the linked Discord account's avatar from Discord's CDN
    `img-src 'self' data: blob: https://cdn.discordapp.com ${MEASUREMENT}`,
    "font-src 'self' data:",
    // blob: is the page's own data (e.g. the engine sound played under the announcers, read with fetch). Live Radio
    // (docs/live-radio.md) talks to ElevenLabs' API and its LiveKit WebRTC servers, and the AI Coach's avatar
    // (docs/ai-avatars.md) to RacingCoach's own LiveKit Cloud project
    `connect-src 'self' blob: wss://api.elevenlabs.io https://api.elevenlabs.io wss://livekit.rtc.elevenlabs.io https://livekit.rtc.elevenlabs.io ${LIVEKIT} ${R2} ${STREAM} ${CESIUM_ION} ${GOOGLE_TILES} ${MEASUREMENT}${dev ? ' ws: wss:' : ''}`,
    `media-src 'self' blob: data: ${R2} ${STREAM}`,
    "worker-src 'self' blob:",
    "frame-src 'self' https://www.googletagmanager.com https://td.doubleclick.net",
    "manifest-src 'self'",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self' https://checkout.stripe.com https://billing.stripe.com",
    'report-uri /api/csp-report',
  ].join('; ');
}

export function securityHeaders({ dev = false } = {}) {
  return [
    // HTTPS only, for two years, subdomains too (only after a visit over HTTPS; never sent over plain HTTP)
    { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' },
    { key: 'X-Content-Type-Options', value: 'nosniff' },
    // For browsers that don't know frame-ancestors
    { key: 'X-Frame-Options', value: 'DENY' },
    { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
    // The microphone only for the site itself (Live Racing's Hold to Talk); nothing else the site doesn't use
    { key: 'Permissions-Policy', value: 'camera=(), microphone=(self), geolocation=(), payment=(), usb=()' },
    { key: 'Content-Security-Policy', value: ENFORCED_CSP },
    { key: 'Content-Security-Policy-Report-Only', value: reportOnlyCsp({ dev }) },
  ];
}
