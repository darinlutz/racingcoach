import type { DriverRatingText } from '../i18n/dictionaries/driverRatingText.ts';
import { fmt } from '../i18n/languages.ts';
import { distanceFromFeet, distanceFromMeters, DISTANCE_UNIT, TEMPERATURE_UNIT, type Units } from '../units.ts';
import type { Limit } from './aggregate.ts';
import type { AssessmentFacts, Recommendation } from './recommendations.ts';
import type { Reason } from './session.ts';

// Driver Rating's words for its codes (docs/driver-rating.md), in the driver's language and units: reasons, band
// requirements, recommendations and the Coach's Assessment's fallback wording. Pure (no I/O, no React), so the card
// (a server component) and the Admin page (a client component) share it.

export type FormatContext = { t: DriverRatingText; units: Units; locale: string };

const number = (value: number, locale: string, digits = 1) => value.toLocaleString(locale, { maximumFractionDigits: digits });

// The params as the text shows them: distances in the driver's units, temperatures too, categories, bands and
// confidence levels by name, numbers in the locale
export function displayParams(params: Record<string, string | number> | undefined, { t, units, locale }: FormatContext): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(params ?? {})) {
    if (key === 'distanceFt' && typeof value === 'number') out.distance = `${number(distanceFromFeet(value, units), locale, 0)} ${DISTANCE_UNIT[units]}`;
    else if (key === 'distanceM' && typeof value === 'number') out.distance = `${number(distanceFromMeters(value, units), locale, units === 'metric' ? 1 : 0)} ${DISTANCE_UNIT[units]}`;
    else if (key === 'tempC' && typeof value === 'number') out.temp = `${number(units === 'metric' ? value : value * 1.8, locale, 0)} ${TEMPERATURE_UNIT[units]}`;
    else if (key === 'category' && typeof value === 'string')
      out.category = value === 'technique' ? `${t.categories.braking} / ${t.categories.throttle} / ${t.categories.steering}` : (t.categories[value as keyof typeof t.categories] ?? value);
    else if (key === 'band' && typeof value === 'string') out.band = t.classifications[value as keyof typeof t.classifications] ?? value;
    else if (key === 'level' && typeof value === 'string') out.level = t.confidenceLevels[value as keyof typeof t.confidenceLevels] ?? value;
    else out[key] = typeof value === 'number' ? number(value, locale, 2) : value;
  }
  return out;
}

export function reasonText(reason: Reason, context: FormatContext): string | null {
  const template = context.t.reasons[reason.code as keyof DriverRatingText['reasons']];
  return template ? fmt(template, displayParams(reason.params, context)) : null;
}

export function limitText(limit: Limit, context: FormatContext): string | null {
  const template = context.t.limits[limit.code as keyof DriverRatingText['limits']];
  return template ? fmt(template, displayParams({ ...limit.params, band: limit.band }, context)) : null;
}

// A general recommendation's words (its "…Area" wording when it names a measured focus area)
export function recommendationText(rec: Extract<Recommendation, { kind: 'general' }>, context: FormatContext): string {
  const recs = context.t.recs as Record<string, string>;
  const template = (rec.params.area !== undefined && recs[`${rec.code}Area`]) || recs[rec.code] || recs.keepBuilding;
  return fmt(template, displayParams(rec.params, context));
}

// The Coach's Assessment from the facts alone, for when the AI's wording isn't there
export function fallbackAssessment(facts: AssessmentFacts, context: FormatContext): string {
  const { t, locale } = context;
  const f = t.fallback;
  const sentences = [fmt(f.rating, { rating: facts.rating.toFixed(1), band: t.classifications[facts.classification] })];
  if (facts.reason === 'methodology' || facts.reason === 'rebuild' || facts.reason === 'backfill') sentences.push(f.recalculated);
  else if (facts.reason === 'correction') sentences.push(f.corrected);
  else if (facts.previous !== null) {
    const mover = facts.movers.find((m) => (facts.change > 0 ? m.rating > 0 : m.rating < 0));
    const n = Math.abs(facts.change).toFixed(1);
    if (facts.change > 0) sentences.push(mover ? fmt(f.up, { n, category: t.categories[mover.category] }) : fmt(f.upPlain, { n }));
    else if (facts.change < 0) sentences.push(mover ? fmt(f.down, { n, category: t.categories[mover.category] }) : fmt(f.downPlain, { n }));
    else sentences.push(f.flat);
  }
  const strongest = facts.strengths[0];
  if (strongest) sentences.push(fmt(f.strongest, { category: t.categories[strongest.category], score: number(strongest.score, locale, 0) }));
  const weakest = facts.weaknesses[0];
  if (weakest && weakest.category !== strongest?.category) sentences.push(fmt(f.weakest, { category: t.categories[weakest.category], score: number(weakest.score, locale, 0) }));
  const limit = facts.limits[0] && limitText(facts.limits[0], context);
  if (limit) sentences.push(fmt(f.next, { limit }));
  return sentences.join(' ');
}
