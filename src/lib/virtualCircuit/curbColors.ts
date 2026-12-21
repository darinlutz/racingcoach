// The painted curbs' two colors on a 3D Virtual Circuit (docs/virtual-circuit.md's Curb colors): red and white unless
// the layout says otherwise (VirtualCircuitConfig.curbColors, set in Track Studio by hand or from Qwen3-VL's reading of
// the satellite imagery), or the track is one known to paint them differently. Pure, no imports.

export type CurbColors = [string, string];

export const DEFAULT_CURB_COLORS: CurbColors = ['#d4202a', '#f4f4f0'];

// The colors curbs are painted in, as Qwen3-VL is asked to name them
export const CURB_PAINT: Record<string, string> = {
  red: '#d4202a',
  white: '#f4f4f0',
  blue: '#1f4fb4',
  yellow: '#f2c81a',
  green: '#2e8b3a',
  black: '#1c1c1c',
  orange: '#ee7a1a',
};

// Tracks whose curbs aren't red and white, by iRacing track key (the layout's first key)
const KNOWN_CURB_COLORS: [RegExp, CurbColors][] = [
  [/^roadatlanta\b/i, [CURB_PAINT.blue, CURB_PAINT.yellow]],
  [/^indianapolis\b/i, [CURB_PAINT.blue, CURB_PAINT.white]],
];

const HEX = /^#[0-9a-f]{6}$/i;
export const isCurbColor = (value: unknown): value is string => typeof value === 'string' && HEX.test(value);
export const validCurbColors = (value: unknown): value is CurbColors =>
  Array.isArray(value) && value.length === 2 && value.every(isCurbColor);

// The layout's own colors, else the track's known ones, else red and white
export function curbColorsFor(config: { curbColors?: CurbColors; trackKeys?: string[] }): CurbColors {
  if (validCurbColors(config.curbColors)) return [config.curbColors[0].toLowerCase(), config.curbColors[1].toLowerCase()];
  const key = config.trackKeys?.[0] ?? '';
  return KNOWN_CURB_COLORS.find(([pattern]) => pattern.test(key))?.[1] ?? DEFAULT_CURB_COLORS;
}

// Qwen3-VL's answer, {"colors":["blue","yellow"],"confidence":"high"|"medium"|"low","notes":"..."}, read leniently:
// the first JSON object in the text, two named paints from CURB_PAINT (or hex colors), never the same one twice
export function parseCurbColorAnswer(text: string): { colors: CurbColors; confidence: 'high' | 'medium' | 'low'; notes: string } | null {
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return null;
  let data: unknown;
  try {
    data = JSON.parse(match[0]);
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object') return null;
  const answer = data as { colors?: unknown; confidence?: unknown; notes?: unknown };
  if (!Array.isArray(answer.colors) || answer.colors.length < 2) return null;
  const colors = answer.colors.slice(0, 2).map((color) => {
    if (typeof color !== 'string') return null;
    const name = color.trim().toLowerCase();
    return CURB_PAINT[name] ?? (HEX.test(name) ? name : null);
  });
  if (!colors[0] || !colors[1] || colors[0] === colors[1]) return null;
  const confidence = answer.confidence === 'high' || answer.confidence === 'medium' ? answer.confidence : 'low';
  const notes = typeof answer.notes === 'string' ? answer.notes.slice(0, 300) : '';
  return { colors: [colors[0], colors[1]], confidence, notes };
}

export const CURB_VISION_MODEL = 'qwen3-vl:8b-instruct-q8_0';

export const CURB_VISION_SYSTEM =
  'You inspect satellite photos of motorsport circuits. Each photo is centred on a corner. Find the painted curbs (kerbs): the striped blocks along the edge of the track at corners. ' +
  'Name their two alternating paint colors from this list only: red, white, blue, yellow, green, black, orange. ' +
  'Return only JSON: {"colors":["<first>","<second>"],"confidence":"high"|"medium"|"low","notes":"<one short sentence>"}. ' +
  'If no curbs are visible say red and white with confidence low.';
