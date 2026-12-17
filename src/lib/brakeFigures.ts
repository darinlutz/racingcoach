// How the coaches give brake figures (the Debrief Coach, the In-Car AI Coach's callouts and the Race Engineer): never
// hedged ("about", "around", "etwa", "environ", ...), brake pressure in steps of 5% ("brake at 60% pressure"),
// brakepoint changes in steps of 5 ft ("brake 10 ft later") or whole meters ("brake 3 m later"). The prompts say so
// (brakeChangeRule in debriefCoach.ts), and roundedBrakeFigures puts right what an answer still gets wrong, in every
// sentence about braking, in the site's six languages. Pure, no imports, so Node's test runner uses it directly.

// A word about braking in any of the site's languages: brake, braking, Bremse, bremsen, freine, frenata, freio, ...
const BRAKE_WORD = /\b(?:brak\w*|brems\w*|frein\w*|fren\w*|frei(?:o|os|e|a|ar|ando|ada|agem)\b|fre(?:ou|amos|ie|iem)\b|bremse)/iu;

// Brake bias and balance are set in tenths of a percent and never rounded
const BIAS_WORD = /\b(?:bias|balance|balanço|biais|r[ée]partition|ripartizione|reparto|distribui[çc][ãa]o|reparti[çc][ãa]o|bremsbalance|bremskraftverteilung|verteilung)\b/iu;

// A number as the coaches write it: 12, 12.5, 12,5 (a separator followed by exactly three digits is a thousands
// separator, 1,200)
const NUMBER = String.raw`\d{1,3}(?:[.,]\d{3})+(?![.,]?\d)|\d+(?:[.,]\d+)?`;

// Each unit ends where its word does (not \b, which doesn't know ß or é)
const END = String.raw`(?![\p{L}\p{N}])`;
const PERCENT_UNIT = String.raw`%|(?:percent|per cent|por cento|por ciento|prozent|pour ?cent|per ?cento)${END}`;
const FEET_UNIT = String.raw`(?:ft|feet|foot|pés|pé|pies|pie|fuß|fuss|pieds|pied|piedi|piede)${END}`;
const METER_UNIT = String.raw`m(?![\/\p{L}\p{N}])|(?:meters?|metres?|metros?|metern?|mètres?|metri|metro)${END}`;

// Hedges before a figure, each with what's left in its place (Italian "intorno al 60%" is "al 60%")
const HEDGES: [RegExp, string][] = [
  [/\b(?:about|around|roughly|approximately|approx\.?|circa|ca\.|some|nearly|almost|close to)\s+/giu, ''],
  [/\b(?:cerca de|aproximadamente|aprox\.?|por volta de|uns|umas|unos|unas|alrededor de)\s+/giu, ''],
  [/\balrededor del\s+/giu, 'al '],
  [/\b(?:etwa|ungefähr|ungefaehr|rund|zirka)\s+/giu, ''],
  [/(?:\benviron|\bà peu près|\bpresque|\bprès de|\bautour de)\s+/giu, ''],
  [/\b(?:all'incirca|più o meno|quasi)\s+/giu, ''],
  [/\b(?:intorno|attorno) a(?=\s)/giu, ''],
  [/\b(?:intorno|attorno) (al|ai|allo|agli)\s+/giu, '$1 '],
  [/~\s*/gu, ''],
];
// and after one, anywhere in the sentence ("8 m earlier or so")
const AFTER_HEDGES = /\s+(?:or so|o così|o así|oder so)(?![\p{L}\p{N}])/giu;

const parse = (value: string): number => {
  if (/^\d{1,3}(?:[.,]\d{3})+$/.test(value)) return Number(value.replace(/[.,]/g, ''));
  return Number(value.replace(',', '.'));
};

// Rounded to steps of `step`, never to 0 when it wasn't 0 (a 2 ft change is "5 ft", not "0 ft")
const roundTo = (value: number, step: number) => {
  const rounded = Math.round(value / step) * step;
  return rounded === 0 && value > 0 ? step : rounded;
};

const figure = (unit: string) => new RegExp(String.raw`(${NUMBER})(\s?)(${unit})`, 'giu');

function roundSentence(sentence: string): string {
  if (!BRAKE_WORD.test(sentence)) return sentence;
  const units = new RegExp(String.raw`^(?:${NUMBER})\s?(?:${PERCENT_UNIT}|${FEET_UNIT}|${METER_UNIT})`, 'iu');
  let out = sentence;
  // Hedges only where a figure follows
  for (const [hedge, replacement] of HEDGES) {
    const once = new RegExp(hedge.source, 'iu');
    const whole = out;
    out = out.replace(hedge, (match, ...args) => {
      const offset = args.find((a) => typeof a === 'number') as number;
      return units.test(whole.slice(offset + match.length)) ? match.replace(once, replacement) : match;
    });
  }
  if (new RegExp(String.raw`(?:${NUMBER})\s?(?:${PERCENT_UNIT}|${FEET_UNIT}|${METER_UNIT})`, 'iu').test(out)) out = out.replace(AFTER_HEDGES, '');
  if (!BIAS_WORD.test(out)) {
    out = out.replace(figure(PERCENT_UNIT), (_, n: string, space: string, unit: string) => `${roundTo(parse(n), 5)}${space}${unit}`);
  }
  out = out.replace(figure(FEET_UNIT), (_, n: string, space: string, unit: string) => `${roundTo(parse(n), 5)}${space}${unit}`);
  out = out.replace(figure(METER_UNIT), (_, n: string, space: string, unit: string) => `${roundTo(parse(n), 1)}${space}${unit}`);
  return out.replace(/ {2,}/g, ' ');
}

// The text with every sentence about braking given its figures as the coaches must: unhedged, pressure in steps of
// 5%, feet in steps of 5, meters in whole numbers. Other sentences are left alone.
export function roundedBrakeFigures(text: string): string {
  return text
    // not after an abbreviation ("approx. 20 ft")
    .split(/(?<=[.!?])(?<!\b(?:[Aa]pprox|[Aa]prox|ca|vs|e\.g|i\.e)\.)(\s+)/)
    .map((part) => (/^\s+$/.test(part) ? part : roundSentence(part)))
    .join('');
}

// Every string in a value (an answer's fields), with its brake figures put right
export function withRoundedBrakeFigures<T>(value: T): T {
  if (typeof value === 'string') return roundedBrakeFigures(value) as T;
  if (Array.isArray(value)) return value.map((item) => withRoundedBrakeFigures(item)) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, withRoundedBrakeFigures(item)])) as T;
  }
  return value;
}
