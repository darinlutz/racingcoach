// The reference telemetry provider interface (docs/expert-references.md): what every provider of expert laps (VRS
// first; Garage 61, iRacing .ibt, MoTeC, plain CSV later) does, so coaching and analysis never depend on one
// provider's format. Pure.

import { CHANNEL_REGISTRY, type ChannelDefinition } from './channels.ts';
import { normalizeDataset, type NormalizeOptions, type NormalizedReference } from './normalize.ts';
import { validateReference, type ValidationResult } from './validation.ts';
import { detectFormat, parseVrsFile, VRS_DECODER_VERSION, VRS_PROVIDER_ID, type FileFormat, type ParsedProviderFile, type ProviderDataset } from './vrsProvider.ts';

export type ImportMethod = 'file' | 'url' | 'browserExtension';

export type ProviderCapabilities = {
  formats: FileFormat[];
  importMethods: ImportMethod[];
  // Which import methods work today (the rest are planned)
  availableMethods: ImportMethod[];
  conditionsMetadata: 'none' | 'partial' | 'full';
  positions: 'latLonOffsets' | 'localCoordinates' | 'none';
  multipleDatasets: boolean;
};

export type Provenance = {
  provider: string;
  decoderVersion: string;
  format: FileFormat;
  datasetKey: string;
  duplicateDatasetKeys: string[];
  rpcVersion: number | null;
  sampleBasis: NormalizedReference['sampleBasis'];
  resolutionOrigin: NormalizedReference['resolution']['origin'];
  positions: NormalizedReference['positions']['source'];
  lapTimeSource: NormalizedReference['lapTime']['source'];
  lapPctSource: NormalizedReference['lapPctSource'];
};

export interface ReferenceTelemetryProvider {
  id: string;
  decoderVersion: string;
  capabilities: ProviderCapabilities;
  channels: ChannelDefinition[];
  detectFormat(fileName: string, text: string): FileFormat | null;
  parse(fileName: string, text: string): ParsedProviderFile;
  // Session, weather and track metadata the file carries; VRS's telemetry responses carry none (docs: Phase 2)
  extractConditions(file: ParsedProviderFile, dataset: ProviderDataset): Record<string, never>;
  normalize(dataset: ProviderDataset, options: NormalizeOptions): NormalizedReference;
  validate(ref: NormalizedReference, dataset: ProviderDataset, file: ParsedProviderFile): ValidationResult;
  provenance(file: ParsedProviderFile, dataset: ProviderDataset, ref: NormalizedReference): Provenance;
}

export const vrsProvider: ReferenceTelemetryProvider = {
  id: VRS_PROVIDER_ID,
  decoderVersion: VRS_DECODER_VERSION,
  capabilities: {
    formats: ['gwtRpc', 'json', 'csv'],
    importMethods: ['file', 'url', 'browserExtension'],
    availableMethods: ['file', 'url'],
    conditionsMetadata: 'none',
    positions: 'latLonOffsets',
    multipleDatasets: true,
  },
  channels: CHANNEL_REGISTRY[VRS_PROVIDER_ID],
  detectFormat,
  parse: parseVrsFile,
  extractConditions: () => ({}),
  normalize: (dataset, options) => normalizeDataset(dataset, VRS_PROVIDER_ID, options),
  validate: (ref, dataset, file) => validateReference(ref, dataset, file),
  provenance: (file, dataset, ref) => ({
    provider: VRS_PROVIDER_ID,
    decoderVersion: VRS_DECODER_VERSION,
    format: file.format,
    datasetKey: dataset.key,
    duplicateDatasetKeys: dataset.duplicateKeys,
    rpcVersion: file.rpc?.version ?? null,
    sampleBasis: ref.sampleBasis,
    resolutionOrigin: ref.resolution.origin,
    positions: ref.positions.source,
    lapTimeSource: ref.lapTime.source,
    lapPctSource: ref.lapPctSource,
  }),
};

export const PROVIDERS: Record<string, ReferenceTelemetryProvider> = { [VRS_PROVIDER_ID]: vrsProvider };

export const providerById = (id: string): ReferenceTelemetryProvider | null => PROVIDERS[id] ?? null;

// --------------------------------------------------------------------------------------------------------------
// Resolution presets (requested sample counts for a provider that takes one: the browser-assisted import, Phase 3)

export const RESOLUTION_PRESETS = { overview: 10, standard: 5, detailed: 2, precision: 1, ultra: 0.5 } as const;
export type ResolutionPreset = keyof typeof RESOLUTION_PRESETS;
export const DEFAULT_RESOLUTION_PRESET: ResolutionPreset = 'precision';
// The sample count tested against VRS so far; requests are never raised past what the provider allows
export const TESTED_SAMPLE_COUNT = 4000;
export const MAX_REQUESTED_SAMPLES = 20_000;

export function requestedSampleCount(trackLengthMeters: number, preset: ResolutionPreset | { custom: number }): number | null {
  if (!(trackLengthMeters > 0)) return null;
  const count = typeof preset === 'object' ? Math.round(preset.custom) : Math.ceil(trackLengthMeters / RESOLUTION_PRESETS[preset]) + 1;
  return Number.isFinite(count) && count >= 2 ? Math.min(count, MAX_REQUESTED_SAMPLES) : null;
}
