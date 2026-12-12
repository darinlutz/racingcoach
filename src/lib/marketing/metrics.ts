export const divide = (numerator: number, denominator: number) => denominator > 0 ? numerator / denominator : null;

export function economics(input: {
  spend: number | null; acquired: number; net: number; payers: number; lifetimeNet: number; lifetimeCustomers: number;
  mrr: number; active: number; starting: number; lost: number; days: number; variableCosts: number | null;
}) {
  const cac = input.spend === null ? null : divide(input.spend, input.acquired);
  const churn = divide(input.lost, input.starting);
  const monthlyChurn = churn === null ? null : 1 - Math.pow(1 - churn, 30.4375 / input.days);
  const monthly = divide(input.mrr, input.active);
  const projected = monthly && monthlyChurn ? monthly / monthlyChurn : null;
  const margin = input.variableCosts === null || input.lifetimeNet <= 0 ? null : 1 - input.variableCosts / input.lifetimeNet;
  return {
    cac, churn, projected, margin,
    arpc: divide(input.net, input.payers), observed: divide(input.lifetimeNet, input.lifetimeCustomers),
    ratio: projected && margin !== null && cac ? projected * margin / cac : null,
    payback: monthly && margin !== null && margin > 0 && cac !== null ? cac / (monthly * margin) : null,
  };
}

export function monthlyAmount(amount: number, interval: string, count: number) {
  const months = ({ month: 1, year: 12, week: 7 / 30.4375, day: 1 / 30.4375 } as Record<string, number>)[interval];
  return months && count > 0 ? amount / (months * count) : 0;
}

export function parseRange(params: URLSearchParams) {
  const dates = ['from','to'].map(key => params.get(key) ?? '');
  if (dates.some(value => !/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0,10) !== value)) return null;
  const [from,to] = dates;
  const currency = params.get('currency') || 'USD';
  if (from > to || from < '2000-01-01' || to > new Date().toISOString().slice(0,10) || !/^[A-Z]{3}$/.test(currency)) return null;
  return { from, to, currency, start: new Date(from), end: new Date(Date.parse(to) + 86_400_000), days: 1 + (Date.parse(to)-Date.parse(from))/86_400_000 };
}
