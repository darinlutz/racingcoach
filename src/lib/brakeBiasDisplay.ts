// How Lap Compare shows a recorded brake-bias sample. iRacing's dcBrakeBias is a front % on most cars and a small
// offset from the garage value on others; ACC and AC store front %. Brake bias is never rounded by roundedBrakeFigures.

export const FRONT_BIAS_MIN = 30;
export const FRONT_BIAS_MAX = 80;

export type BrakeBiasKind = 'percent' | 'offset' | 'unknown';

export function brakeBiasKind(value: number): BrakeBiasKind {
  if (!Number.isFinite(value)) return 'unknown';
  if (value > FRONT_BIAS_MIN && value < FRONT_BIAS_MAX) return 'percent';
  if (Math.abs(value) <= 10) return 'offset';
  return 'unknown';
}

const oneDecimal = (value: number, locale: string) =>
  value.toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export function formatBrakeBias(value: number, locale: string): string {
  const kind = brakeBiasKind(value);
  if (kind === 'percent') return `${oneDecimal(value, locale)}%`;
  if (kind === 'offset') {
    const shown = oneDecimal(Math.abs(value), locale);
    return value > 0 ? `+${shown}` : value < 0 ? `−${shown}` : shown;
  }
  return oneDecimal(value, locale);
}

export function brakeBiasDiffers(target: number | null, compare: number | null, digits = 1): boolean {
  if (target == null || compare == null || !Number.isFinite(target) || !Number.isFinite(compare)) return false;
  return Number(target.toFixed(digits)) !== Number(compare.toFixed(digits));
}
