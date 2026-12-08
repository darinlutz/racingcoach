// Anti-repetition (docs/broadcast-intelligence.md): exact and normalized sentence matching, a semantic similarity that
// needs no model call, sentence shapes, filler transitions and distinctive phrases. Driver names, numbers and
// necessary technical words are left out of the comparison, so naming the same driver or giving a new gap is never a
// repeat. Pure, no imports.

const STOPWORDS = new Set(
  (
    // English
    'the a an and or but of to in on at for with by from as is are was were be been it its this that these those he she they them their his her ' +
    'has have had will would can could should into onto than then there here just now so very still again also out up down off over ' +
    // Portuguese, Spanish
    'o os as um uma uns umas e ou mas de do da dos das no na nos nas em por para com que se ele ela eles elas seu sua é está ' +
    'el la los las un una y o pero del al en por para con que se lo le su sus es está muy ya ' +
    // German
    'der die das den dem des ein eine einen einem und oder aber von zu im am an auf für mit aus als ist sind war er sie es sein ihr noch schon ' +
    // French
    'le la les un une des et ou mais de du au aux en dans par pour avec que qui se il elle ils elles son sa ses est sont très ' +
    // Italian
    'il lo la i gli le un uno una e o ma di del della dei degli delle in nel nella per con che si lui lei loro suo sua è sono molto già'
  ).split(/\s+/)
);

// Motorsport verbs and nouns of the same meaning fold to one token, so "gets by" and "passes" read as the same idea
const SYNONYMS: [RegExp, string][] = [
  [/\b(overtak\w*|pass(es|ed|ing)?|gets? by|got by|makes? the move|dispatch\w*|ultrapass\w*|adelant\w*|sobrepas\w*|überhol\w*|vorbei\w*|dépass\w*|sorpass\w*)\b/g, ' PASS '],
  [/\b(gap|interval|deficit|distance|diferen\w*|distanc\w*|abstand|rückstand|écart|distacco|gap)\b/g, ' GAP '],
  [/\b(clos(es|ing|ed)?|reel\w*|catch\w*|encost\w*|recort\w*|heran\w*|grignot\w*|rosicch\w*|avvicin\w*)\b/g, ' CLOSE '],
  [/\b(lead(s|er|ing)?|front|ponta|liderança|cabeza|punta|führung|spitze|tête|comando|testa)\b/g, ' LEAD '],
  [/\b(pit(s|ted|ting)?|box(es)?|boxen|stands)\b/g, ' PIT '],
];

export function normalize(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[0-9]+([.,:][0-9]+)*/g, ' # ')
    .replace(/[^a-z#ß ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const stem = (w: string) => (w.length > 6 ? w.slice(0, 6) : w);

// The words that carry the meaning: no stopwords, names or numbers, folded and stemmed
export function contentTokens(text: string, names: string[] = []): string[] {
  let t = ` ${text.toLowerCase()} `;
  for (const n of names)
    for (const part of n.toLowerCase().split(/\s+/).filter((p) => p.length > 2)) t = t.replace(new RegExp(`(^|[^\\p{L}])${part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=[^\\p{L}]|$)`, 'gu'), '$1 ');
  for (const [re, token] of SYNONYMS) t = t.replace(re, token);
  return normalize(t)
    .split(' ')
    .filter((w) => w && w !== '#' && !STOPWORDS.has(w))
    .map(stem);
}

function trigrams(text: string): Set<string> {
  const s = ` ${text} `;
  const out = new Set<string>();
  for (let i = 0; i + 3 <= s.length; i++) out.add(s.slice(i, i + 3));
  return out;
}

function cosine(a: string[], b: string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const ca = new Map<string, number>();
  const cb = new Map<string, number>();
  for (const w of a) ca.set(w, (ca.get(w) ?? 0) + 1);
  for (const w of b) cb.set(w, (cb.get(w) ?? 0) + 1);
  let dot = 0;
  for (const [w, n] of ca) dot += n * (cb.get(w) ?? 0);
  const norm = (m: Map<string, number>) => Math.sqrt([...m.values()].reduce((s, n) => s + n * n, 0));
  return dot / (norm(ca) * norm(cb));
}

// How alike two lines mean, 0-1: the content words' cosine blended with character trigrams of those words (catching
// inflections and word order). No embeddings: a model call per line would cost more latency than the line is worth.
export function similarity(a: string, b: string, names: string[] = []): number {
  const ta = contentTokens(a, names);
  const tb = contentTokens(b, names);
  if (ta.length === 0 || tb.length === 0) return 0;
  const ga = trigrams(ta.join(' '));
  const gb = trigrams(tb.join(' '));
  let inter = 0;
  for (const g of ga) if (gb.has(g)) inter++;
  const jaccard = inter / (ga.size + gb.size - inter);
  return 0.6 * cosine(ta, tb) + 0.4 * jaccard;
}

// A line's shape: how it opens, how long it is and how it's built, for catching the same sentence pattern
export function sentenceShape(text: string): string {
  const words = normalize(text).split(' ').filter(Boolean);
  const opening = words.slice(0, 2).map((w) => (w === '#' ? '#' : stem(w))).join(' ');
  const length = words.length <= 8 ? 's' : words.length <= 18 ? 'm' : 'l';
  const clauses = (text.match(/[,;:—–-]/g) ?? []).length;
  const ends = text.trim().slice(-1);
  return `${opening}|${length}|${Math.min(clauses, 3)}|${ends}`;
}

// Transitions the brief forbids as filler, in every language, when a line opens with them
export const FILLER_OPENINGS: Record<string, string[]> = {
  en: ['absolutely', 'you\'re exactly right', 'you are exactly right', 'exactly', 'that\'s a great point', 'that is a great point', 'great point', 'as you mentioned', 'indeed', 'let\'s see what happens', 'this is getting interesting', 'you\'re right', 'great call', 'no doubt about it'],
  pt: ['com certeza', 'exatamente', 'você tem toda razão', 'ótimo ponto', 'como você disse', 'de fato', 'vamos ver o que acontece', 'isso está ficando interessante'],
  es: ['absolutamente', 'exactamente', 'tienes toda la razón', 'buen punto', 'como mencionaste', 'como dijiste', 'efectivamente', 'veamos qué pasa', 'esto se pone interesante'],
  de: ['absolut', 'genau', 'du hast völlig recht', 'guter punkt', 'wie du schon sagtest', 'in der tat', 'mal sehen, was passiert', 'das wird interessant'],
  fr: ['absolument', 'exactement', 'tu as tout à fait raison', 'bonne remarque', 'comme tu le disais', 'en effet', 'on va voir ce qui se passe', 'ça devient intéressant'],
  it: ['assolutamente', 'esattamente', 'hai perfettamente ragione', 'ottima osservazione', 'come dicevi', 'infatti', 'vediamo cosa succede', 'si fa interessante'],
};

export function opensWithFiller(text: string, language: string): string | null {
  const t = normalize(text);
  for (const f of [...(FILLER_OPENINGS[language] ?? []), ...(language === 'en' ? [] : FILLER_OPENINGS.en)]) {
    const n = normalize(f);
    if (t === n || t.startsWith(`${n} `)) return f;
  }
  return null;
}

// The drivers a line names (by any part of their name of three letters or more)
export function mentioned(text: string, names: string[]): Set<string> {
  const t = ` ${normalize(text)} `;
  const out = new Set<string>();
  for (const n of names) if (normalize(n).split(' ').some((part) => part.length > 2 && t.includes(` ${part} `))) out.add(n);
  return out;
}

const sameSet = (a: Set<string>, b: Set<string>) => a.size === b.size && [...a].every((x) => b.has(x));

// A distinctive phrase is in a line when its words appear in order (accents, case and punctuation ignored)
export function containsPhrase(text: string, phrase: string): boolean {
  const p = normalize(phrase);
  if (p.length < 4) return false;
  return ` ${normalize(text)} `.includes(` ${p} `);
}

export type RepetitionSettings = {
  phraseCooldownS: number;
  factCooldownS: number;
  transitionCooldownS: number;
  similarityThreshold: number;
};

export type RepetitionMemory = {
  // Normalized sentences said this race (the identical-sentence check covers the whole race)
  sentencesEver: Set<string>;
  // The latest statements, newest last
  statements: { text: string; at: number; shape: string }[];
  // Distinctive phrases by when they were last said
  phrases: Map<string, number>;
  // Facts by key: the value said and when
  facts: Map<string, { value: string; at: number }>;
};

export type RepetitionVerdict = { ok: boolean; reasons: string[]; maxSimilarity: number; similarTo: string | null };

export const sentenceKey = (s: string) => normalize(s);

export const splitSentences = (text: string) =>
  text
    .split(/(?<=[.!?…])\s+/)
    .map((s) => s.trim())
    .filter((s) => normalize(s).split(' ').length >= 3);

// Whether a line can be said: no sentence said before this race, nothing too like the recent lines, no filler
// opening, no distinctive phrase inside its cooldown, the same pattern not three times running, and some fact it
// gives that wasn't just said (facts: this line's fact keys and values; none known is fine)
export function checkRepetition(input: {
  text: string;
  language: string;
  names: string[];
  memory: RepetitionMemory;
  settings: RepetitionSettings;
  now: number;
  // The distinctive phrases (vocabulary and transitions) it would use, found in its text
  phrasesUsed: string[];
  facts: { key: string; value: string }[];
  // Lines of this same commentary already accepted, compared like recent ones
  sameTurn?: string[];
}): RepetitionVerdict {
  const { text, memory, settings, now } = input;
  const reasons: string[] = [];
  for (const s of splitSentences(text)) if (memory.sentencesEver.has(sentenceKey(s))) reasons.push(`identicalSentence:${s.slice(0, 60)}`);
  let maxSimilarity = 0;
  let similarTo: string | null = null;
  const who = mentioned(text, input.names);
  for (const prior of [...memory.statements.map((s) => s.text), ...(input.sameTurn ?? [])]) {
    // the same words about different drivers is a new story, not a repeat: only lines about the same drivers (or
    // none) are compared at full weight
    const sameSubject = sameSet(who, mentioned(prior, input.names));
    const sim = similarity(text, prior, input.names) * (sameSubject ? 1 : 0.6);
    if (sim > maxSimilarity) {
      maxSimilarity = sim;
      similarTo = prior;
    }
  }
  if (maxSimilarity >= settings.similarityThreshold) reasons.push(`semantic:${maxSimilarity.toFixed(2)}`);
  const filler = opensWithFiller(text, input.language);
  if (filler) reasons.push(`filler:${filler}`);
  for (const p of input.phrasesUsed) {
    const at = memory.phrases.get(normalize(p));
    if (at !== undefined && now - at < settings.phraseCooldownS * 1000) reasons.push(`phraseCooldown:${p}`);
  }
  const shape = sentenceShape(text);
  const lastTwo = memory.statements.slice(-2);
  if (lastTwo.length === 2 && lastTwo.every((s) => s.shape === shape)) reasons.push('structure');
  if (input.facts.length > 0) {
    const fresh = input.facts.filter((f) => {
      const said = memory.facts.get(f.key);
      return !said || said.value !== f.value || now - said.at >= settings.factCooldownS * 1000;
    });
    if (fresh.length === 0) reasons.push('noNewFacts');
  }
  return { ok: reasons.length === 0, reasons, maxSimilarity, similarTo };
}

// Turns a verdict into the instruction the regeneration gets
export function regenerationFeedback(verdicts: { speaker: string; text: string; verdict: RepetitionVerdict }[]): string {
  const lines = verdicts
    .filter((v) => !v.verdict.ok)
    .map((v) => {
      const why = v.verdict.reasons.map((r) => r.split(':')[0]);
      const parts = [
        why.includes('identicalSentence') && 'it repeats a sentence already said in this race',
        why.includes('semantic') && `it says nearly the same as an earlier line ("${v.verdict.similarTo?.slice(0, 120)}")`,
        why.includes('filler') && 'it opens with a filler acknowledgement',
        why.includes('phraseCooldown') && 'it reuses an expression said a few minutes ago',
        why.includes('structure') && 'it has the same sentence pattern as the last lines',
        why.includes('noNewFacts') && 'it gives no fact that was not just said',
      ].filter(Boolean);
      return `- The ${v.speaker} line "${v.text.slice(0, 160)}" was rejected because ${parts.join('; ')}.`;
    });
  return (
    'Your previous lines were rejected as repetitive:\n' +
    lines.join('\n') +
    '\nWrite them again with new information or a different analytical angle (why it is happening, what it changes, ' +
    'a comparison, a consequence), different words and a different sentence shape. Keep every fact accurate.'
  );
}
