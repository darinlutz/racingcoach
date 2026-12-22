// Conversational Visual Coaching (docs/visual-coaching.md, Phase 5): the closed set of things the Coach may do to the
// Visual Coaching page and its player when the driver asks ("slow it down", "show me only the expert", "show me the
// braking lesson in T3"). Pure, no I/O. The AI never writes code, markup or lesson actions: it picks commands from this
// list, each checked against the lesson and the lessons actually offered (validateCommands) before the page runs it,
// and the page runs each through fixed code. Short, plain requests ("pause", "slower", "replay that") are recognized here
// without any AI call (quickCommands).

import { CHART_CHANNELS, LESSON_TEMPLATES, type ChartChannel, type LessonTemplate } from './lessonSchema.ts';
import { PLAYBACK_RATES } from './timeline.ts';
import type { Language } from '../i18n/languages.ts';

// What the driver can turn on or off under Show (the player's Layers)
export const LAYER_KEYS = ['driver', 'reference', 'lines', 'cars', 'steering', 'speed', 'timeDelta', 'pedals', 'markers', 'annotations'] as const;
export type LayerKey = (typeof LAYER_KEYS)[number];

export type CoachCommand =
  // The player
  | { type: 'play' }
  | { type: 'pause' }
  | { type: 'restart' }
  // The chapter playing, from its start
  | { type: 'replayChapter' }
  // A chapter by its id, or the next or previous one; the lesson keeps playing or stays paused
  | { type: 'seekChapter'; chapter: string }
  | { type: 'setSpeed'; rate: number }
  | { type: 'loopChapter'; on: boolean }
  | { type: 'showOnly'; target: 'driver' | 'reference' | 'both' }
  | { type: 'setLayer'; layer: LayerKey; visible: boolean }
  | { type: 'zoomCorner'; on: boolean }
  // A chart brought forward (null: back to the lesson's own)
  | { type: 'emphasizeChannel'; channel: ChartChannel | null }
  | { type: 'captions'; on: boolean }
  | { type: 'narration'; on: boolean }
  | { type: 'closeLesson' }
  // The page: a lesson offered (lessonKey), the AI writing one for a corner, the Lesson Library filtered
  | { type: 'openLesson'; lesson: string }
  | { type: 'generateLesson'; areaIndex: number; template: LessonTemplate | null }
  | { type: 'showLibrary'; areaIndex: number | null; template: LessonTemplate | null };

export type CommandType = CoachCommand['type'];
export const COMMAND_TYPES: readonly CommandType[] = [
  'play', 'pause', 'restart', 'replayChapter', 'seekChapter', 'setSpeed', 'loopChapter', 'showOnly', 'setLayer', 'zoomCorner',
  'emphasizeChannel', 'captions', 'narration', 'closeLesson', 'openLesson', 'generateLesson', 'showLibrary',
];
// Commands about the lesson playing, which need one open
const PLAYER_COMMANDS: ReadonlySet<CommandType> = new Set([
  'play', 'pause', 'restart', 'replayChapter', 'seekChapter', 'setSpeed', 'loopChapter', 'showOnly', 'setLayer', 'zoomCorner',
  'emphasizeChannel', 'captions', 'narration', 'closeLesson',
]);
// Commands that put moving pictures in front of the driver: never while they're out on track (the lessons are for
// reviewing a session, and the spec says not to open distracting visual content while racing)
const MOVING_COMMANDS: ReadonlySet<CommandType> = new Set(['play', 'restart', 'replayChapter', 'openLesson', 'generateLesson']);

export const MAX_COMMANDS = 4;
export const MAX_MESSAGE_LENGTH = 300;
export const MAX_REPLY_LENGTH = 400;

// A lesson card's key: its corner and template ("3:brakeThrottle"); a lesson the Visual Lesson Generator wrote: g<id>
export const lessonKey = (areaIndex: number, template: LessonTemplate) => `${areaIndex}:${template}`;
export const generatedKey = (id: number) => `g${id}`;
export function parseLessonKey(key: string): { kind: 'template'; areaIndex: number; template: LessonTemplate } | { kind: 'generated'; id: number } | null {
  const g = /^g([1-9]\d{0,9})$/.exec(key);
  if (g) return { kind: 'generated', id: Number(g[1]) };
  const t = /^(\d{1,3}):([a-z-]{1,40})$/.exec(key);
  if (t && Object.hasOwn(LESSON_TEMPLATES, t[2])) return { kind: 'template', areaIndex: Number(t[1]), template: t[2] as LessonTemplate };
  return null;
}

// What the commands are checked against: the lesson open (its chapters and charts) and the lessons the page offers
export type CommandContext = {
  lesson: { chapters: string[]; charts: ChartChannel[] } | null;
  // Every lesson the page offers now (lessonKey / generatedKey)
  lessons: ReadonlySet<string>;
  // The corners the laps cover (focus area indexes)
  areas: ReadonlySet<number>;
  aiEnabled: boolean;
  // The driver is out on track right now (live, not on pit road)
  driving: boolean;
};

export type Rejection = { command: unknown; reason: 'unknown' | 'invalid' | 'noLesson' | 'notOffered' | 'driving' | 'aiOff' | 'tooMany' | 'duplicate' };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const templateOf = (v: unknown): LessonTemplate | null | undefined =>
  v === null || v === undefined ? null : typeof v === 'string' && Object.hasOwn(LESSON_TEMPLATES, v) ? (v as LessonTemplate) : undefined;
const areaOf = (v: unknown): number | null | undefined =>
  v === null || v === undefined ? null : Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 200 ? (v as number) : undefined;

// One command as the AI or a page sent it, rebuilt field by field from the closed set; null when it isn't one. Only
// the fields a command has are kept, so nothing else rides along.
export function parseCommand(raw: unknown): CoachCommand | null {
  if (!isObject(raw) || typeof raw.type !== 'string') return null;
  switch (raw.type) {
    case 'play':
    case 'pause':
    case 'restart':
    case 'replayChapter':
    case 'closeLesson':
      return { type: raw.type };
    case 'seekChapter':
      return typeof raw.chapter === 'string' && /^[a-zA-Z0-9_-]{1,40}$/.test(raw.chapter) ? { type: 'seekChapter', chapter: raw.chapter } : null;
    case 'setSpeed': {
      const rate = Number(raw.rate);
      return (PLAYBACK_RATES as readonly number[]).includes(rate) ? { type: 'setSpeed', rate } : null;
    }
    case 'loopChapter':
    case 'zoomCorner':
    case 'captions':
    case 'narration':
      return typeof raw.on === 'boolean' ? { type: raw.type, on: raw.on } : null;
    case 'showOnly':
      return raw.target === 'driver' || raw.target === 'reference' || raw.target === 'both' ? { type: 'showOnly', target: raw.target } : null;
    case 'setLayer':
      return typeof raw.layer === 'string' && (LAYER_KEYS as readonly string[]).includes(raw.layer) && typeof raw.visible === 'boolean'
        ? { type: 'setLayer', layer: raw.layer as LayerKey, visible: raw.visible }
        : null;
    case 'emphasizeChannel':
      if (raw.channel === null || raw.channel === undefined) return { type: 'emphasizeChannel', channel: null };
      return typeof raw.channel === 'string' && (CHART_CHANNELS as readonly string[]).includes(raw.channel)
        ? { type: 'emphasizeChannel', channel: raw.channel as ChartChannel }
        : null;
    case 'openLesson':
      return typeof raw.lesson === 'string' && parseLessonKey(raw.lesson) ? { type: 'openLesson', lesson: raw.lesson } : null;
    case 'generateLesson': {
      const areaIndex = areaOf(raw.areaIndex);
      const template = templateOf(raw.template);
      return areaIndex != null && template !== undefined ? { type: 'generateLesson', areaIndex, template } : null;
    }
    case 'showLibrary': {
      const areaIndex = areaOf(raw.areaIndex);
      const template = templateOf(raw.template);
      return areaIndex !== undefined && template !== undefined ? { type: 'showLibrary', areaIndex, template } : null;
    }
    default:
      return null;
  }
}

// The commands that may run now, in order, and why each other one was refused
export function validateCommands(raw: unknown, ctx: CommandContext): { commands: CoachCommand[]; rejected: Rejection[] } {
  const commands: CoachCommand[] = [];
  const rejected: Rejection[] = [];
  const seen = new Set<string>();
  for (const item of Array.isArray(raw) ? raw : []) {
    const command = parseCommand(item);
    if (!command) {
      rejected.push({ command: item, reason: isObject(item) && COMMAND_TYPES.includes(item.type as CommandType) ? 'invalid' : 'unknown' });
      continue;
    }
    const key = JSON.stringify(command);
    if (seen.has(key)) {
      rejected.push({ command, reason: 'duplicate' });
      continue;
    }
    if (commands.length >= MAX_COMMANDS) {
      rejected.push({ command, reason: 'tooMany' });
      continue;
    }
    const reason = refusal(command, ctx);
    if (reason) {
      rejected.push({ command, reason });
      continue;
    }
    seen.add(key);
    commands.push(command);
  }
  return { commands, rejected };
}

function refusal(command: CoachCommand, ctx: CommandContext): Rejection['reason'] | null {
  if (ctx.driving && MOVING_COMMANDS.has(command.type)) return 'driving';
  if (PLAYER_COMMANDS.has(command.type) && !ctx.lesson) return 'noLesson';
  switch (command.type) {
    case 'seekChapter':
      return command.chapter === 'next' || command.chapter === 'previous' || ctx.lesson!.chapters.includes(command.chapter) ? null : 'invalid';
    case 'emphasizeChannel':
      return command.channel === null || ctx.lesson!.charts.includes(command.channel) ? null : 'invalid';
    case 'openLesson':
      return ctx.lessons.has(command.lesson) ? null : 'notOffered';
    case 'generateLesson':
      if (!ctx.aiEnabled) return 'aiOff';
      return ctx.areas.has(command.areaIndex) ? null : 'notOffered';
    case 'showLibrary':
      return command.areaIndex === null || ctx.areas.has(command.areaIndex) ? null : 'notOffered';
    default:
      return null;
  }
}

// The speeds a step slower or faster from the one playing
export function slower(rate: number): number {
  const lower = PLAYBACK_RATES.filter((r) => r < rate);
  return lower.length ? lower[lower.length - 1] : PLAYBACK_RATES[0];
}
export function faster(rate: number): number {
  return PLAYBACK_RATES.find((r) => r > rate) ?? PLAYBACK_RATES[PLAYBACK_RATES.length - 1];
}

// The short requests understood without the AI, per language: the whole message (punctuation, "coach" and a polite
// word or two taken off) must be one of these phrases, so a real question always goes to the AI
type QuickKind = 'pause' | 'play' | 'replay' | 'restart' | 'slower' | 'faster' | 'normalSpeed' | 'next' | 'previous' | 'zoomIn' | 'zoomOut' | 'onlyExpert' | 'onlyMe' | 'both';
const QUICK: Record<Language, Record<QuickKind, string[]>> = {
  en: {
    pause: ['pause', 'stop', 'hold', 'wait', 'pause here', 'pause it', 'stop it', 'hold it', 'stop there', 'pause there'],
    play: ['play', 'resume', 'continue', 'go on', 'carry on', 'keep going', 'go', 'play it'],
    replay: ['replay', 'replay that', 'again', 'show me that again', 'play that again', 'once more', 'repeat', 'repeat that', 'show me again'],
    restart: ['restart', 'start over', 'from the start', 'from the beginning', 'start again'],
    slower: ['slower', 'slow down', 'slow it down', 'slow motion', 'slow mo', 'show me that slower', 'play it slower'],
    faster: ['faster', 'speed up', 'speed it up', 'play it faster'],
    normalSpeed: ['normal speed', 'real time', 'full speed', 'normal'],
    next: ['next', 'next chapter', 'skip', 'skip ahead'],
    previous: ['previous', 'previous chapter', 'back', 'go back'],
    zoomIn: ['zoom in', 'zoom', 'zoom into the apex', 'zoom into the corner', 'zoom in on the corner', 'zoom in on the apex'],
    zoomOut: ['zoom out'],
    onlyExpert: ['show me only the expert', 'only the expert', 'just the expert', 'show only the expert', 'only the reference', 'just the reference', 'show me only the reference'],
    onlyMe: ['show me only me', 'only me', 'just me', 'show only my lap', 'only my lap', 'just my lap'],
    both: ['show both', 'both', 'both laps', 'show both laps'],
  },
  pt: {
    pause: ['pausa', 'pausar', 'pare', 'para', 'espera', 'pausa aqui', 'pare aqui'],
    play: ['play', 'continua', 'continuar', 'continue', 'retoma', 'segue', 'vai'],
    replay: ['de novo', 'repete', 'repetir', 'mostra de novo', 'mostre de novo', 'outra vez', 'mais uma vez'],
    restart: ['recomeça', 'reiniciar', 'do início', 'desde o início', 'começa de novo'],
    slower: ['mais devagar', 'devagar', 'câmera lenta', 'camera lenta', 'mais lento'],
    faster: ['mais rápido', 'acelera'],
    normalSpeed: ['velocidade normal', 'tempo real', 'normal'],
    next: ['próximo', 'próximo capítulo', 'avança'],
    previous: ['anterior', 'capítulo anterior', 'volta'],
    zoomIn: ['zoom', 'aproxima', 'zoom no ápice', 'zoom na curva', 'aproxima a curva'],
    zoomOut: ['afasta', 'tira o zoom'],
    onlyExpert: ['só o especialista', 'mostra só o especialista', 'só a referência', 'mostra só a referência'],
    onlyMe: ['só eu', 'só a minha volta', 'mostra só a minha volta'],
    both: ['os dois', 'ambos', 'mostra os dois', 'as duas voltas'],
  },
  es: {
    pause: ['pausa', 'pausar', 'para', 'detén', 'espera', 'pausa aquí', 'para aquí'],
    play: ['play', 'sigue', 'continúa', 'continuar', 'reanuda', 'dale'],
    replay: ['otra vez', 'repite', 'repítelo', 'muéstramelo otra vez', 'de nuevo', 'una vez más'],
    restart: ['reinicia', 'desde el principio', 'desde el inicio', 'empieza de nuevo'],
    slower: ['más despacio', 'más lento', 'cámara lenta', 'despacio'],
    faster: ['más rápido', 'acelera'],
    normalSpeed: ['velocidad normal', 'tiempo real', 'normal'],
    next: ['siguiente', 'siguiente capítulo', 'adelante'],
    previous: ['anterior', 'capítulo anterior', 'atrás'],
    zoomIn: ['zoom', 'acerca', 'acércate', 'zoom al vértice', 'zoom a la curva'],
    zoomOut: ['aleja', 'quita el zoom'],
    onlyExpert: ['solo el experto', 'muéstrame solo el experto', 'solo la referencia', 'muéstrame solo la referencia'],
    onlyMe: ['solo yo', 'solo mi vuelta', 'muéstrame solo mi vuelta'],
    both: ['los dos', 'ambos', 'las dos vueltas', 'muestra los dos'],
  },
  de: {
    pause: ['pause', 'stopp', 'stop', 'anhalten', 'halt', 'warte', 'hier anhalten', 'hier pausieren'],
    play: ['weiter', 'abspielen', 'fortsetzen', 'play', 'los'],
    replay: ['nochmal', 'noch mal', 'wiederholen', 'zeig das nochmal', 'zeig nochmal', 'noch einmal'],
    restart: ['von vorne', 'neu starten', 'von anfang an', 'nochmal von vorne'],
    slower: ['langsamer', 'zeitlupe', 'verlangsamen', 'langsam'],
    faster: ['schneller', 'beschleunigen'],
    normalSpeed: ['normale geschwindigkeit', 'echtzeit', 'normal'],
    next: ['weiter zum nächsten', 'nächstes kapitel', 'nächstes', 'vor'],
    previous: ['zurück', 'vorheriges kapitel', 'vorheriges'],
    zoomIn: ['zoom', 'reinzoomen', 'heranzoomen', 'zoom auf den scheitelpunkt', 'zoom auf die kurve'],
    zoomOut: ['rauszoomen', 'herauszoomen'],
    onlyExpert: ['nur den experten', 'zeig nur den experten', 'nur die referenz', 'zeig nur die referenz'],
    onlyMe: ['nur mich', 'nur meine runde', 'zeig nur meine runde'],
    both: ['beide', 'beide runden', 'zeig beide'],
  },
  fr: {
    pause: ['pause', 'stop', 'arrête', 'attends', 'pause ici', 'arrête ici', 'mets en pause'],
    play: ['lecture', 'reprends', 'continue', 'vas-y', 'play'],
    replay: ['encore', 'rejoue', 'rejoue ça', 'montre-moi encore', 'remontre-moi ça', 'encore une fois', 'répète'],
    restart: ['recommence', 'depuis le début', 'du début', 'reprends du début'],
    slower: ['plus lent', 'ralenti', 'ralentis', 'plus lentement', 'au ralenti'],
    faster: ['plus vite', 'accélère', 'plus rapide'],
    normalSpeed: ['vitesse normale', 'temps réel', 'normal'],
    next: ['suivant', 'chapitre suivant', 'avance'],
    previous: ['précédent', 'chapitre précédent', 'retour', 'reviens'],
    zoomIn: ['zoom', 'zoome', 'zoome sur la corde', 'zoome sur le virage', 'rapproche'],
    zoomOut: ['dézoome', 'éloigne'],
    onlyExpert: ['seulement l’expert', "seulement l'expert", 'montre-moi seulement l’expert', "montre-moi seulement l'expert", 'seulement la référence', 'juste la référence'],
    onlyMe: ['seulement moi', 'juste moi', 'seulement mon tour', 'juste mon tour'],
    both: ['les deux', 'les deux tours', 'montre les deux'],
  },
  it: {
    pause: ['pausa', 'stop', 'ferma', 'fermati', 'aspetta', 'pausa qui', 'ferma qui'],
    play: ['play', 'riprendi', 'continua', 'vai', 'avanti'],
    replay: ['ancora', 'di nuovo', 'ripeti', 'rifallo vedere', 'mostramelo di nuovo', 'un’altra volta', "un'altra volta"],
    restart: ['ricomincia', 'dall’inizio', "dall'inizio", 'da capo', 'riparti'],
    slower: ['più lento', 'rallenta', 'al rallentatore', 'più piano', 'piano'],
    faster: ['più veloce', 'accelera'],
    normalSpeed: ['velocità normale', 'tempo reale', 'normale'],
    next: ['successivo', 'capitolo successivo', 'prossimo'],
    previous: ['precedente', 'capitolo precedente', 'indietro'],
    zoomIn: ['zoom', 'ingrandisci', 'zoom sull’apice', "zoom sull'apice", 'zoom sulla curva', 'avvicina'],
    zoomOut: ['rimpicciolisci', 'allontana', 'togli lo zoom'],
    onlyExpert: ['solo l’esperto', "solo l'esperto", 'mostrami solo l’esperto', "mostrami solo l'esperto", 'solo il riferimento'],
    onlyMe: ['solo io', 'solo il mio giro', 'mostrami solo il mio giro'],
    both: ['entrambi', 'tutti e due', 'entrambi i giri', 'mostra entrambi'],
  },
};

// Words around a request that don't change it
const FILLER: Record<Language, string[]> = {
  en: ['coach', 'please', 'ok', 'okay', 'hey', 'can you', 'could you', 'now'],
  pt: ['coach', 'treinador', 'por favor', 'ok', 'pode', 'agora'],
  es: ['coach', 'entrenador', 'por favor', 'ok', 'puedes', 'ahora'],
  de: ['coach', 'trainer', 'bitte', 'ok', 'okay', 'jetzt', 'kannst du'],
  fr: ['coach', 's’il te plaît', "s'il te plaît", 'stp', 'ok', 'maintenant', 'peux-tu'],
  it: ['coach', 'per favore', 'ok', 'puoi', 'adesso', 'ora'],
};

export function normalizeRequest(message: string, language: Language): string {
  let s = message.toLowerCase().replace(/[.!?¡¿,;:"“”]+/g, ' ').replace(/\s+/g, ' ').trim();
  // Longest first, so "can you" goes before "can"
  for (const word of [...FILLER[language]].sort((a, b) => b.length - a.length)) {
    s = ` ${s} `.replace(new RegExp(`\\s${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s`, 'g'), ' ').trim();
  }
  return s.replace(/\s+/g, ' ').trim();
}

export type QuickResult = { kind: QuickKind; commands: CoachCommand[] };

// A short request this list understands, as commands, without the AI; null for anything else. `rate` is the speed
// playing now (for slower and faster); `lesson` whether one is open (none of these mean anything without one).
export function quickCommands(message: string, language: Language, state: { lesson: boolean; rate: number }): QuickResult | null {
  if (!state.lesson) return null;
  const s = normalizeRequest(message, language);
  if (!s || s.length > 60) return null;
  const phrases = QUICK[language] ?? QUICK.en;
  const kind = (Object.keys(phrases) as QuickKind[]).find((k) => phrases[k].includes(s)) ?? (language !== 'en' ? (Object.keys(QUICK.en) as QuickKind[]).find((k) => QUICK.en[k].includes(s)) : undefined);
  if (!kind) return null;
  const commands: Record<QuickKind, CoachCommand[]> = {
    pause: [{ type: 'pause' }],
    play: [{ type: 'play' }],
    replay: [{ type: 'replayChapter' }],
    restart: [{ type: 'restart' }],
    slower: [{ type: 'setSpeed', rate: slower(state.rate) }],
    faster: [{ type: 'setSpeed', rate: faster(state.rate) }],
    normalSpeed: [{ type: 'setSpeed', rate: 1 }],
    next: [{ type: 'seekChapter', chapter: 'next' }],
    previous: [{ type: 'seekChapter', chapter: 'previous' }],
    zoomIn: [{ type: 'zoomCorner', on: true }],
    zoomOut: [{ type: 'zoomCorner', on: false }],
    onlyExpert: [{ type: 'showOnly', target: 'reference' }],
    onlyMe: [{ type: 'showOnly', target: 'driver' }],
    both: [{ type: 'showOnly', target: 'both' }],
  };
  return { kind, commands: commands[kind] };
}
export type { QuickKind };

// The live conversation and the recorded narration never speak together: while a question is being answered the
// lesson is paused (and with it the narration), and it carries on only when the driver asks or the answer's commands
// say so. What to do with the lesson once the answer is in.
export function afterAnswer(commands: CoachCommand[], wasPlaying: boolean): 'play' | 'stay' {
  const plays = commands.some((c) => c.type === 'play' || c.type === 'restart' || c.type === 'replayChapter');
  if (plays) return 'play';
  // A command that only changes what's shown or how fast doesn't stop a lesson the driver had playing
  const onlyView = commands.length > 0 && commands.every((c) => ['setSpeed', 'showOnly', 'setLayer', 'zoomCorner', 'emphasizeChannel', 'captions', 'narration', 'loopChapter'].includes(c.type));
  return onlyView && wasPlaying ? 'play' : 'stay';
}
