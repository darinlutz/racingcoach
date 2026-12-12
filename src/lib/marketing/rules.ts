export const clickKeys = ['gclid', 'wbraid', 'gbraid'] as const;
const campaignKeys = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'] as const;
export type Touch = Partial<Record<typeof clickKeys[number] | typeof campaignKeys[number], string>> & {
  landing: string; referrer: string; timestamp: string;
};

export function cleanTouch(input: Record<string, unknown>, marketing: boolean, host: string, now = new Date()): Touch {
  const path = String(input.path ?? '').split(/[?#]/)[0];
  const landing = /^\/(?:[a-z][a-z-]{0,45}\/?){0,3}$/.test(path) ? path : '/other';
  let referrer = '';
  try {
    const url = new URL(String(input.referrer));
    if (['http:', 'https:'].includes(url.protocol) && url.hostname !== host && !/(^|\.)(accounts\.google\.com|stripe\.com|racingcoach\.app)$/.test(url.hostname)) {
      referrer = url.hostname.slice(0, 253);
    }
  } catch { referrer = ''; }
  const touch: Touch = { landing, referrer, timestamp: now.toISOString() };
  for (const key of campaignKeys) {
    const value = input[key];
    if (typeof value === 'string' && /^[\p{L}\p{N}_.+ -]{1,120}$/u.test(value)) touch[key] = value.trim();
  }
  if (marketing) for (const key of clickKeys) {
    const value = input[key];
    if (typeof value === 'string' && /^[\w.-]{1,300}$/.test(value)) touch[key] = value;
  }
  if (clickKeys.some(key => touch[key])) {
    touch.utm_source ||= 'google';
    touch.utm_medium ||= 'cpc';
  }
  return touch;
}

export function isAcquisition(touch: Touch): boolean {
  return !!(touch.referrer || [...campaignKeys, ...clickKeys].some((key) => touch[key]));
}

export function sourceOf(touch: Touch | null) {
  if (!touch) return 'Unattributed';
  return touch.utm_source || (clickKeys.some((key) => touch[key]) ? 'google' : touch.referrer || 'Direct');
}

export function majorUnits(amount: number, currency: string) {
  return amount / (['BIF','CLP','DJF','GNF','JPY','KMF','KRW','MGA','PYG','RWF','UGX','VND','VUV','XAF','XOF','XPF'].includes(currency.toUpperCase()) ? 1 : 100);
}
