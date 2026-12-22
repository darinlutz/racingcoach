import { randomUUID } from 'node:crypto';
import { query, transaction } from '../db';
import { isAdmin } from '../roles';
import { setTargetLap } from '../targetLap';
import { weatherFromReferenceConditions } from '../targetLapWeather';
import { sha256Hex, STORAGE_PROVIDERS } from '../telemetryStorageRules';
import { ensureUserSchema } from '../users';
import { CHANNEL_REGISTRY, EXPECTED_CANONICAL } from './channels';
import { conditionValue, parseConditions, type ConditionProblem, type ReferenceConditions } from './conditions';
import { brakingZones } from './features';
import { LapCsvError, referenceLapCsv, referenceLapFileName } from './lapCsv';
import { suggestTracks, type CatalogTrack } from './mapping';
import { chartSeries, lineSeries, summarize, type NormalizedReference } from './normalize';
import { deleteObjects, putReferenceObjects, readObject, referenceStore, ReferenceStorageNotConfiguredError, type StoredObject } from './objects';
import { PROVIDERS, providerById, type ImportMethod, type ReferenceTelemetryProvider } from './providers';
import { EXPERT_REFERENCE_SCHEMA, OBJECT_KINDS, referenceObjectKey, type ObjectKind } from './schema';
import { coachingChannels, type ValidationResult } from './validation';
import { parseVrsUrl, ProviderFileError, VRS_PROVIDER_ID, type ParsedProviderFile, type ProviderDataset } from './vrsProvider';
import { SIMULATORS } from '../simulators';
import { carPathForName } from '../carModels/carPathByName';
import { readIdMappings, recordSiteId } from './iracingIds';
import type { IdMapping } from './iracingIdRules';
import { isCarSetupYaml } from './vrsLaps';
import { parseCarSetupYaml } from '../setupYaml';

// The Expert Reference Library's server side (docs/expert-references.md): importing, reading, editing and deleting
// references, their import history and the provider settings. Every function takes the viewer and checks it here as
// well as in the route: Admins only, and a reference is seen only by its owner, or by every Admin once its owner shares
// it with them ('admins'); only its owner changes or deletes it. The SQL carries the same rule (VISIBLE), so no query
// can return someone else's private reference.

export type Viewer = { id: number; role: string };

export class ReferenceError extends Error {
  constructor(
    public code:
      | 'forbidden'
      | 'notFound'
      | 'duplicate'
      | 'invalidInput'
      | 'invalidReference'
      | 'unknownProvider'
      | 'providerDisabled'
      | 'noDataset'
      | 'trackRequired'
      | 'carRequired'
      | 'notFullLap'
      | 'storageNotConfigured'
      | 'storageFailed'
      | 'databaseFailed'
      | 'fileError',
    message: string,
    public details: Record<string, unknown> = {}
  ) {
    super(message);
  }
}

function requireAdmin(viewer: Viewer | null | undefined): Viewer {
  if (!viewer || !isAdmin(viewer.role)) throw new ReferenceError('forbidden', 'Admins only');
  return viewer;
}

let schemaReady: Promise<void> | null = null;
export function ensureExpertReferenceSchema(): Promise<void> {
  schemaReady ??= (async () => {
    await ensureUserSchema();
    await transaction(async (client) => {
      // One server at a time: the trigger is dropped and made again
      await client.query("SELECT pg_advisory_xact_lock(hashtext('racingcoach_expert_reference_schema'))");
      for (const statement of EXPERT_REFERENCE_SCHEMA) await client.query(statement);
      // The providers and their channels, from the code. An Admin's on/off and channel statuses and notes are kept.
      for (const provider of Object.values(PROVIDERS)) {
        await client.query(
          `INSERT INTO racingcoach."TelemetryProviders" (id, display_name, decoder_version, capabilities, import_methods)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (id) DO UPDATE SET display_name = EXCLUDED.display_name, decoder_version = EXCLUDED.decoder_version,
             capabilities = EXCLUDED.capabilities, import_methods = EXCLUDED.import_methods`,
          [provider.id, provider.id === VRS_PROVIDER_ID ? 'Virtual Racing School (VRS)' : provider.id, provider.decoderVersion, JSON.stringify(provider.capabilities), provider.capabilities.importMethods]
        );
        for (const c of CHANNEL_REGISTRY[provider.id] ?? []) {
          await client.query(
            `INSERT INTO racingcoach."TelemetryChannelMappings" (provider_id, provider_channel, canonical_channel, channel_group, kind, data_type,
               source_unit, normalized_unit, conversion, registry_validation, validation_status, description, evidence, simulators)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10, $11, $12, $13)
             ON CONFLICT (provider_id, provider_channel) DO UPDATE SET canonical_channel = EXCLUDED.canonical_channel,
               channel_group = EXCLUDED.channel_group, kind = EXCLUDED.kind, data_type = EXCLUDED.data_type,
               source_unit = EXCLUDED.source_unit, normalized_unit = EXCLUDED.normalized_unit, conversion = EXCLUDED.conversion,
               registry_validation = EXCLUDED.registry_validation, description = EXCLUDED.description,
               evidence = EXCLUDED.evidence, simulators = EXCLUDED.simulators`,
            [provider.id, c.providerChannel, c.canonical, c.group, c.kind, c.dataType, c.sourceUnit, c.normalizedUnit, c.conversion, c.validation, c.description, c.evidence, c.simulators]
          );
        }
      }
    });
  })().catch((error) => {
    schemaReady = null; // try again next time
    throw error;
  });
  return schemaReady;
}

// ---------------------------------------------------------------------------------------------------------------
// The catalog: Car Data's cars and Track Data's tracks, for the mapping pickers

type TrackRow = {
  id: number;
  track_name: string;
  config_name: string | null;
  track_key: string | null;
  track_length_feet: number | null;
  track_latitude: number | null;
  track_longitude: number | null;
  track_category: string | null;
  has_outline: boolean;
};

export type CatalogTrackEntry = CatalogTrack & { key: string | null; category: string | null; hasOutline: boolean };
// carPath: iRacing's folder for the car, when its name is in IRACING_CARS (carPathForName), for matching an iRacing
// car ID a collector saw beside its folder
export type CatalogCar = { id: number; name: string; discipline: string | null; carPath: string | null };

export async function readCatalog(viewer: Viewer): Promise<{ cars: CatalogCar[]; tracks: CatalogTrackEntry[]; simulators: string[]; iracingIds: IdMapping[] }> {
  requireAdmin(viewer);
  await ensureExpertReferenceSchema();
  const [cars, tracks, iracingIds] = await Promise.all([
    query<{ id: number; car_name: string; racing_discipline: string | null }>('SELECT id, car_name, racing_discipline FROM racingcoach."Cars" ORDER BY lower(car_name)'),
    query<TrackRow>(
      `SELECT id, track_name, config_name, track_key, track_length_feet, track_latitude, track_longitude, track_category,
              (track_outline IS NOT NULL AND track_outline->>'kind' = 'latlon') AS has_outline
       FROM racingcoach."Tracks" ORDER BY lower(track_name)`
    ),
    // The mapping only fills in the import form: without it the Admin picks as before
    readIdMappings().catch((error) => {
      console.error('iRacing ID mappings error:', error);
      return [] as IdMapping[];
    }),
  ]);
  return {
    cars: cars.map((c) => ({ id: c.id, name: c.car_name, discipline: c.racing_discipline, carPath: carPathForName(c.car_name) })),
    tracks: tracks.map(trackEntry),
    simulators: SIMULATORS.map((s) => s.id),
    iracingIds,
  };
}

const trackEntry = (t: TrackRow): CatalogTrackEntry => ({
  id: t.id,
  name: t.track_name,
  key: t.track_key,
  category: t.track_category,
  lengthM: t.track_length_feet ? t.track_length_feet * 0.3048 : null,
  latitude: t.track_latitude,
  longitude: t.track_longitude,
  hasOutline: t.has_outline,
});

type TrackWithOutline = TrackRow & { outline: [number, number][] | null };
async function readTrack(trackId: number): Promise<TrackWithOutline | null> {
  const rows = await query<TrackRow & { outline: [number, number][] | null }>(
    `SELECT id, track_name, config_name, track_key, track_length_feet, track_latitude, track_longitude, track_category,
            (track_outline IS NOT NULL AND track_outline->>'kind' = 'latlon') AS has_outline,
            CASE WHEN track_outline->>'kind' = 'latlon' THEN track_outline->'points' END AS outline
     FROM racingcoach."Tracks" WHERE id = $1`,
    [trackId]
  );
  return rows[0] ?? null;
}

// ---------------------------------------------------------------------------------------------------------------
// Parsing a file into a chosen, normalized and validated dataset (shared by preview, import and revalidation)

type Prepared = {
  provider: ReferenceTelemetryProvider;
  file: ParsedProviderFile;
  dataset: ProviderDataset;
  ref: NormalizedReference;
  validation: ValidationResult;
  contentHash: string;
  track: TrackWithOutline | null;
};

async function channelOverrides(providerId: string): Promise<Map<string, 'validated' | 'observed' | 'unverified'>> {
  const rows = await query<{ provider_channel: string; validation_status: 'validated' | 'observed' | 'unverified' }>(
    'SELECT provider_channel, validation_status FROM racingcoach."TelemetryChannelMappings" WHERE provider_id = $1',
    [providerId]
  );
  return new Map(rows.map((r) => [r.provider_channel, r.validation_status]));
}

async function prepare(providerId: string, fileName: string, text: string, options: { datasetKey?: string | null; trackId?: number | null }): Promise<Prepared> {
  const provider = providerById(providerId);
  if (!provider) throw new ReferenceError('unknownProvider', `Unknown provider ${providerId}`);
  const enabled = await query<{ enabled: boolean }>('SELECT enabled FROM racingcoach."TelemetryProviders" WHERE id = $1', [providerId]);
  if (!enabled[0]?.enabled) throw new ReferenceError('providerDisabled', `${providerId} imports are turned off`);
  let file: ParsedProviderFile;
  try {
    file = provider.parse(fileName, text);
  } catch (error) {
    if (error instanceof ProviderFileError) throw new ReferenceError('fileError', error.message, { fileError: error.code, ...error.details });
    throw error;
  }
  const dataset = options.datasetKey ? file.datasets.find((d) => d.key === options.datasetKey || d.duplicateKeys.includes(options.datasetKey!)) : file.datasets[0];
  if (!dataset) throw new ReferenceError('noDataset', 'No such dataset in the file');
  const track = options.trackId ? await readTrack(options.trackId) : null;
  if (options.trackId && !track) throw new ReferenceError('trackRequired', 'No such track');
  const ref = provider.normalize(dataset, {
    trackLengthM: track?.track_length_feet ? track.track_length_feet * 0.3048 : null,
    outline: track?.outline ?? null,
    trackKey: track?.track_key ?? null,
  });
  // An Admin's validation status for a channel (Provider Settings) replaces the registry's
  const overrides = await channelOverrides(providerId);
  for (const channel of Object.values(ref.channels)) channel.validation = overrides.get(channel.providerChannel) ?? channel.validation;
  const validation = provider.validate(ref, dataset, file);
  return { provider, file, dataset, ref, validation, contentHash: sha256Hex(Buffer.from(dataset.canonical)), track };
}

// The pieces of a preview the page draws
function previewOf(p: Prepared) {
  const charted = ['Speed', 'Brake', 'Throttle', 'SteeringWheelAngle', 'Gear', 'YawRate', 'CarBalance', 'FrontAxleSlip', 'RearAxleSlip', 'TireSlipLF', 'TireSlipRF', 'TireSlipLR', 'TireSlipRR'];
  return {
    format: p.file.format,
    decoderVersion: p.file.decoderVersion,
    rpc: p.file.rpc,
    datasetsFound: p.file.datasetsFound,
    datasets: p.file.datasets.map((d) => ({ key: d.key, duplicateKeys: d.duplicateKeys, sampleCount: d.sampleCount, channelCount: Object.keys(d.channels).length })),
    datasetKey: p.dataset.key,
    metadata: p.dataset.metadata,
    summary: summarize(p.ref, EXPECTED_CANONICAL),
    channels: Object.values(p.ref.channels).map((c) => ({ canonical: c.canonical, providerChannel: c.providerChannel, unit: c.unit, kind: c.kind, validation: c.validation })),
    unknownChannels: p.ref.unknownChannels,
    resolution: p.ref.resolution,
    sampleBasis: p.ref.sampleBasis,
    coverage: p.ref.coverage,
    lapTime: p.ref.lapTime,
    positions: { source: p.ref.positions.source, reason: p.ref.positions.reason, fit: p.ref.positions.fit },
    geoReference: p.ref.geoReference,
    validation: p.validation,
    zones: brakingZones(p.ref),
    chart: chartSeries(p.ref, charted),
    line: lineSeries(p.ref),
    contentHash: p.contentHash,
  };
}

export type PreviewResult = ReturnType<typeof previewOf> & {
  importId: number;
  trackSuggestions: ReturnType<typeof suggestTracks>;
  duplicateOf: string | null;
  storageConfigured: boolean;
};

async function logImport(viewer: Viewer, row: Record<string, unknown>): Promise<number> {
  const rows = await query<{ id: string }>(
    `INSERT INTO racingcoach."ExpertReferenceImports" (owner_user_id, provider_id, method, file_name, file_format, file_bytes, raw_sha256,
       decoder_version, status, reference_id, requested_samples, returned_samples, datasets_found, distinct_datasets, diagnostics,
       error_code, error_message, duration_ms, completed_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, CASE WHEN $9 = 'previewed' THEN NULL ELSE now() END)
     RETURNING id`,
    [
      viewer.id, row.providerId ?? VRS_PROVIDER_ID, row.method ?? 'file', row.fileName ?? null, row.format ?? null, row.fileBytes ?? null,
      row.rawSha256 ?? null, row.decoderVersion ?? PROVIDERS[VRS_PROVIDER_ID].decoderVersion, row.status, row.referenceId ?? null,
      row.requestedSamples ?? null, row.returnedSamples ?? null, row.datasetsFound ?? null, row.distinctDatasets ?? null,
      JSON.stringify(row.diagnostics ?? {}), row.errorCode ?? null, typeof row.errorMessage === 'string' ? row.errorMessage.slice(0, 1000) : null,
      row.durationMs ?? null,
    ]
  );
  return Number(rows[0].id);
}

const errorCodeOf = (error: unknown) => (error instanceof ReferenceError ? (error.details.fileError as string | undefined) ?? error.code : 'unexpected');

function diagnosticsOf(p: Prepared, extra: Record<string, unknown> = {}) {
  return {
    channels: Object.keys(p.ref.channels),
    missingChannels: summarize(p.ref, EXPECTED_CANONICAL).missingChannels,
    unknownChannels: p.ref.unknownChannels,
    duplicateDatasets: p.file.datasetsFound - p.file.datasets.length,
    rpc: p.file.rpc,
    validationStatus: p.validation.status,
    unitChecks: p.validation.checks.filter((c) => ['speedUnits', 'distanceFeet', 'pedalRange', 'steeringRange', 'gearValues', 'yawRateHeading'].includes(c.id)),
    positions: p.ref.positions.source,
    trackId: p.track?.id ?? null,
    weatherMetadata: 'none',
    ...extra,
  };
}

export async function previewImport(
  viewer: Viewer,
  input: { providerId?: string; method?: ImportMethod; fileName: string; text: string; fileBytes: number; datasetKey?: string | null; trackId?: number | null; requestedSamples?: number | null }
): Promise<PreviewResult> {
  requireAdmin(viewer);
  await ensureExpertReferenceSchema();
  const started = Date.now();
  const providerId = input.providerId ?? VRS_PROVIDER_ID;
  const rawSha256 = sha256Hex(Buffer.from(input.text));
  try {
    const p = await prepare(providerId, input.fileName, input.text, { datasetKey: input.datasetKey, trackId: input.trackId });
    const [tracks, duplicate] = await Promise.all([
      query<TrackRow>(
        `SELECT id, track_name, config_name, track_key, track_length_feet, track_latitude, track_longitude, track_category, false AS has_outline
         FROM racingcoach."Tracks"`
      ),
      query<{ id: string }>('SELECT id FROM racingcoach."ExpertReferenceLaps" WHERE owner_user_id = $1 AND content_hash = $2', [viewer.id, p.contentHash]),
    ]);
    const slack = Math.max(10, 3 * (p.ref.resolution.averageSpacingM ?? 0));
    const trackSuggestions = suggestTracks(tracks.map(trackEntry), {
      lapDistanceM: p.ref.coverage.endM,
      startsAtLine: p.ref.coverage.startM !== null && p.ref.coverage.startM <= slack,
      geoReference: p.ref.geoReference,
    });
    const importId = await logImport(viewer, {
      providerId, method: input.method ?? 'file', fileName: input.fileName, format: p.file.format, fileBytes: input.fileBytes, rawSha256, decoderVersion: p.provider.decoderVersion,
      status: 'previewed', requestedSamples: input.requestedSamples, returnedSamples: p.dataset.sampleCount, datasetsFound: p.file.datasetsFound,
      distinctDatasets: p.file.datasets.length, diagnostics: diagnosticsOf(p), durationMs: Date.now() - started,
    });
    return { ...previewOf(p), importId, trackSuggestions, duplicateOf: duplicate[0]?.id ?? null, storageConfigured: referenceStore() !== null };
  } catch (error) {
    await logImport(viewer, {
      providerId, method: input.method ?? 'file', fileName: input.fileName, fileBytes: input.fileBytes, rawSha256, status: 'failed', errorCode: errorCodeOf(error),
      errorMessage: error instanceof Error ? error.message : String(error), durationMs: Date.now() - started,
    }).catch((logError) => console.error('Expert reference import log error:', logError));
    throw error;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Importing

export type ImportInput = {
  providerId?: string;
  method?: ImportMethod;
  fileName: string;
  text: string;
  fileBytes: number;
  importId?: number | null;
  datasetKey?: string | null;
  trackId: number;
  carId: number;
  simulator?: string;
  expertDriverName: string;
  lapTimeMs?: number | null;
  sourceUrl?: string | null;
  conditions?: unknown;
  visibility?: 'private' | 'admins';
  permissionNotes?: string | null;
  redistribution?: 'notAuthorized' | 'authorized' | 'unknown';
  notes?: string | null;
  requestedSamples?: number | null;
  // iRacing's car and track IDs VRS gave with the lap (iracingIdRules.ts): the car and track picked are remembered
  // for them, so the next import of the same car or track starts with them
  iracingCarId?: number | null;
  iracingTrackId?: number | null;
  // The lap's setup, when VRS gave it (vrsLaps.ts' setupFromVrs): checked here by cleanSetup, unknown until then
  setup?: unknown;
};

export type ReferenceSetup = { name: string; sha1: string | null; values: string };

// A setup from the form: a file name, its SHA-1 when known, and iRacing's CarSetup values with at least one value;
// anything else is no setup (the lap still imports)
export function cleanSetup(value: unknown): ReferenceSetup | null {
  if (!value || typeof value !== 'object') return null;
  const { name, sha1, values } = value as Record<string, unknown>;
  const fileName = cleanText(name, 200);
  if (!fileName || !isCarSetupYaml(values) || !parseCarSetupYaml(values).parameters.length) return null;
  return { name: fileName, sha1: typeof sha1 === 'string' && /^[0-9a-f]{40}$/.test(sha1) ? sha1 : null, values };
}

const cleanText = (value: unknown, max: number) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null);

const lapTimeEstimate = (ref: NormalizedReference) => ({
  lapTimeEstimateMs: ref.lapTime.seconds !== null ? Math.round(ref.lapTime.seconds * 1000) : null,
  lapTimeEstimateSource: ref.lapTime.source,
});

function typedConditionColumns(c: ReferenceConditions) {
  const num = (v: unknown) => (typeof v === 'number' ? v : null);
  const str = (v: unknown) => (typeof v === 'string' ? v : null);
  return {
    surface: str(conditionValue(c, 'surface')),
    airTempC: num(conditionValue(c, 'airTempC')),
    trackTempC: num(conditionValue(c, 'trackTempC')),
    sky: str(conditionValue(c, 'sky')),
    sessionType: str(conditionValue(c, 'sessionType')),
    setupType: str(conditionValue(c, 'setupType')),
    tireCompound: str(conditionValue(c, 'tireCompound')),
  };
}

// The files a reference keeps, from a prepared import. The CSV only for a full lap with time (else null)
function referenceFiles(p: Prepared, rawText: string, conditions: ReferenceConditions, lapCsvError: { code: string | null }) {
  let csv: string | null = null;
  try {
    csv = referenceLapCsv(p.ref);
  } catch (error) {
    if (!(error instanceof LapCsvError)) throw error;
    lapCsvError.code = error.code;
  }
  const files: Partial<Record<ObjectKind, string>> = {
    raw: rawText,
    decoded: p.file.decodedJson ?? p.dataset.sourceJson,
    normalized: JSON.stringify({ reference: p.ref, provenance: p.provider.provenance(p.file, p.dataset, p.ref) }),
    conditions: JSON.stringify({ fields: conditions, providerMetadata: p.dataset.metadata }),
    validation: JSON.stringify(p.validation),
  };
  if (csv) files.csv = csv;
  return files;
}

export async function importReference(viewer: Viewer, input: ImportInput): Promise<{ id: string; importId: number; validation: ValidationResult; csvError: string | null }> {
  requireAdmin(viewer);
  await ensureExpertReferenceSchema();
  const started = Date.now();
  const providerId = input.providerId ?? VRS_PROVIDER_ID;
  const rawSha256 = sha256Hex(Buffer.from(input.text));
  const base = { providerId, method: input.method ?? 'file', fileName: input.fileName, fileBytes: input.fileBytes, rawSha256, requestedSamples: input.requestedSamples };
  // An import that fails is recorded with why: on the preview's row when there was one, else a new row
  const finish = async (fields: Record<string, unknown>) => {
    if (input.importId) {
      const updated = await query<{ id: string }>(
        `UPDATE racingcoach."ExpertReferenceImports"
         SET status = $3, reference_id = $4, error_code = $5, error_message = $6, duration_ms = $7, diagnostics = diagnostics || $8::jsonb, completed_at = now()
         WHERE id = $1 AND owner_user_id = $2 AND status = 'previewed' RETURNING id`,
        [input.importId, viewer.id, fields.status, fields.referenceId ?? null, fields.errorCode ?? null,
          typeof fields.errorMessage === 'string' ? fields.errorMessage.slice(0, 1000) : null, Date.now() - started, JSON.stringify(fields.diagnostics ?? {})]
      );
      if (updated.length) return input.importId;
    }
    return logImport(viewer, { ...base, ...fields, durationMs: Date.now() - started });
  };

  try {
    const name = cleanText(input.expertDriverName, 120);
    if (!name) throw new ReferenceError('invalidInput', 'The expert driver’s name is required', { field: 'expertDriverName' });
    if (!Number.isInteger(input.trackId) || input.trackId <= 0) throw new ReferenceError('trackRequired', 'Pick the track');
    if (!Number.isInteger(input.carId) || input.carId <= 0) throw new ReferenceError('carRequired', 'Pick the car');
    const simulator = input.simulator ?? 'iracing';
    if (!SIMULATORS.some((s) => s.id === simulator)) throw new ReferenceError('invalidInput', 'Unknown simulator', { field: 'simulator' });
    const lapTimeMs = input.lapTimeMs == null ? null : Math.round(input.lapTimeMs);
    if (lapTimeMs !== null && !(lapTimeMs > 1000 && lapTimeMs < 3_600_000)) throw new ReferenceError('invalidInput', 'Lap time out of range', { field: 'lapTimeMs' });
    let sourceUrl: string | null = null;
    let sourceIdentifiers: Record<string, unknown> = {};
    if (input.sourceUrl?.trim()) {
      const parsed = parseVrsUrl(input.sourceUrl);
      if (!parsed.ok) throw new ReferenceError('invalidInput', 'Not a VRS URL', { field: 'sourceUrl', reason: parsed.reason });
      sourceUrl = parsed.normalized;
      sourceIdentifiers = { route: parsed.route, tokens: parsed.tokens, params: parsed.params, mapped: false };
    }
    if (simulator === 'iracing' && (input.iracingCarId || input.iracingTrackId)) {
      sourceIdentifiers = { ...sourceIdentifiers, iracingCarId: input.iracingCarId ?? null, iracingTrackId: input.iracingTrackId ?? null };
    }
    const { conditions, problems } = parseConditions(input.conditions ?? {});
    if (problems.length) throw new ReferenceError('invalidInput', 'Some conditions are invalid', { conditions: problems satisfies ConditionProblem[] });

    const [car] = await query<{ id: number; car_name: string }>('SELECT id, car_name FROM racingcoach."Cars" WHERE id = $1', [input.carId]);
    if (!car) throw new ReferenceError('carRequired', 'No such car');
    const p = await prepare(providerId, input.fileName, input.text, { datasetKey: input.datasetKey, trackId: input.trackId });
    if (!p.track) throw new ReferenceError('trackRequired', 'No such track');
    if (p.validation.checks.some((c) => c.id === 'requiredChannels' && c.level === 'fail')) {
      throw new ReferenceError('invalidReference', 'The lap is missing required channels', { validation: p.validation });
    }
    const existing = await query<{ id: string }>('SELECT id FROM racingcoach."ExpertReferenceLaps" WHERE owner_user_id = $1 AND content_hash = $2', [viewer.id, p.contentHash]);
    if (existing.length) throw new ReferenceError('duplicate', 'This lap is already in your library', { existingId: existing[0].id });

    const store = referenceStore();
    if (!store) throw new ReferenceStorageNotConfiguredError();
    const id = randomUUID();
    const csvError = { code: null as string | null };
    const files = referenceFiles(p, input.text, conditions, csvError);
    let stored: StoredObject[];
    try {
      stored = await putReferenceObjects(store, viewer.id, id, files);
    } catch (error) {
      throw new ReferenceError('storageFailed', error instanceof Error ? error.message : String(error));
    }
    const keyOf = (kind: ObjectKind) => stored.find((o) => o.kind === kind)?.key ?? null;
    const summary = summarize(p.ref, EXPECTED_CANONICAL);
    const lapTime = lapTimeMs ?? (p.ref.lapTime.seconds !== null ? Math.round(p.ref.lapTime.seconds * 1000) : null);
    const typed = typedConditionColumns(conditions);
    const thumbnail = lineSeries(p.ref, 120);
    const setup = cleanSetup(input.setup);

    let importId: number | null = null;
    try {
      await transaction(async (client) => {
        await client.query(
          `INSERT INTO racingcoach."ExpertReferenceLaps" (id, owner_user_id, provider_id, simulator, car_id, car_name, track_id, track_name, track_key,
             track_category, expert_driver_name, source_url, source_identifiers, dataset_key, lap_time_ms, lap_time_source, track_length_m,
             lap_distance_m, full_lap, sample_count, spatial_resolution_m, channel_count, available_channels, missing_channels, position_source,
             line_thumbnail, summary, storage_provider, storage_bucket, raw_key, decoded_key, normalized_key, csv_key, conditions_key, validation_key,
             raw_bytes, stored_bytes, raw_sha256, content_hash, decoder_version, provenance, validation_status, validation, validated_at,
             visibility, permission_notes, redistribution, surface, air_temp_c, track_temp_c, sky, session_type, setup_type, tire_compound, notes)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27,
             $28, $29, $30, $31, $32, $33, $34, $35, $36, $37, $38, $39, $40, $41, $42, $43, now(), $44, $45, $46, $47, $48, $49, $50, $51, $52, $53, $54)`,
          [
            id, viewer.id, providerId, simulator, car.id, car.car_name, p.track!.id, p.track!.track_name, p.track!.track_key, p.track!.track_category,
            name, sourceUrl, JSON.stringify(sourceIdentifiers), p.dataset.key, lapTime,
            lapTimeMs !== null ? 'manual' : p.ref.lapTime.source, p.ref.coverage.trackLengthM, p.ref.coverage.lapDistanceM, p.ref.coverage.fullLap,
            p.ref.sampleCount, p.ref.resolution.averageSpacingM, summary.availableChannels.length, summary.availableChannels, summary.missingChannels,
            p.ref.positions.source, thumbnail ? JSON.stringify(thumbnail) : null,
            JSON.stringify({ ...summary, coachingChannels: coachingChannels(p.ref), sampleBasis: p.ref.sampleBasis, resolution: p.ref.resolution, csvError: csvError.code, ...lapTimeEstimate(p.ref) }),
            store.provider, store.bucket, keyOf('raw'), keyOf('decoded'), keyOf('normalized'), keyOf('csv'), keyOf('conditions'), keyOf('validation'),
            input.fileBytes, stored.reduce((sum, o) => sum + o.bytes, 0), rawSha256, p.contentHash, p.provider.decoderVersion,
            JSON.stringify(p.provider.provenance(p.file, p.dataset, p.ref)), p.validation.status, JSON.stringify(p.validation),
            input.visibility === 'admins' ? 'admins' : 'private', cleanText(input.permissionNotes, 2000),
            ['authorized', 'unknown'].includes(input.redistribution ?? '') ? input.redistribution : 'notAuthorized',
            typed.surface, typed.airTempC, typed.trackTempC, typed.sky, typed.sessionType, typed.setupType, typed.tireCompound, cleanText(input.notes, 4000),
          ]
        );
        await client.query(
          `INSERT INTO racingcoach."ExpertReferenceConditions" (reference_id, fields, provider_metadata, updated_by, setup_name, setup_sha1, setup_values)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [id, JSON.stringify(conditions), JSON.stringify(p.dataset.metadata), viewer.id, setup?.name ?? null, setup?.sha1 ?? null, setup?.values ?? null]
        );
        if (store.provider === STORAGE_PROVIDERS.r2) {
          await client.query(`DELETE FROM racingcoach."TelemetryObjectCleanup" WHERE storage_bucket = $1 AND storage_key = ANY($2) AND reason = 'pending'`, [
            store.bucket,
            stored.map((o) => o.key),
          ]);
        }
      });
    } catch (error) {
      // No row names them: delete them now (the pending entries would anyway)
      await deleteObjects(store, stored.map((o) => o.key));
      throw new ReferenceError('databaseFailed', error instanceof Error ? error.message : String(error));
    }
    if (simulator === 'iracing') {
      await Promise.all([
        input.iracingCarId ? recordSiteId('car', input.iracingCarId, car.id) : null,
        input.iracingTrackId ? recordSiteId('track', input.iracingTrackId, p.track!.id) : null,
      ]).catch((error) => console.error('iRacing ID mapping save error:', error));
    }
    importId = await finish({
      status: 'imported', referenceId: id, format: p.file.format, decoderVersion: p.provider.decoderVersion,
      returnedSamples: p.dataset.sampleCount, datasetsFound: p.file.datasetsFound, distinctDatasets: p.file.datasets.length,
      diagnostics: diagnosticsOf(p, { simulator, storage: store.provider, storedBytes: stored.reduce((s, o) => s + o.bytes, 0), objects: stored.length, csvError: csvError.code }),
    }).catch((error) => {
      console.error('Expert reference import log error:', error);
      return 0;
    });
    return { id, importId, validation: p.validation, csvError: csvError.code };
  } catch (error) {
    const reason = error instanceof ReferenceStorageNotConfiguredError ? new ReferenceError('storageNotConfigured', error.message) : error;
    await finish({
      status: reason instanceof ReferenceError && reason.code === 'duplicate' ? 'duplicate' : 'failed',
      errorCode: errorCodeOf(reason),
      errorMessage: reason instanceof Error ? reason.message : String(reason),
      referenceId: reason instanceof ReferenceError && reason.code === 'duplicate' ? reason.details.existingId : null,
    }).catch((logError) => console.error('Expert reference import log error:', logError));
    throw reason;
  }
}

// A preview the user decided not to import
export async function cancelImport(viewer: Viewer, importId: number): Promise<boolean> {
  requireAdmin(viewer);
  await ensureExpertReferenceSchema();
  const rows = await query(
    `UPDATE racingcoach."ExpertReferenceImports" SET status = 'cancelled', completed_at = now()
     WHERE id = $1 AND owner_user_id = $2 AND status = 'previewed' RETURNING id`,
    [importId, viewer.id]
  );
  return rows.length > 0;
}

// ---------------------------------------------------------------------------------------------------------------
// Reading the library

// Who may see a row: its owner, or any Admin once it's shared with Admins ($1 the viewer)
const VISIBLE = `(r.owner_user_id = $1 OR r.visibility = 'admins')`;

type ReferenceRow = {
  id: string;
  owner_user_id: number;
  owner_name: string | null;
  provider_id: string;
  simulator: string;
  car_id: number | null;
  car_name: string;
  track_id: number | null;
  track_name: string;
  track_key: string | null;
  track_category: string | null;
  expert_driver_name: string;
  source_url: string | null;
  source_identifiers: Record<string, unknown>;
  dataset_key: string;
  lap_time_ms: number | null;
  lap_time_source: string;
  track_length_m: number | null;
  lap_distance_m: number | null;
  full_lap: boolean | null;
  sample_count: number;
  spatial_resolution_m: number | null;
  channel_count: number;
  available_channels: string[];
  missing_channels: string[];
  position_source: string;
  line_thumbnail: unknown;
  summary: Record<string, unknown>;
  storage_provider: string;
  storage_bucket: string;
  raw_bytes: number;
  stored_bytes: number;
  content_hash: string;
  decoder_version: string;
  provenance: Record<string, unknown>;
  validation_status: string;
  validation: ValidationResult;
  validated_at: Date | null;
  visibility: string;
  permission_scope: string;
  permission_notes: string | null;
  redistribution: string;
  surface: string | null;
  air_temp_c: number | null;
  track_temp_c: number | null;
  sky: string | null;
  session_type: string | null;
  setup_type: string | null;
  tire_compound: string | null;
  notes: string | null;
  is_preferred: boolean;
  is_archived: boolean;
  is_public: boolean;
  imported_at: Date;
  updated_at: Date;
  fields: ReferenceConditions | null;
  setup_name: string | null;
  has_csv: boolean;
} & Record<`${ObjectKind}_key`, string | null>;

const SELECT_REFERENCE = `
  SELECT r.*, (r.csv_key IS NOT NULL) AS has_csv, c.fields, c.setup_name, u.user_name AS owner_name
  FROM racingcoach."ExpertReferenceLaps" r
  LEFT JOIN racingcoach."ExpertReferenceConditions" c ON c.reference_id = r.id
  LEFT JOIN racingcoach."Users" u ON u.id = r.owner_user_id`;

function referenceView(r: ReferenceRow, viewer: Viewer) {
  return {
    id: r.id,
    isOwner: r.owner_user_id === viewer.id,
    ownerName: r.owner_name,
    providerId: r.provider_id,
    simulator: r.simulator,
    carId: r.car_id,
    carName: r.car_name,
    trackId: r.track_id,
    trackName: r.track_name,
    trackKey: r.track_key,
    trackCategory: r.track_category,
    expertDriverName: r.expert_driver_name,
    sourceUrl: r.source_url,
    sourceIdentifiers: r.source_identifiers,
    datasetKey: r.dataset_key,
    lapTimeMs: r.lap_time_ms,
    lapTimeSource: r.lap_time_source,
    trackLengthM: r.track_length_m,
    lapDistanceM: r.lap_distance_m,
    fullLap: r.full_lap,
    sampleCount: r.sample_count,
    spatialResolutionM: r.spatial_resolution_m,
    channelCount: r.channel_count,
    availableChannels: r.available_channels,
    missingChannels: r.missing_channels,
    positionSource: r.position_source,
    lineThumbnail: r.line_thumbnail,
    summary: r.summary,
    storageProvider: r.storage_provider,
    rawBytes: r.raw_bytes,
    storedBytes: r.stored_bytes,
    contentHash: r.content_hash,
    decoderVersion: r.decoder_version,
    provenance: r.provenance,
    validationStatus: r.validation_status,
    validation: r.validation,
    validatedAt: r.validated_at?.toISOString() ?? null,
    visibility: r.visibility,
    permissionScope: r.permission_scope,
    permissionNotes: r.permission_notes,
    redistribution: r.redistribution,
    surface: r.surface,
    airTempC: r.air_temp_c,
    trackTempC: r.track_temp_c,
    sky: r.sky,
    sessionType: r.session_type,
    setupType: r.setup_type,
    // The lap's setup file's name, when its provider gave the setup (its values: referenceAnalysis)
    setupName: r.setup_name,
    tireCompound: r.tire_compound,
    notes: r.notes,
    isPreferred: r.is_preferred,
    isArchived: r.is_archived,
    isPublic: r.is_public,
    importedAt: r.imported_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
    conditions: r.fields ?? {},
    hasTargetLapCsv: r.has_csv,
    // The 60 Hz CSV's file name (lapCsv.ts' referenceLapFileName), which Lap Compare's lap reader needs; null without
    // a CSV or a lap time, when the reader works the time out from the CSV itself
    lapFileName:
      r.has_csv && r.lap_time_ms
        ? referenceLapFileName({ driver: r.expert_driver_name, car: r.car_name ?? '', track: r.track_name ?? '', lapSeconds: r.lap_time_ms / 1000, id: r.id })
        : null,
  };
}
export type ReferenceView = ReturnType<typeof referenceView>;

const PUBLIC_LAP = `r.is_public AND NOT r.is_archived AND r.redistribution = 'authorized'
  AND r.csv_key IS NOT NULL AND r.validation_status <> 'invalid'`;

// setupFixed: the reference's setup type is Fixed (else shown as Open, VRS's own setups)
export type PublishedLap = { id: string; simulator: string; car: string; track: string; lapTimeMs: number | null; setupFixed: boolean };

export async function listPublishedLaps() {
  await ensureExpertReferenceSchema();
  return query<PublishedLap>(`SELECT r.id, r.simulator, r.car_name AS car, r.track_name AS track, r.lap_time_ms AS "lapTimeMs",
    COALESCE(r.setup_type = 'fixed', false) AS "setupFixed"
    FROM racingcoach."ExpertReferenceLaps" r WHERE ${PUBLIC_LAP} ORDER BY r.lap_time_ms, r.id`);
}

export async function setPublishedLapAsTarget(userId: number, id: string) {
  await ensureExpertReferenceSchema();
  const [row] = await query<Omit<PublishedLap, 'setupFixed'> & { csv_key: string; storage_bucket: string; fields: ReferenceConditions | null }>(
    `SELECT r.id, r.simulator, r.car_name AS car, r.track_name AS track, r.lap_time_ms AS "lapTimeMs", r.csv_key, r.storage_bucket, c.fields
     FROM racingcoach."ExpertReferenceLaps" r LEFT JOIN racingcoach."ExpertReferenceConditions" c ON c.reference_id = r.id
     WHERE r.id = $1 AND ${PUBLIC_LAP}`, [id]
  );
  if (!row) return null;
  const store = referenceStore();
  if (!store || store.bucket !== row.storage_bucket) throw new ReferenceError('storageNotConfigured', 'Reference storage unavailable');
  const csv = await readObject(store, 'csv', row.csv_key);
  if (!csv) return null;
  const lapSeconds = row.lapTimeMs ? row.lapTimeMs / 1000 : (csv.split('\n').length - 2) / 60;
  const fileName = referenceLapFileName({ driver: 'Expert', car: row.car, track: row.track, lapSeconds, id });
  return setTargetLap(userId, fileName, csv, weatherFromReferenceConditions(row.fields), row.simulator);
}

export async function listReferences(viewer: Viewer): Promise<ReferenceView[]> {
  requireAdmin(viewer);
  await ensureExpertReferenceSchema();
  const rows = await query<ReferenceRow>(`${SELECT_REFERENCE} WHERE ${VISIBLE} ORDER BY r.imported_at DESC LIMIT 2000`, [viewer.id]);
  return rows.map((r) => referenceView(r, viewer));
}

async function readVisible(viewer: Viewer, id: string): Promise<ReferenceRow> {
  requireAdmin(viewer);
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new ReferenceError('notFound', 'No such reference');
  await ensureExpertReferenceSchema();
  const [row] = await query<ReferenceRow>(`${SELECT_REFERENCE} WHERE r.id = $2 AND ${VISIBLE}`, [viewer.id, id]);
  if (!row) throw new ReferenceError('notFound', 'No such reference');
  return row;
}

async function readOwned(viewer: Viewer, id: string): Promise<ReferenceRow> {
  const row = await readVisible(viewer, id);
  // Someone else's shared reference: theirs to change. Not found rather than forbidden would hide that it exists,
  // but the viewer can already see it
  if (row.owner_user_id !== viewer.id) throw new ReferenceError('forbidden', 'Only the reference’s owner can change it');
  return row;
}

export async function getReference(viewer: Viewer, id: string): Promise<ReferenceView> {
  return referenceView(await readVisible(viewer, id), viewer);
}

// Coaching references (Visual Coaching, docs/visual-coaching.md's Membership levels): read only, for lessons. An
// Admin sees what the Library shows them; anyone else (Gold members) only laps an owner published with redistribution
// authorized (PUBLIC_LAP, the same rule as Expert Laps' Set Target). Never the Library itself, its imports or edits
const coachingWhere = (viewer: Viewer) => (isAdmin(viewer.role) ? VISIBLE : `(${PUBLIC_LAP} AND $1::int IS NOT NULL)`);

export async function listCoachingReferences(viewer: Viewer): Promise<ReferenceView[]> {
  await ensureExpertReferenceSchema();
  const rows = await query<ReferenceRow>(`${SELECT_REFERENCE} WHERE ${coachingWhere(viewer)} ORDER BY r.imported_at DESC LIMIT 2000`, [viewer.id]);
  return rows.map((r) => referenceView(r, viewer));
}

async function readCoachingRow(viewer: Viewer, id: string): Promise<ReferenceRow> {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new ReferenceError('notFound', 'No such reference');
  await ensureExpertReferenceSchema();
  const [row] = await query<ReferenceRow>(`${SELECT_REFERENCE} WHERE r.id = $2 AND ${coachingWhere(viewer)}`, [viewer.id, id]);
  if (!row) throw new ReferenceError('notFound', 'No such reference');
  return row;
}

export async function getCoachingReference(viewer: Viewer, id: string): Promise<ReferenceView> {
  return referenceView(await readCoachingRow(viewer, id), viewer);
}

// The 60 Hz CSV only, read again through coachingWhere every time
export async function readCoachingReferenceCsv(viewer: Viewer, id: string): Promise<string> {
  const row = await readCoachingRow(viewer, id);
  if (!row.csv_key) throw new ReferenceError('notFound', 'This reference has no csv file');
  const store = referenceStore();
  if (!store || store.bucket !== row.storage_bucket) throw new ReferenceError('storageNotConfigured', 'The store holding this reference is not configured here');
  let content: string | null;
  try {
    content = await readObject(store, 'csv', row.csv_key);
  } catch (error) {
    throw new ReferenceError('storageFailed', error instanceof Error ? error.message : String(error));
  }
  if (content === null) throw new ReferenceError('notFound', 'The csv file is missing from storage');
  return content;
}

export async function readReferenceFile(viewer: Viewer, id: string, kind: ObjectKind): Promise<{ content: string; row: ReferenceView }> {
  const row = await readVisible(viewer, id);
  const key = row[`${kind}_key`];
  if (!key) throw new ReferenceError('notFound', `This reference has no ${kind} file`);
  const store = referenceStore();
  if (!store || store.bucket !== row.storage_bucket) throw new ReferenceError('storageNotConfigured', 'The store holding this reference is not configured here');
  let content: string | null;
  try {
    content = await readObject(store, kind, key);
  } catch (error) {
    throw new ReferenceError('storageFailed', error instanceof Error ? error.message : String(error));
  }
  if (content === null) throw new ReferenceError('notFound', `The ${kind} file is missing from storage`);
  return { content, row: referenceView(row, viewer) };
}

// The reference's setup as the Setups page reads one (setupYaml.ts), for the Analysis tab; the caller has checked the
// viewer may see the reference
async function readReferenceSetup(id: string) {
  const [row] = await query<{ setup_name: string | null; setup_sha1: string | null; setup_values: string | null }>(
    'SELECT setup_name, setup_sha1, setup_values FROM racingcoach."ExpertReferenceConditions" WHERE reference_id = $1',
    [id]
  );
  if (!row?.setup_name || !row.setup_values) return null;
  const parsed = parseCarSetupYaml(row.setup_values);
  return {
    name: row.setup_name,
    sha1: row.setup_sha1,
    parameters: parsed.parameters.map(({ path, section, group, key, raw, kind, inCar }) => ({ path, section, group, key, raw, kind, inCar })),
  };
}
export type ReferenceSetupView = NonNullable<Awaited<ReturnType<typeof readReferenceSetup>>>;

// The normalized telemetry for the Analysis tab: the summary, braking zones and chart series (not the stored file
// whole, so the page gets drawing points rather than every channel's every sample)
export async function referenceAnalysis(viewer: Viewer, id: string) {
  const { content, row } = await readReferenceFile(viewer, id, 'normalized');
  const { reference } = JSON.parse(content) as { reference: NormalizedReference };
  const charted = ['Speed', 'Brake', 'Throttle', 'SteeringWheelAngle', 'Gear', 'YawRate', 'CarBalance', 'FrontAxleSlip', 'RearAxleSlip', 'TireSlipLF', 'TireSlipRF', 'TireSlipLR', 'TireSlipRR'];
  return {
    reference: row,
    summary: summarize(reference, EXPECTED_CANONICAL),
    zones: brakingZones(reference),
    chart: chartSeries(reference, charted, 2400),
    line: lineSeries(reference, 1000),
    resolution: reference.resolution,
    setup: await readReferenceSetup(row.id),
    channels: Object.values(reference.channels).map((c) => ({ canonical: c.canonical, providerChannel: c.providerChannel, unit: c.unit, kind: c.kind, validation: c.validation })),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Changing a reference (its owner only)

export type ReferencePatch = {
  expertDriverName?: string;
  carId?: number;
  simulator?: string;
  lapTimeMs?: number | null;
  sourceUrl?: string | null;
  conditions?: unknown;
  visibility?: 'private' | 'admins';
  permissionNotes?: string | null;
  redistribution?: 'notAuthorized' | 'authorized' | 'unknown';
  notes?: string | null;
  isArchived?: boolean;
  isPublic?: boolean;
  isPreferred?: boolean;
};

export async function updateReference(viewer: Viewer, id: string, patch: ReferencePatch): Promise<ReferenceView> {
  const row = await readOwned(viewer, id);
  const sets: string[] = [];
  const values: unknown[] = [id, viewer.id];
  const set = (column: string, value: unknown) => {
    values.push(value);
    sets.push(`${column} = $${values.length}`);
  };
  if (patch.expertDriverName !== undefined) {
    const name = cleanText(patch.expertDriverName, 120);
    if (!name) throw new ReferenceError('invalidInput', 'The expert driver’s name is required', { field: 'expertDriverName' });
    set('expert_driver_name', name);
  }
  if (patch.carId !== undefined) {
    const [car] = await query<{ id: number; car_name: string }>('SELECT id, car_name FROM racingcoach."Cars" WHERE id = $1', [patch.carId]);
    if (!car) throw new ReferenceError('carRequired', 'No such car');
    set('car_id', car.id);
    set('car_name', car.car_name);
  }
  if (patch.simulator !== undefined) {
    if (!SIMULATORS.some((s) => s.id === patch.simulator)) throw new ReferenceError('invalidInput', 'Unknown simulator', { field: 'simulator' });
    set('simulator', patch.simulator);
  }
  if (patch.lapTimeMs !== undefined) {
    if (patch.lapTimeMs === null) {
      // Back to the time channel's estimate
      const estimate = row.summary.lapTimeEstimateMs;
      set('lap_time_ms', typeof estimate === 'number' ? estimate : null);
      set('lap_time_source', typeof estimate === 'number' ? row.summary.lapTimeEstimateSource ?? 'none' : 'none');
    } else if (!(patch.lapTimeMs > 1000 && patch.lapTimeMs < 3_600_000)) throw new ReferenceError('invalidInput', 'Lap time out of range', { field: 'lapTimeMs' });
    else {
      set('lap_time_ms', Math.round(patch.lapTimeMs));
      set('lap_time_source', 'manual');
    }
  }
  if (patch.sourceUrl !== undefined) {
    if (patch.sourceUrl === null || !patch.sourceUrl.trim()) {
      set('source_url', null);
      set('source_identifiers', '{}');
    } else {
      const parsed = parseVrsUrl(patch.sourceUrl);
      if (!parsed.ok) throw new ReferenceError('invalidInput', 'Not a VRS URL', { field: 'sourceUrl', reason: parsed.reason });
      set('source_url', parsed.normalized);
      set('source_identifiers', JSON.stringify({ route: parsed.route, tokens: parsed.tokens, params: parsed.params, mapped: false }));
    }
  }
  if (patch.visibility !== undefined) set('visibility', patch.visibility === 'admins' ? 'admins' : 'private');
  if (patch.permissionNotes !== undefined) set('permission_notes', cleanText(patch.permissionNotes, 2000));
  if (patch.redistribution !== undefined) set('redistribution', ['authorized', 'unknown'].includes(patch.redistribution) ? patch.redistribution : 'notAuthorized');
  if (patch.notes !== undefined) set('notes', cleanText(patch.notes, 4000));
  if (patch.isPublic !== undefined && typeof patch.isPublic !== 'boolean') throw new ReferenceError('invalidInput', 'Invalid publication status');
  const authorized = (patch.redistribution ?? row.redistribution) === 'authorized';
  if (patch.isPublic && (!authorized || row.is_archived || patch.isArchived || !row.has_csv || row.validation_status === 'invalid')) {
    throw new ReferenceError('invalidInput', 'Only authorized, active full laps can be published');
  }
  if (patch.isPublic !== undefined || patch.isArchived || (patch.redistribution !== undefined && !authorized)) {
    set('is_public', patch.isPublic === true);
  }
  if (patch.isArchived !== undefined) {
    set('is_archived', !!patch.isArchived);
    if (patch.isArchived) set('is_preferred', false);
  }
  let conditions: ReferenceConditions | null = null;
  if (patch.conditions !== undefined) {
    const parsed = parseConditions(patch.conditions);
    if (parsed.problems.length) throw new ReferenceError('invalidInput', 'Some conditions are invalid', { conditions: parsed.problems });
    conditions = parsed.conditions;
    const typed = typedConditionColumns(conditions);
    set('surface', typed.surface);
    set('air_temp_c', typed.airTempC);
    set('track_temp_c', typed.trackTempC);
    set('sky', typed.sky);
    set('session_type', typed.sessionType);
    set('setup_type', typed.setupType);
    set('tire_compound', typed.tireCompound);
  }
  try {
    await transaction(async (client) => {
      if (patch.isPreferred !== undefined && !patch.isArchived && !row.is_archived) {
        if (patch.isPreferred) {
          // The one preferred reference for its car, layout and surface: any other gives way
          await client.query(
            `UPDATE racingcoach."ExpertReferenceLaps" SET is_preferred = false, updated_at = now()
             WHERE owner_user_id = $1 AND id <> $2 AND is_preferred AND simulator = $3 AND car_id IS NOT DISTINCT FROM $4
               AND track_id IS NOT DISTINCT FROM $5 AND COALESCE(surface, 'unknown') = COALESCE($6, 'unknown')`,
            [viewer.id, id, patch.simulator ?? row.simulator, patch.carId ?? row.car_id, row.track_id, conditions ? typedConditionColumns(conditions).surface : row.surface]
          );
        }
        set('is_preferred', !!patch.isPreferred);
      }
      if (sets.length) {
        await client.query(`UPDATE racingcoach."ExpertReferenceLaps" SET ${sets.join(', ')}, updated_at = now() WHERE id = $1 AND owner_user_id = $2`, values);
      }
      if (conditions) {
        await client.query(
          `INSERT INTO racingcoach."ExpertReferenceConditions" (reference_id, fields, updated_by, updated_at) VALUES ($1, $2, $3, now())
           ON CONFLICT (reference_id) DO UPDATE SET fields = EXCLUDED.fields, updated_by = EXCLUDED.updated_by, updated_at = now()`,
          [id, JSON.stringify(conditions), viewer.id]
        );
      }
    });
  } catch (error) {
    throw new ReferenceError('databaseFailed', error instanceof Error ? error.message : String(error));
  }
  return getReference(viewer, id);
}

export async function deleteReference(viewer: Viewer, id: string): Promise<void> {
  const row = await readOwned(viewer, id);
  // The trigger queues the bucket's objects in the same statement; then they're deleted at once where possible
  await query('DELETE FROM racingcoach."ExpertReferenceLaps" WHERE id = $1 AND owner_user_id = $2', [id, viewer.id]);
  const store = referenceStore();
  if (store && store.bucket === row.storage_bucket) {
    await deleteObjects(store, OBJECT_KINDS.map((kind) => row[`${kind}_key`]).filter((k): k is string => !!k));
  }
}

// Reads the stored raw file again with today's decoder and validator, and rewrites the derived files
export async function revalidateReference(viewer: Viewer, id: string): Promise<ReferenceView> {
  const row = await readOwned(viewer, id);
  const store = referenceStore();
  if (!store || store.bucket !== row.storage_bucket) throw new ReferenceError('storageNotConfigured', 'The store holding this reference is not configured here');
  const raw = await readObject(store, 'raw', row.raw_key!);
  if (raw === null) throw new ReferenceError('notFound', 'The raw file is missing from storage');
  const p = await prepare(row.provider_id, 'raw.txt', raw, { datasetKey: row.dataset_key, trackId: row.track_id });
  if (p.contentHash !== row.content_hash) console.warn(`Expert reference ${id}: content hash changed on revalidation`);
  const csvError = { code: null as string | null };
  const files = referenceFiles(p, raw, row.fields ?? {}, csvError);
  delete files.raw;
  delete files.decoded;
  let stored: StoredObject[];
  try {
    stored = await putReferenceObjects(store, row.owner_user_id, id, files);
  } catch (error) {
    throw new ReferenceError('storageFailed', error instanceof Error ? error.message : String(error));
  }
  const summary = summarize(p.ref, EXPECTED_CANONICAL);
  const thumbnail = lineSeries(p.ref, 120);
  await transaction(async (client) => {
    await client.query(
      `UPDATE racingcoach."ExpertReferenceLaps" SET validation_status = $3, validation = $4, validated_at = now(), decoder_version = $5,
         is_public = is_public AND $7::text IS NOT NULL AND $3 <> 'invalid',
         provenance = $6, csv_key = $7, available_channels = $8, missing_channels = $9, channel_count = $10, position_source = $11,
         line_thumbnail = $12, summary = $13, full_lap = $14, track_length_m = $15, lap_distance_m = $16, spatial_resolution_m = $17,
         lap_time_ms = CASE WHEN lap_time_source = 'manual' THEN lap_time_ms ELSE $18 END,
         lap_time_source = CASE WHEN lap_time_source = 'manual' THEN lap_time_source ELSE $19 END, updated_at = now()
       WHERE id = $1 AND owner_user_id = $2`,
      [
        id, viewer.id, p.validation.status, JSON.stringify(p.validation), p.provider.decoderVersion, JSON.stringify(p.provider.provenance(p.file, p.dataset, p.ref)),
        stored.find((o) => o.kind === 'csv')?.key ?? null, summary.availableChannels, summary.missingChannels, summary.availableChannels.length,
        p.ref.positions.source, thumbnail ? JSON.stringify(thumbnail) : null,
        JSON.stringify({ ...summary, coachingChannels: coachingChannels(p.ref), sampleBasis: p.ref.sampleBasis, resolution: p.ref.resolution, csvError: csvError.code, ...lapTimeEstimate(p.ref) }),
        p.ref.coverage.fullLap, p.ref.coverage.trackLengthM, p.ref.coverage.lapDistanceM, p.ref.resolution.averageSpacingM,
        p.ref.lapTime.seconds !== null ? Math.round(p.ref.lapTime.seconds * 1000) : null, p.ref.lapTime.source,
      ]
    );
    if (store.provider === STORAGE_PROVIDERS.r2) {
      await client.query(`DELETE FROM racingcoach."TelemetryObjectCleanup" WHERE storage_bucket = $1 AND storage_key = ANY($2) AND reason = 'pending'`, [
        store.bucket,
        stored.map((o) => o.key),
      ]);
    }
  });
  // A lap that's no longer full keeps no Target Lap CSV
  if (!files.csv && row.csv_key) await deleteObjects(store, [row.csv_key]);
  return getReference(viewer, id);
}

// Makes the reference the viewer's own Target Lap (targetLap.ts), so Lap Compare's Compare to Target, Debrief Coach,
// the overlays, brake beeps and Brake Practice use it. The viewer's earlier Target Lap is replaced.
export async function setReferenceAsTargetLap(viewer: Viewer, id: string): Promise<{ fileName: string }> {
  const { content, row } = await readReferenceFile(viewer, id, 'csv').catch((error) => {
    if (error instanceof ReferenceError && error.code === 'notFound') throw new ReferenceError('notFullLap', 'Only a full lap can be a Target Lap');
    throw error;
  });
  if (row.isArchived) throw new ReferenceError('invalidInput', 'Archived references can’t be used');
  if (row.validationStatus === 'invalid') throw new ReferenceError('invalidReference', 'Invalid references can’t be used');
  // Without a lap time, the CSV's own 60 Hz rows give it
  const fileName =
    row.lapFileName ??
    referenceLapFileName({ driver: row.expertDriverName, car: row.carName, track: row.trackName, lapSeconds: (content.split('\n').length - 2) / 60, id: row.id });
  // The reference's conditions go with it, for the Target Lap card (read after readReferenceFile's visibility check)
  const [conditions] = await query<{ fields: ReferenceConditions | null }>(
    `SELECT fields FROM racingcoach."ExpertReferenceConditions" WHERE reference_id = $1`,
    [id]
  );
  await setTargetLap(viewer.id, fileName, content, weatherFromReferenceConditions(conditions?.fields), row.simulator);
  return { fileName };
}

// ---------------------------------------------------------------------------------------------------------------
// Import history, providers, diagnostics

export async function listImports(viewer: Viewer, limit = 200) {
  requireAdmin(viewer);
  await ensureExpertReferenceSchema();
  const rows = await query<{
    id: string;
    provider_id: string;
    method: string;
    file_name: string | null;
    file_format: string | null;
    file_bytes: number | null;
    decoder_version: string;
    status: string;
    reference_id: string | null;
    requested_samples: number | null;
    returned_samples: number | null;
    datasets_found: number | null;
    distinct_datasets: number | null;
    diagnostics: Record<string, unknown>;
    error_code: string | null;
    error_message: string | null;
    duration_ms: number | null;
    created_at: Date;
    completed_at: Date | null;
  }>(
    `SELECT id, provider_id, method, file_name, file_format, file_bytes, decoder_version, status, reference_id, requested_samples, returned_samples,
            datasets_found, distinct_datasets, diagnostics, error_code, error_message, duration_ms, created_at, completed_at
     FROM racingcoach."ExpertReferenceImports" WHERE owner_user_id = $1 ORDER BY created_at DESC LIMIT $2`,
    [viewer.id, Math.min(Math.max(limit, 1), 500)]
  );
  return rows.map((r) => ({
    id: Number(r.id),
    providerId: r.provider_id,
    method: r.method,
    fileName: r.file_name,
    fileFormat: r.file_format,
    fileBytes: r.file_bytes,
    decoderVersion: r.decoder_version,
    status: r.status,
    referenceId: r.reference_id,
    requestedSamples: r.requested_samples,
    returnedSamples: r.returned_samples,
    datasetsFound: r.datasets_found,
    distinctDatasets: r.distinct_datasets,
    diagnostics: r.diagnostics,
    errorCode: r.error_code,
    errorMessage: r.error_message,
    durationMs: r.duration_ms,
    createdAt: r.created_at.toISOString(),
    completedAt: r.completed_at?.toISOString() ?? null,
  }));
}

export async function listProviders(viewer: Viewer) {
  requireAdmin(viewer);
  await ensureExpertReferenceSchema();
  const [providers, mappings] = await Promise.all([
    query<{ id: string; display_name: string; enabled: boolean; decoder_version: string; capabilities: Record<string, unknown>; import_methods: string[]; updated_at: Date }>(
      'SELECT id, display_name, enabled, decoder_version, capabilities, import_methods, updated_at FROM racingcoach."TelemetryProviders" ORDER BY id'
    ),
    query<{
      provider_id: string;
      provider_channel: string;
      canonical_channel: string;
      channel_group: string;
      kind: string;
      data_type: string;
      source_unit: string;
      normalized_unit: string;
      conversion: string;
      registry_validation: string;
      validation_status: string;
      description: string;
      evidence: string;
      simulators: string[];
      notes: string | null;
    }>('SELECT * FROM racingcoach."TelemetryChannelMappings" ORDER BY provider_id, channel_group, provider_channel'),
  ]);
  return providers.map((p) => ({
    id: p.id,
    displayName: p.display_name,
    enabled: p.enabled,
    decoderVersion: p.decoder_version,
    capabilities: p.capabilities,
    importMethods: p.import_methods,
    updatedAt: p.updated_at.toISOString(),
    channels: mappings
      .filter((m) => m.provider_id === p.id)
      .map((m) => ({
        providerChannel: m.provider_channel,
        canonical: m.canonical_channel,
        group: m.channel_group,
        kind: m.kind,
        dataType: m.data_type,
        sourceUnit: m.source_unit,
        normalizedUnit: m.normalized_unit,
        conversion: m.conversion,
        registryValidation: m.registry_validation,
        validation: m.validation_status,
        description: m.description,
        evidence: m.evidence,
        simulators: m.simulators,
        notes: m.notes,
      })),
  }));
}

export async function updateProvider(viewer: Viewer, providerId: string, patch: { enabled?: boolean; channel?: { providerChannel: string; validation?: string; notes?: string | null } }) {
  requireAdmin(viewer);
  await ensureExpertReferenceSchema();
  if (!providerById(providerId)) throw new ReferenceError('unknownProvider', 'Unknown provider');
  if (patch.enabled !== undefined) {
    await query('UPDATE racingcoach."TelemetryProviders" SET enabled = $2, updated_at = now(), updated_by = $3 WHERE id = $1', [providerId, !!patch.enabled, viewer.id]);
  }
  if (patch.channel) {
    const { providerChannel, validation, notes } = patch.channel;
    if (validation !== undefined && !['validated', 'observed', 'unverified'].includes(validation)) throw new ReferenceError('invalidInput', 'Unknown validation status');
    const rows = await query(
      `UPDATE racingcoach."TelemetryChannelMappings" SET validation_status = COALESCE($3, validation_status),
         notes = CASE WHEN $5 THEN $4 ELSE notes END, updated_at = now(), updated_by = $6
       WHERE provider_id = $1 AND provider_channel = $2 RETURNING provider_channel`,
      [providerId, providerChannel, validation ?? null, cleanText(notes, 2000), notes !== undefined, viewer.id]
    );
    if (!rows.length) throw new ReferenceError('notFound', 'No such channel');
  }
  return (await listProviders(viewer)).find((p) => p.id === providerId)!;
}

export async function readDiagnostics(viewer: Viewer) {
  requireAdmin(viewer);
  const store = referenceStore();
  let database: 'ok' | 'failed' = 'ok';
  let counts = { references: 0, imports: 0, failed: 0, storedBytes: 0 };
  try {
    await ensureExpertReferenceSchema();
    const [row] = await query<{ references: string; imports: string; failed: string; stored: string | null }>(
      `SELECT (SELECT count(*) FROM racingcoach."ExpertReferenceLaps" r WHERE ${VISIBLE}) AS references,
              (SELECT count(*) FROM racingcoach."ExpertReferenceImports" WHERE owner_user_id = $1) AS imports,
              (SELECT count(*) FROM racingcoach."ExpertReferenceImports" WHERE owner_user_id = $1 AND status = 'failed') AS failed,
              (SELECT sum(stored_bytes) FROM racingcoach."ExpertReferenceLaps" WHERE owner_user_id = $1) AS stored`,
      [viewer.id]
    );
    counts = { references: Number(row.references), imports: Number(row.imports), failed: Number(row.failed), storedBytes: Number(row.stored ?? 0) };
  } catch (error) {
    console.error('Expert reference diagnostics error:', error);
    database = 'failed';
  }
  return {
    decoders: Object.values(PROVIDERS).map((p) => ({ id: p.id, decoderVersion: p.decoderVersion })),
    storage: store ? { configured: true, provider: store.provider, bucket: store.provider === 'disk' ? 'local' : 'telemetry' } : { configured: false },
    database,
    counts,
    imports: database === 'ok' ? await listImports(viewer, 50) : [],
  };
}

// For the content hash of a dataset outside an import (tests)
export const datasetHash = (dataset: ProviderDataset) => sha256Hex(Buffer.from(dataset.canonical));
export { referenceObjectKey };
