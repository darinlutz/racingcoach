'use client';

import { useEffect, useRef } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { useCookieConsent } from '@/components/CookieConsentProvider';
import { googleConsent, visitFields } from '@/lib/visitFields';

const measurement = process.env.NEXT_PUBLIC_GA4_MEASUREMENT_ID ?? '';
const analyticsId = /^G-[A-Z0-9]+$/.test(measurement) ? measurement : '';
const ads = process.env.NEXT_PUBLIC_GOOGLE_ADS_ID ?? '';
const labels = {
  purchase: process.env.NEXT_PUBLIC_GOOGLE_ADS_PURCHASE_LABEL,
  sign_up: process.env.NEXT_PUBLIC_GOOGLE_ADS_SIGNUP_LABEL,
};
type Conversion = { name: keyof typeof labels; transactionId: string; value?: number; currency?: string };
type Tag = (...args: unknown[]) => void;

function startTag(frame: HTMLIFrameElement, adsId: string) {
  const target = frame.contentWindow as (Window & { dataLayer: unknown[]; gtag: Tag }) | null;
  if (!target || !(analyticsId || adsId)) return;
  const policy = target.document.createElement('meta');
  policy.name = 'referrer';
  policy.content = 'no-referrer';
  const bootstrap = target.document.createElement('script');
  bootstrap.textContent = 'window.dataLayer = []; function gtag(){window.dataLayer.push(arguments)}';
  target.document.head.append(policy, bootstrap);
  const tag = target.gtag;
  if (!tag) return;
  tag('consent', 'default', googleConsent(false, false));
  tag('set', { allow_google_signals: false, allow_ad_personalization_signals: false,
    ads_data_redaction: !adsId, url_passthrough: false, page_referrer: '', page_title: 'RacingCoach',
    page_location: 'https://racingcoach.app/' });
  tag('consent', 'update', googleConsent(true, !!adsId));
  tag('js', new Date());
  const options = { send_page_view: false, cookie_domain: 'none', cookie_update: false };
  if (analyticsId) tag('config', analyticsId, { ...options, cookie_expires: 180 * 86400 });
  if (adsId) {
    const { clicks } = visitFields('/', window.location.search, '', true);
    const page = new URL('https://racingcoach.app/');
    page.search = new URLSearchParams(clicks).toString();
    tag('config', adsId, { ...options, page_location: page.href, cookie_expires: 90 * 86400 });
  }
  const script = target.document.createElement('script');
  script.referrerPolicy = 'no-referrer';
  script.src = `https://www.googletagmanager.com/gtag/js?id=${analyticsId || adsId}`;
  queueMicrotask(() => {
    if (target.gtag === tag && frame.isConnected) target.document.head.appendChild(script);
  });
  return tag;
}

async function postVisit(body: object): Promise<Conversion[]> {
  const response = await fetch('/api/marketing/visit', { method: 'POST', keepalive: true,
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return response.ok ? (await response.json()).conversions ?? [] : [];
}

export default function MarketingVisits() {
  const pathname = usePathname();
  const query = useSearchParams().toString();
  const { granted } = useCookieConsent();
  const marketing = granted.marketing === true;
  const adsId = marketing && /^AW-\d+$/.test(ads) ? ads : '';
  const frame = useRef<HTMLIFrameElement>(null);
  const active = useRef<Tag | undefined>(undefined);
  const last = useRef<{ key: string; id: string; marketing: boolean } | null>(null);

  useEffect(() => {
    if (!frame.current) return;
    const tag = startTag(frame.current, adsId);
    active.current = tag;
    return () => {
      active.current = undefined;
      tag?.('consent', 'update', googleConsent(false, false));
    };
  }, [adsId]);

  useEffect(() => {
    let cancelled = false;
    const retries: number[] = [];
    queueMicrotask(() => {
      if (cancelled) return;
      const key = `${pathname}?${query}`;
      const previous = last.current;
      const samePage = previous?.key === key;
      if (samePage && previous.marketing === marketing) return;
      const visitId = samePage ? previous.id : crypto.randomUUID();
      last.current = { key, id: visitId, marketing };
      if (samePage && !marketing) return;
      const { path, referrer, campaign, clicks } = visitFields(pathname, query, previous ? '' : document.referrer, marketing);
      const body = { path, referrer, ...campaign, ...clicks, visitId };
      const tag = active.current;
      const page = { page_location: `https://racingcoach.app${path}`, page_title: 'RacingCoach', page_referrer: '' };
      function dispatch(conversions: Conversion[]) {
        if (!adsId || !tag || active.current !== tag) return;
        for (const conversion of conversions) {
          const label = labels[conversion.name];
          if (!label || !/^[\w-]+$/.test(label)) continue;
          tag('event', 'conversion', { ...page, ...clicks, send_to: `${adsId}/${label}`,
            transaction_id: conversion.transactionId, value: conversion.value, currency: conversion.currency });
        }
      }
      void postVisit(body).then(dispatch).catch(() => {});
      if (pathname === '/success' && adsId && labels.purchase) {
        for (const delay of [2000, 6000, 15000]) {
          retries.push(window.setTimeout(() => {
            if (active.current === tag) void postVisit(body).then(dispatch).catch(() => {});
          }, delay));
        }
      }
      if (!tag || !analyticsId) return;
      if (!samePage) tag('event', 'page_view', { ...page, send_to: analyticsId });
      tag('get', analyticsId, 'client_id', (clientId: string) => {
        if (!clientId || active.current !== tag) return;
        tag('get', analyticsId, 'session_id', (sessionId: string | number) => {
          if (active.current !== tag) return;
          void postVisit({ ...body, clientId, sessionId: sessionId ? String(sessionId) : undefined })
            .then(dispatch).catch(() => {});
        });
      });
    });
    return () => { cancelled = true; retries.forEach(timer => window.clearTimeout(timer)); };
  }, [pathname, query, marketing, adsId]);

  return analyticsId || adsId ? <iframe key={adsId} ref={frame} hidden title="Measurement" referrerPolicy="no-referrer" /> : null;
}
