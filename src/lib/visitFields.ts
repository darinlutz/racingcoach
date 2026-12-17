const routes = new Set(['/', '/pricing', '/signup', '/login', '/success', '/installing', '/racing', '/my-dashboard',
  '/cars-tracks', '/ai-coach', '/expert-laps', '/live-racing', '/setups', '/support', '/learning', '/prodrivinglesson']);

export function visitFields(pathname: string, query: string, referral: string, marketing: boolean) {
  const path = routes.has(pathname) ? pathname : '/other';
  let referrer = '';
  try {
    const url = new URL(referral);
    if (['http:', 'https:'].includes(url.protocol)) referrer = url.origin;
  } catch {}
  const params = new URLSearchParams(query);
  const campaign: Record<string, string> = {};
  for (const key of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term']) {
    const value = params.get(key);
    if (value && /^[\p{L}\p{N}_.+ -]{1,120}$/u.test(value)) campaign[key] = value.trim();
  }
  const clicks: Record<string, string> = {};
  if (marketing) {
    for (const key of ['gclid', 'gbraid', 'wbraid']) {
      const value = params.get(key);
      if (value && /^[\w.-]{1,300}$/.test(value)) clicks[key] = value;
    }
  }
  return { path, referrer, campaign, clicks };
}

export function googleConsent(analytics: boolean, marketing: boolean) {
  const ads = analytics && marketing ? 'granted' : 'denied';
  return { analytics_storage: analytics ? 'granted' : 'denied', ad_storage: ads,
    ad_user_data: ads, ad_personalization: 'denied' };
}
