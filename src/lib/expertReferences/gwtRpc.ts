// A reader for Google Web Toolkit RPC responses (docs/expert-references.md), the container VRS's Driving Analyzer
// answers in. Pure: no imports, no I/O, so Node's test runner reads it directly.
//
// A response is `//OK` or `//EX` followed by a JavaScript array literal: numbers, strings, the string table (an
// array of strings) and, last, the flags and the protocol version, e.g. `//OK[1,["..."],0,7]`. Long strings are
// split into fragments joined with `+` ("ab"+"cd"), and long arrays into `[...].concat([...])`. This reads that
// literal with a small tokenizer: never eval, Function or any JavaScript execution, so nothing in a response can run.

export type GwtValue = number | string | boolean | null | GwtValue[];

export type GwtResponse = {
  ok: boolean;
  // The whole payload array, in the order it was written (GWT's client reads it from the end)
  payload: GwtValue[];
  // The string table (the third-to-last element), [] when there is none
  strings: string[];
  flags: number | null;
  version: number | null;
  // How many `"a"+"b"` and `.concat(` joins were reassembled
  fragmentsJoined: number;
};

export class GwtRpcError extends Error {
  constructor(
    public code: 'empty' | 'tooLarge' | 'notGwtRpc' | 'malformed' | 'tooDeep' | 'tooManyValues',
    message: string,
    public position?: number
  ) {
    super(message);
  }
}

export const GWT_LIMITS = {
  // A full lap at 4,000 samples is about 1.5 MB; far more than any lap response needs
  maxBytes: 32 * 1024 * 1024,
  maxDepth: 8,
  maxValues: 8_000_000,
};

type Cursor = { text: string; i: number; depth: number; values: number; joins: number };

const isSpace = (c: number) => c === 32 || c === 9 || c === 10 || c === 13;

function skipSpace(cur: Cursor) {
  while (cur.i < cur.text.length && isSpace(cur.text.charCodeAt(cur.i))) cur.i++;
}

function fail(cur: Cursor, message: string): never {
  throw new GwtRpcError('malformed', `${message} at ${cur.i}`, cur.i);
}

function expect(cur: Cursor, token: string) {
  skipSpace(cur);
  if (!cur.text.startsWith(token, cur.i)) fail(cur, `Expected ${JSON.stringify(token)}`);
  cur.i += token.length;
}

function count(cur: Cursor) {
  if (++cur.values > GWT_LIMITS.maxValues) throw new GwtRpcError('tooManyValues', 'Too many values in the response');
}

// One double-quoted JavaScript string literal (GWT escapes with \", \\, \n, \t, \uXXXX and \xXX)
function readStringFragment(cur: Cursor): string {
  const { text } = cur;
  if (text[cur.i] !== '"' && text[cur.i] !== "'") fail(cur, 'Expected a string');
  const quote = text[cur.i++];
  let out = '';
  let start = cur.i;
  while (cur.i < text.length) {
    const c = text[cur.i];
    if (c === quote) {
      out += text.slice(start, cur.i);
      cur.i++;
      return out;
    }
    if (c === '\\') {
      out += text.slice(start, cur.i);
      const e = text[cur.i + 1];
      cur.i += 2;
      switch (e) {
        case 'n': out += '\n'; break;
        case 'r': out += '\r'; break;
        case 't': out += '\t'; break;
        case 'b': out += '\b'; break;
        case 'f': out += '\f'; break;
        case 'v': out += '\v'; break;
        case '0': out += '\0'; break;
        case 'u': {
          const hex = text.slice(cur.i, cur.i + 4);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail(cur, 'Bad \\u escape');
          out += String.fromCharCode(parseInt(hex, 16));
          cur.i += 4;
          break;
        }
        case 'x': {
          const hex = text.slice(cur.i, cur.i + 2);
          if (!/^[0-9a-fA-F]{2}$/.test(hex)) fail(cur, 'Bad \\x escape');
          out += String.fromCharCode(parseInt(hex, 16));
          cur.i += 2;
          break;
        }
        case undefined: fail(cur, 'Unterminated string');
        default: out += e; // \" \\ \/ \' and any other escaped character stand for themselves
      }
      start = cur.i;
      continue;
    }
    cur.i++;
  }
  fail(cur, 'Unterminated string');
}

// A string, with its `+` fragments joined
function readString(cur: Cursor): string {
  let value = readStringFragment(cur);
  for (;;) {
    const save = cur.i;
    skipSpace(cur);
    if (cur.text[cur.i] !== '+') {
      cur.i = save;
      return value;
    }
    cur.i++;
    skipSpace(cur);
    value += readStringFragment(cur);
    cur.joins++;
  }
}

const NUMBER = /-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y;

function readAtom(cur: Cursor): GwtValue {
  skipSpace(cur);
  const { text } = cur;
  const c = text[cur.i];
  if (c === '"' || c === "'") return readString(cur);
  if (c === '[') return readArray(cur);
  for (const [word, value] of [['NaN', NaN], ['Infinity', Infinity], ['-Infinity', -Infinity], ['true', true], ['false', false], ['null', null]] as const) {
    if (text.startsWith(word, cur.i)) {
      cur.i += word.length;
      return value;
    }
  }
  NUMBER.lastIndex = cur.i;
  const match = NUMBER.exec(text);
  if (!match) fail(cur, 'Unexpected character');
  cur.i += match[0].length;
  return Number(match[0]);
}

// `[a, b, ...]`, with any `.concat([...])` that follows appended
function readArray(cur: Cursor): GwtValue[] {
  if (++cur.depth > GWT_LIMITS.maxDepth) throw new GwtRpcError('tooDeep', 'The response nests too deeply');
  expect(cur, '[');
  const out: GwtValue[] = [];
  skipSpace(cur);
  if (cur.text[cur.i] === ']') cur.i++;
  else {
    for (;;) {
      out.push(readAtom(cur));
      count(cur);
      skipSpace(cur);
      const c = cur.text[cur.i];
      if (c === ',') {
        cur.i++;
        continue;
      }
      if (c === ']') {
        cur.i++;
        break;
      }
      fail(cur, 'Expected , or ]');
    }
  }
  for (;;) {
    const save = cur.i;
    skipSpace(cur);
    if (!cur.text.startsWith('.concat(', cur.i)) {
      cur.i = save;
      break;
    }
    cur.i += '.concat('.length;
    // .concat takes one or more arrays
    for (;;) {
      skipSpace(cur);
      const more = readArray(cur);
      for (const v of more) out.push(v);
      cur.joins++;
      skipSpace(cur);
      if (cur.text[cur.i] === ',') {
        cur.i++;
        continue;
      }
      break;
    }
    expect(cur, ')');
  }
  cur.depth--;
  return out;
}

// Whether text looks like a GWT RPC response at all, without reading it
export function looksLikeGwtRpc(text: string): boolean {
  const start = text.trimStart();
  return start.startsWith('//OK') || start.startsWith('//EX');
}

export function parseGwtRpc(input: string): GwtResponse {
  if (!input || !input.trim()) throw new GwtRpcError('empty', 'The response is empty');
  if (input.length > GWT_LIMITS.maxBytes) throw new GwtRpcError('tooLarge', 'The response is too large');
  const text = input.replace(/^\uFEFF/, '').trimStart();
  if (!looksLikeGwtRpc(text)) throw new GwtRpcError('notGwtRpc', 'Not a GWT RPC response (expected //OK or //EX)');
  const ok = text.startsWith('//OK');
  const cur: Cursor = { text, i: 4, depth: 0, values: 0, joins: 0 };
  skipSpace(cur);
  // Some captures wrap the whole payload in parentheses
  let wrapped = false;
  if (text[cur.i] === '(') {
    wrapped = true;
    cur.i++;
  }
  const payload = readArray(cur);
  skipSpace(cur);
  if (wrapped) expect(cur, ')');
  skipSpace(cur);
  if (cur.text[cur.i] === ';') cur.i++;
  skipSpace(cur);
  if (cur.i !== text.length) fail(cur, 'Unexpected text after the payload');

  const n = payload.length;
  const version = n >= 1 && typeof payload[n - 1] === 'number' ? (payload[n - 1] as number) : null;
  const flags = n >= 2 && typeof payload[n - 2] === 'number' ? (payload[n - 2] as number) : null;
  const table = n >= 3 && Array.isArray(payload[n - 3]) ? (payload[n - 3] as GwtValue[]) : [];
  const strings = table.filter((s): s is string => typeof s === 'string');
  return { ok, payload, strings, flags, version, fragmentsJoined: cur.joins };
}

// The Java class names a response's string table names (e.g. com.VirtualRacingSchool.WebApp.shared.WeatherInfo),
// without their serialization signatures, for diagnostics: which objects a response carries
export function gwtTypeNames(response: GwtResponse): string[] {
  const names = new Set<string>();
  for (const s of response.strings) {
    const m = /^((?:[a-zA-Z_$][\w$]*\.)+[A-Z][\w$]*)(?:\/\d+)?$/.exec(s);
    if (m) names.add(m[1]);
  }
  return [...names].sort();
}
