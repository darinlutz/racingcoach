import type { Language } from './i18n/languages';

// "Brake 35 ft later than your fastest lap", when the 35 ft is how much later the fastest runs braked than the
// slowest: a model mixes the two up, and a driver who did it would brake 35 ft past the point their best lap used.
// The number and direction are right, so the reference is put right: "than your slowest laps". Only where the
// direction is the verdict's own ("your slowest lap braked 35 ft earlier than your fastest" is true, and is left
// alone). Pure; the Debrief Coach's fixes and practice items go through it.

type Direction = 'later' | 'earlier';
export type Verdicts = { brake: Direction | null; throttle: Direction | null };

const SLOWEST: Record<Language, string> = {
  en: 'than your slowest laps',
  pt: 'do que nas suas voltas mais lentas',
  es: 'que en tus vueltas más lentas',
  de: 'als in deinen langsamsten Runden',
  fr: 'que dans les tours les plus lents',
  it: 'rispetto ai tuoi giri più lenti',
};

const LATER = 'later|mais tarde|más tarde|später|plus tard|più tardi';
const EARLIER = 'earlier|sooner|mais cedo|más temprano|antes|früher|plus tôt|più presto|prima';
// The fastest lap, with its noun after it in English and German and before it in the others ("tu vuelta más rápida")
const FASTEST =
  '(?:fastest|quickest|best)(?:\\s+(?:laps?|runs?|ones?))?|schnellste[nrms]?(?:\\s+(?:runden?|läufen?|lauf|durchgang))?|' +
  'm[aá]i?s\\s+r[aá]pid[ao]s?|plus\\s+rapides?|più\\s+veloc[ei]';
const REFERENCE_RE = new RegExp(
  `(?<!\\p{L})(${LATER}|${EARLIER})\\s+((?:than|als|do que|que|di|del|dei|rispetto)(?:\\s+[\\p{L}']+){0,5}?\\s+(?:${FASTEST}))(?!\\p{L})`,
  'giu'
);
const LATER_RE = new RegExp(`^(?:${LATER})$`, 'iu');
const TOPIC_RE = /(?<!\p{L})(?:(brak|brems|fre(?!nt)[aein])|(throttle|gas|aceler|accél|accel))/giu;

export function withoutFastestLapMixup(text: string, verdicts: Verdicts, language: Language): string {
  return text.replace(REFERENCE_RE, (match, word: string, _reference: string, offset: number) => {
    // What the change is to: the last of brake and throttle named before it in the sentence
    const before = text.slice(0, offset).split(/[.!?]\s/).at(-1)!;
    const topic = [...before.matchAll(TOPIC_RE)].at(-1);
    if (!topic) return match;
    const verdict = topic[1] ? verdicts.brake : verdicts.throttle;
    const direction: Direction = LATER_RE.test(word) ? 'later' : 'earlier';
    return verdict === direction ? `${word} ${SLOWEST[language]}` : match;
  });
}
