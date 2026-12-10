'use client';

import type { ExpertReferencesText } from '@/lib/i18n/dictionaries/expertReferencesText';
import { distanceFromMeters, DISTANCE_UNIT, speedFromMetersPerSecond, SPEED_UNIT, temperatureFromCelsius, TEMPERATURE_UNIT, type Units } from '@/lib/units';

// What the Expert Reference components share (docs/expert-references.md): requests to the Admin routes, their errors
// as the user's text, and the units and formats the pages show.

export type ApiResult<T> = { ok: true; data: T } | { ok: false; status: number; code: string; details: Record<string, unknown> };

export async function api<T>(url: string, init?: RequestInit & { json?: unknown }): Promise<ApiResult<T>> {
  try {
    const { json, ...rest } = init ?? {};
    const response = await fetch(url, {
      ...rest,
      ...(json !== undefined ? { body: JSON.stringify(json), headers: { 'Content-Type': 'application/json', ...(rest.headers ?? {}) } } : {}),
    });
    const data = await response.json().catch(() => ({}));
    if (response.ok) return { ok: true, data: data as T };
    return { ok: false, status: response.status, code: typeof data.code === 'string' ? data.code : 'failed', details: data.details ?? {} };
  } catch {
    return { ok: false, status: 0, code: 'failed', details: {} };
  }
}

export function errorText(t: ExpertReferencesText, fmt: (s: string, v: Record<string, string | number>) => string, result: { code: string; details: Record<string, unknown> }, maxBytes = 32 * 1024 * 1024) {
  const errors = t.errors as Record<string, string>;
  if (result.code === 'fileError') {
    const reason = (t.fileErrors as Record<string, string>)[String(result.details.fileError)] ?? String(result.details.fileError ?? '');
    return fmt(t.errors.fileError, { reason });
  }
  if (result.code === 'tooLarge') return fmt(t.errors.tooLarge, { size: formatBytes(maxBytes) });
  return errors[result.code] ?? t.errors.failed;
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes)) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function formatLapTime(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return '—';
  const total = Math.round(ms);
  const minutes = Math.floor(total / 60000);
  const seconds = (total % 60000) / 1000;
  return `${minutes}:${seconds.toFixed(3).padStart(6, '0')}`;
}

// "1:44.528" or "104.528" into milliseconds; null when it isn't a time
export function parseLapTime(text: string): number | null {
  const m = text.trim().match(/^(?:(\d{1,2}):)?(\d{1,4}(?:[.,]\d{1,3})?)$/);
  if (!m) return null;
  const ms = Math.round(((m[1] ? Number(m[1]) * 60 : 0) + Number(m[2].replace(',', '.'))) * 1000);
  return ms > 1000 && ms < 3_600_000 ? ms : null;
}

export const fmtNumber = (value: number | null | undefined, digits = 0, locale?: string) =>
  value == null || !Number.isFinite(value) ? '—' : value.toLocaleString(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits });

export const fmtDistance = (meters: number | null | undefined, units: Units, locale?: string, digits = 0) =>
  meters == null ? '—' : `${fmtNumber(distanceFromMeters(meters, units), digits, locale)} ${DISTANCE_UNIT[units]}`;
export const fmtSpeed = (ms: number | null | undefined, units: Units, locale?: string) =>
  ms == null ? '—' : `${fmtNumber(speedFromMetersPerSecond(ms, units), 1, locale)} ${SPEED_UNIT[units]}`;
export const fmtTemp = (celsius: number | null | undefined, units: Units, locale?: string) =>
  celsius == null ? '—' : `${fmtNumber(temperatureFromCelsius(celsius, units), 1, locale)} ${TEMPERATURE_UNIT[units]}`;
export const fmtDate = (iso: string | null | undefined, locale?: string) => (iso ? new Date(iso).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' }) : '—');

export const STATUS_CLASS: Record<string, string> = {
  valid: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/30',
  warnings: 'bg-amber-500/15 text-amber-700 dark:text-amber-400 border-amber-500/30',
  invalid: 'bg-red-500/15 text-red-600 dark:text-red-400 border-red-500/30',
  unvalidated: 'bg-secondary text-muted-foreground border-border',
  imported: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/30',
  previewed: 'bg-secondary text-muted-foreground border-border',
  duplicate: 'bg-amber-500/15 text-amber-700 dark:text-amber-400 border-amber-500/30',
  failed: 'bg-red-500/15 text-red-600 dark:text-red-400 border-red-500/30',
  cancelled: 'bg-secondary text-muted-foreground border-border',
  pass: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/30',
  info: 'bg-sky-500/15 text-sky-700 dark:text-sky-400 border-sky-500/30',
  warn: 'bg-amber-500/15 text-amber-700 dark:text-amber-400 border-amber-500/30',
  fail: 'bg-red-500/15 text-red-600 dark:text-red-400 border-red-500/30',
  validated: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/30',
  observed: 'bg-sky-500/15 text-sky-700 dark:text-sky-400 border-sky-500/30',
  unverified: 'bg-amber-500/15 text-amber-700 dark:text-amber-400 border-amber-500/30',
};

export function Badge({ kind, children, title }: { kind: string; children: React.ReactNode; title?: string }) {
  return (
    <span title={title} className={`inline-flex items-center whitespace-nowrap rounded-full border px-2 py-0.5 text-xs font-semibold ${STATUS_CLASS[kind] ?? STATUS_CLASS.unvalidated}`}>
      {children}
    </span>
  );
}

export function Panel({ title, children, actions, className = '' }: { title?: React.ReactNode; children: React.ReactNode; actions?: React.ReactNode; className?: string }) {
  return (
    <div className={`rounded-xl border border-border bg-card p-4 ${className}`}>
      {(title || actions) && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          {title && <h3 className="font-display text-sm font-bold uppercase tracking-wider text-foreground">{title}</h3>}
          {actions}
        </div>
      )}
      {children}
    </div>
  );
}

export function Stat({ label, value, hint }: { label: string; value: React.ReactNode; hint?: string }) {
  return (
    <div className="rounded-lg border border-border bg-secondary/60 px-3 py-2">
      <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{label}</div>
      <div className="mt-0.5 font-mono text-base font-semibold text-foreground tabular-nums">{value}</div>
      {hint && <div className="text-[11px] text-muted-foreground">{hint}</div>}
    </div>
  );
}

export const inputClass = 'w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/50';
export const buttonClass = 'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-semibold transition-colors disabled:opacity-50 disabled:cursor-not-allowed';
export const primaryButton = `${buttonClass} bg-primary text-white hover:bg-primary-strong`;
export const secondaryButton = `${buttonClass} border border-border bg-secondary text-foreground hover:bg-secondary/70`;
export const dangerButton = `${buttonClass} border border-red-500/40 text-red-600 dark:text-red-400 hover:bg-red-500/10`;
