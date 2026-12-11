// VRS (Virtual Racing School) telemetry files, the first Expert Reference provider (docs/expert-references.md). Pure:
// no I/O, so the tests and the import routes share it.
//
// Three files are read:
//   gwtRpc  the Driving Analyzer's raw getTelemetryJsonString response (`//OK[1,["{\"0\":{...}}"],0,7]`): its
//           string table holds the telemetry as a JSON string
//   json    that JSON once decoded: { "0": { Speed: [...], ..., geoDataRefLat }, "1": {...} }, one dataset, or
//           { datasets: [...] }
//   csv     one header row of channel names, one row per sample (empty cells are missing values)
// Each yields datasets: one lap's channels each. A response can hold the same lap twice (datasets 0 and 1 of every
// capture so far were identical), so datasets are compared by their content, never their keys, and only distinct
// ones are offered. Which distinct one is the expert's lap is the user's choice when there's more than one.

import { channelByProviderName, VRS_METADATA_KEYS } from './channels.ts';
import { GwtRpcError, gwtTypeNames, looksLikeGwtRpc, parseGwtRpc } from './gwtRpc.ts';

export const VRS_PROVIDER_ID = 'vrs';
// Raised whenever the reading of a VRS file changes, and recorded with each import
export const VRS_DECODER_VERSION = '1.0.0';

export type FileFormat = 'gwtRpc' | 'json' | 'csv';

export const VRS_LIMITS = {
  maxFileBytes: 32 * 1024 * 1024,
  maxDatasets: 16,
  maxChannels: 64,
  // Far beyond any lap at 0.5 m spacing (a 25 km Nordschleife lap is 50,000)
  maxSamples: 200_000,
};

export type ProviderDataset = {
  // The key(s) it had in the file ("0", "1", or a row index for CSV); duplicates carry the other keys
  key: string;
  duplicateKeys: string[];
  // Channels by the provider's own names, values as read (null where a value is missing or not a number)
  channels: Record<string, (number | null)[]>;
  // Non-channel values beside them (geoDataRefLat, hasGeoData, ...)
  metadata: Record<string, string | number | boolean | null>;
  sampleCount: number;
  // A canonical text of the content, for equality and the content hash (sha256 of it, server side)
  canonical: string;
  // The dataset's JSON exactly as it came (decoded.json keeps it, so nothing's precision is lost)
  sourceJson: string;
};

export type ParsedProviderFile = {
  provider: typeof VRS_PROVIDER_ID;
  format: FileFormat;
  decoderVersion: string;
  datasets: ProviderDataset[];
  // How many datasets the file had before duplicates were merged
  datasetsFound: number;
  // Channels present in a dataset that aren't in the registry (kept raw, reported)
  unknownChannels: string[];
  rpc: { ok: boolean; version: number | null; flags: number | null; fragmentsJoined: number; typeNames: string[]; strings: number } | null;
  // The whole decoded JSON text (for gwtRpc and json files), stored as decoded.json
  decodedJson: string | null;
};

export class ProviderFileError extends Error {
  constructor(
    public code:
      | 'empty'
      | 'tooLarge'
      | 'unknownFormat'
      | 'rpcFailure'
      | 'malformed'
      | 'noTelemetry'
      | 'tooManyDatasets'
      | 'tooManySamples'
      | 'tooManyChannels'
      | 'lengthMismatch',
    message: string,
    public details: Record<string, string | number> = {}
  ) {
    super(message);
  }
}

// What kind of file this is, from its name and first bytes, or null
export function detectFormat(fileName: string, text: string): FileFormat | null {
  const start = text.replace(/^\uFEFF/, '').trimStart();
  if (looksLikeGwtRpc(start)) return 'gwtRpc';
  if (start.startsWith('{') || start.startsWith('[')) return 'json';
  const firstLine = start.split(/\r?\n/, 1)[0] ?? '';
  if (/\.csv$/i.test(fileName) || (firstLine.includes(',') && /[A-Za-z]/.test(firstLine))) {
    const columns = firstLine.split(',').map((c) => c.trim().replace(/^"|"$/g, ''));
    if (columns.some((c) => channelByProviderName(VRS_PROVIDER_ID, c))) return 'csv';
  }
  return null;
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

// Sorted keys, so two datasets with the same content in another order are equal
function canonicalText(channels: Record<string, (number | null)[]>, metadata: Record<string, unknown>): string {
  const sorted = (o: Record<string, unknown>) => Object.fromEntries(Object.keys(o).sort().map((k) => [k, o[k]]));
  return JSON.stringify({ c: sorted(channels), m: sorted(metadata) });
}

// One dataset object ({ Speed: [...], geoDataRefLat: 42.3, ... }) into channels and metadata; null when it holds no
// numeric array at all
function readDataset(key: string, value: unknown, sourceJson: string): ProviderDataset | null {
  if (!isPlainObject(value)) return null;
  const channels: Record<string, (number | null)[]> = {};
  const metadata: Record<string, string | number | boolean | null> = {};
  for (const [name, v] of Object.entries(value)) {
    if (Array.isArray(v)) {
      if (v.length > VRS_LIMITS.maxSamples) {
        throw new ProviderFileError('tooManySamples', `${name} has ${v.length} samples`, { channel: name, samples: v.length });
      }
      if (v.some((x) => typeof x === 'number')) channels[name] = v.map((x) => (typeof x === 'number' && Number.isFinite(x) ? x : null));
    } else if (v === null || ['string', 'number', 'boolean'].includes(typeof v)) {
      metadata[name] = v as string | number | boolean | null;
    }
  }
  const names = Object.keys(channels);
  if (!names.length) return null;
  if (names.length > VRS_LIMITS.maxChannels) throw new ProviderFileError('tooManyChannels', `${names.length} channels`, { channels: names.length });
  const lengths = new Set(names.map((n) => channels[n].length));
  if (lengths.size > 1) {
    const detail = names.map((n) => `${n}=${channels[n].length}`).join(', ');
    throw new ProviderFileError('lengthMismatch', `Dataset ${key}'s channels differ in length: ${detail}`, { dataset: key });
  }
  return {
    key,
    duplicateKeys: [],
    channels,
    metadata,
    sampleCount: channels[names[0]].length,
    canonical: canonicalText(channels, metadata),
    sourceJson,
  };
}

// The datasets in decoded telemetry JSON, in whichever of the shapes above it has
function datasetsFromJson(json: unknown): ProviderDataset[] {
  const out: ProviderDataset[] = [];
  const push = (key: string, value: unknown) => {
    const ds = readDataset(key, value, JSON.stringify(value));
    if (ds) out.push(ds);
  };
  if (Array.isArray(json)) json.forEach((v, i) => push(String(i), v));
  else if (isPlainObject(json)) {
    if (Array.isArray(json.datasets)) json.datasets.forEach((v, i) => push(String(i), v));
    else if (isPlainObject(json.datasets)) for (const [k, v] of Object.entries(json.datasets)) push(k, v);
    else if (Object.values(json).some(Array.isArray)) push('0', json);
    else for (const [k, v] of Object.entries(json)) push(k, v);
  }
  return out;
}

// Merges datasets with identical content: the first keeps its place, the others become its duplicateKeys
export function dedupeDatasets(datasets: ProviderDataset[]): ProviderDataset[] {
  const distinct: ProviderDataset[] = [];
  for (const ds of datasets) {
    const same = distinct.find((d) => d.canonical === ds.canonical);
    if (same) same.duplicateKeys.push(ds.key);
    else distinct.push({ ...ds, duplicateKeys: [...ds.duplicateKeys] });
  }
  return distinct;
}

// A CSV of channels: header of channel names, one row per sample. Text cells (and empty ones) are missing values.
function datasetFromCsv(text: string): ProviderDataset | null {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim() && !l.startsWith('#'));
  if (lines.length < 2) return null;
  const header = lines[0].split(',').map((c) => c.trim().replace(/^"|"$/g, ''));
  if (lines.length - 1 > VRS_LIMITS.maxSamples) throw new ProviderFileError('tooManySamples', `${lines.length - 1} rows`, { samples: lines.length - 1 });
  if (header.length > VRS_LIMITS.maxChannels + 8) throw new ProviderFileError('tooManyChannels', `${header.length} columns`, { channels: header.length });
  const columns: (number | null)[][] = header.map(() => []);
  for (let r = 1; r < lines.length; r++) {
    const cells = lines[r].split(',');
    for (let c = 0; c < header.length; c++) {
      const cell = cells[c]?.trim() ?? '';
      const n = cell === '' ? NaN : Number(cell);
      columns[c].push(Number.isFinite(n) ? n : null);
    }
  }
  const value: Record<string, unknown> = {};
  header.forEach((name, c) => {
    if (!name) return;
    // A metadata column (the same value on every row, e.g. geoDataRefLat written per row) is metadata
    if (VRS_METADATA_KEYS.includes(name)) value[name] = columns[c].find((v) => v !== null) ?? null;
    else value[name] = columns[c];
  });
  return readDataset('0', value, JSON.stringify(value));
}

export function parseVrsFile(fileName: string, text: string): ParsedProviderFile {
  if (!text || !text.trim()) throw new ProviderFileError('empty', 'The file is empty');
  if (text.length > VRS_LIMITS.maxFileBytes) throw new ProviderFileError('tooLarge', 'The file is too large');
  const format = detectFormat(fileName, text);
  if (!format) throw new ProviderFileError('unknownFormat', 'Not a VRS telemetry response, JSON or CSV');

  let raw: ProviderDataset[] = [];
  let rpc: ParsedProviderFile['rpc'] = null;
  let decodedJson: string | null = null;
  if (format === 'gwtRpc') {
    let response;
    try {
      response = parseGwtRpc(text);
    } catch (error) {
      if (error instanceof GwtRpcError) throw new ProviderFileError(error.code === 'tooLarge' ? 'tooLarge' : 'malformed', error.message);
      throw error;
    }
    rpc = {
      ok: response.ok,
      version: response.version,
      flags: response.flags,
      fragmentsJoined: response.fragmentsJoined,
      typeNames: gwtTypeNames(response),
      strings: response.strings.length,
    };
    if (!response.ok) throw new ProviderFileError('rpcFailure', 'The response is an RPC failure (//EX)');
    // The telemetry is the JSON object among the string table's strings (VRS has one); any other JSON string that
    // holds datasets counts too
    const jsonStrings = response.strings.filter((s) => s.trimStart().startsWith('{'));
    for (const s of jsonStrings) {
      let json: unknown;
      try {
        json = JSON.parse(s);
      } catch {
        continue; // not JSON after all
      }
      const found = datasetsFromJson(json);
      if (found.length) {
        raw.push(...found.map((d) => ({ ...d, key: raw.length ? `${raw.length}:${d.key}` : d.key })));
        decodedJson ??= s;
      }
    }
  } else if (format === 'json') {
    let json: unknown;
    try {
      json = JSON.parse(text.replace(/^\uFEFF/, ''));
    } catch (error) {
      throw new ProviderFileError('malformed', `Not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
    }
    raw = datasetsFromJson(json);
    decodedJson = text.replace(/^\uFEFF/, '').trim();
  } else {
    const ds = datasetFromCsv(text);
    raw = ds ? [ds] : [];
  }

  if (!raw.length) throw new ProviderFileError('noTelemetry', 'No telemetry datasets were found in the file');
  if (raw.length > VRS_LIMITS.maxDatasets) throw new ProviderFileError('tooManyDatasets', `${raw.length} datasets`, { datasets: raw.length });

  const unknown = new Set<string>();
  for (const ds of raw) for (const name of Object.keys(ds.channels)) if (!channelByProviderName(VRS_PROVIDER_ID, name)) unknown.add(name);

  return {
    provider: VRS_PROVIDER_ID,
    format,
    decoderVersion: VRS_DECODER_VERSION,
    datasets: dedupeDatasets(raw),
    datasetsFound: raw.length,
    unknownChannels: [...unknown].sort(),
    rpc,
    decodedJson,
  };
}

// --------------------------------------------------------------------------------------------------------------
// Method B: a Driving Analyzer URL. Only its navigation context is read (host, route, parameters); a URL is never
// authorization to fetch anything, and nothing is fetched. Which part names the driver, car/track, session or lap
// hasn't been mapped, so the parts are kept as they are, for provenance.

export const VRS_HOSTS = ['app.vrs.racing', 'vrs.racing', 'www.vrs.racing', 'virtualracingschool.com', 'www.virtualracingschool.com'];

export type ParsedSourceUrl =
  | { ok: true; host: string; path: string; route: string | null; tokens: string[]; params: Record<string, string>; normalized: string }
  | { ok: false; reason: 'invalid' | 'notVrs' | 'notHttps' };

export function parseVrsUrl(input: string): ParsedSourceUrl {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return { ok: false, reason: 'invalid' };
  }
  if (url.protocol !== 'https:') return { ok: false, reason: 'notHttps' };
  const host = url.hostname.toLowerCase();
  if (!VRS_HOSTS.includes(host)) return { ok: false, reason: 'notVrs' };
  // GWT apps navigate by the fragment (#Place:token); keep its route and tokens, and the query's parameters
  const fragment = decodeURIComponent(url.hash.replace(/^#!?/, ''));
  const [route, ...rest] = fragment.split(/[:/]/);
  const tokens = rest.join(':').split(/[:/;&,]/).map((t) => t.trim()).filter(Boolean).slice(0, 32);
  const params: Record<string, string> = {};
  for (const [k, v] of url.searchParams) if (Object.keys(params).length < 32) params[k.slice(0, 64)] = v.slice(0, 256);
  return {
    ok: true,
    host,
    path: url.pathname,
    route: route || null,
    tokens: tokens.map((t) => t.slice(0, 128)),
    params,
    normalized: `${url.origin}${url.pathname}${url.search}${url.hash}`.slice(0, 2048),
  };
}
