// The Expert Reference channel registry (docs/expert-references.md): every channel a provider's telemetry may carry,
// what RacingCoach calls it, its units and how it's converted, and how sure we are of each. Pure: no imports, so the
// tests and the browser read it directly. The database's "TelemetryChannelMappings" is seeded from it (an Admin can
// change a mapping's validation status and notes there); conversions are only ever this file's code, never text from
// the database.
//
// Validation statuses:
//   validated   checked against independent evidence (named in `evidence`), safe for coaching
//   observed    consistent with every sample seen, but not checked against anything independent
//   unverified  meaning or units unknown: kept raw and shown, never used by coaching
//
// A channel missing from a lap is missing: never invented, never filled with zeros.

export type ChannelKind = 'continuous' | 'discrete' | 'boolean';
export type ValidationStatus = 'validated' | 'observed' | 'unverified';
export type ChannelGroup = 'core' | 'distance' | 'position' | 'vehicleDynamics' | 'auxiliary';
// How a provider's value becomes the normalized one
export type Conversion =
  | 'identity'
  // ft → m (VRS's offsetYds, which is feet despite its name)
  | 'feetToMeters'
  // degrees relative to the dataset's geoDataRefLat / geoDataRefLon → absolute degrees
  | 'latitudeOffset'
  | 'longitudeOffset';

export type ChannelDefinition = {
  provider: string;
  providerChannel: string;
  canonical: string;
  kind: ChannelKind;
  dataType: 'float' | 'integer' | 'boolean';
  sourceUnit: string;
  normalizedUnit: string;
  conversion: Conversion;
  validation: ValidationStatus;
  // How it was checked (validated) or what was seen (observed / unverified); English, for docs and diagnostics
  evidence: string;
  description: string;
  group: ChannelGroup;
  // Simulators whose laps the provider records this channel for
  simulators: string[];
  // Another channel carries the same measurement (offsetYds is offset in feet): kept raw, not normalized again
  duplicateOf?: string;
};

const VRS = 'vrs';
const IRACING = ['iracing'];

export const VRS_CHANNELS: ChannelDefinition[] = [
  {
    provider: VRS, providerChannel: 'Speed', canonical: 'Speed', kind: 'continuous', dataType: 'float',
    sourceUnit: 'm/s', normalizedUnit: 'm/s', conversion: 'identity', validation: 'validated', group: 'core', simulators: IRACING,
    evidence: 'The integral of Speed over time equals the offset distance travelled to within 0.1% (5,408 m vs 5,406 m, Watkins Glen Boot, 4,000 samples).',
    description: 'Vehicle speed',
  },
  {
    provider: VRS, providerChannel: 'Throttle', canonical: 'Throttle', kind: 'continuous', dataType: 'float',
    sourceUnit: 'ratio 0-1', normalizedUnit: 'ratio 0-1', conversion: 'identity', validation: 'observed', group: 'core', simulators: IRACING,
    evidence: 'Every sample lies in 0-1, with 1 held on straights.',
    description: 'Throttle pedal input',
  },
  {
    provider: VRS, providerChannel: 'Brake', canonical: 'Brake', kind: 'continuous', dataType: 'float',
    sourceUnit: 'ratio 0-1', normalizedUnit: 'ratio 0-1', conversion: 'identity', validation: 'observed', group: 'core', simulators: IRACING,
    evidence: 'Every sample lies in 0-1 apart from float noise around zero (e.g. -1.7e-9), which normalization clamps to 0.',
    description: 'Brake pedal input',
  },
  {
    provider: VRS, providerChannel: 'SteeringWheelAngle', canonical: 'SteeringWheelAngle', kind: 'continuous', dataType: 'float',
    sourceUnit: 'rad', normalizedUnit: 'rad', conversion: 'identity', validation: 'validated', group: 'core', simulators: IRACING,
    evidence: 'Its sign matches the turn of the x/y path (positive left, as iRacing) at 151 of 152 steered samples across two tracks; magnitudes (up to 2.5) are plausible wheel angles in radians.',
    description: 'Steering wheel angle, positive turning left',
  },
  {
    provider: VRS, providerChannel: 'gear', canonical: 'Gear', kind: 'discrete', dataType: 'integer',
    sourceUnit: 'gear', normalizedUnit: 'gear', conversion: 'identity', validation: 'observed', group: 'core', simulators: IRACING,
    evidence: 'Whole numbers 0-6, with 0 (neutral) for a sample during some shifts, as iRacing reports.',
    description: 'Selected gear (0 neutral, -1 reverse)',
  },
  {
    provider: VRS, providerChannel: 'Clutch', canonical: 'Clutch', kind: 'continuous', dataType: 'float',
    sourceUnit: 'ratio 0-1', normalizedUnit: 'ratio 0-1', conversion: 'identity', validation: 'unverified', group: 'auxiliary', simulators: IRACING,
    evidence: 'Constant 1 in every lap seen, so its direction (iRacing: 1 = fully engaged) is unconfirmed.',
    description: 'Clutch position',
  },
  {
    provider: VRS, providerChannel: 'time', canonical: 'LapTime', kind: 'continuous', dataType: 'float',
    sourceUnit: 's', normalizedUnit: 's', conversion: 'identity', validation: 'validated', group: 'distance', simulators: IRACING,
    evidence: 'Strictly increasing from 0 at the line; with Speed it reproduces the offset distance (see Speed).',
    description: 'Elapsed time since the start of the lap',
  },
  {
    provider: VRS, providerChannel: 'offset', canonical: 'LapDist', kind: 'continuous', dataType: 'float',
    sourceUnit: 'm', normalizedUnit: 'm', conversion: 'identity', validation: 'validated', group: 'distance', simulators: IRACING,
    evidence: 'Ends at 5,406 m on Watkins Glen Boot, whose iRacing length is 5,407 m; offset / track length lands on iRacing’s lap position at Sebring (0.305 vs 0.304). Whole meters, 1-2 m apart: the provider resamples by distance.',
    description: 'Distance from the start/finish line along the lap',
  },
  {
    provider: VRS, providerChannel: 'offsetYds', canonical: 'LapDistFeet', kind: 'continuous', dataType: 'float',
    sourceUnit: 'ft', normalizedUnit: 'm', conversion: 'feetToMeters', validation: 'validated', group: 'distance', simulators: IRACING,
    evidence: 'Exactly offset × 3.28084 at every sample: feet, despite the name.', duplicateOf: 'offset',
    description: 'The same distance in feet',
  },
  {
    provider: VRS, providerChannel: 'x', canonical: 'LocalX', kind: 'continuous', dataType: 'float',
    sourceUnit: 'm', normalizedUnit: 'm', conversion: 'identity', validation: 'validated', group: 'position', simulators: IRACING,
    evidence: 'The x/y path is as long as the offset distance (5,408 m vs 5,406 m); with the Lat/Lon offsets it fits a rotation (no mirror) to 0.2-0.5 m rms. The rotation differs by track.',
    description: 'Local horizontal position (track frame, 0 at the lap’s first sample)',
  },
  {
    provider: VRS, providerChannel: 'y', canonical: 'LocalY', kind: 'continuous', dataType: 'float',
    sourceUnit: 'm', normalizedUnit: 'm', conversion: 'identity', validation: 'validated', group: 'position', simulators: IRACING,
    evidence: 'See x.',
    description: 'Local horizontal position, perpendicular to x (right-handed)',
  },
  {
    provider: VRS, providerChannel: 'Lat', canonical: 'Lat', kind: 'continuous', dataType: 'float',
    sourceUnit: 'deg from geoDataRefLat', normalizedUnit: 'deg', conversion: 'latitudeOffset', validation: 'validated', group: 'position', simulators: IRACING,
    evidence: 'geoDataRefLat + Lat lies within ~5 m of iRacing’s Sebring International outline at every checked sample: an offset, not an absolute latitude.',
    description: 'Latitude',
  },
  {
    provider: VRS, providerChannel: 'Lon', canonical: 'Lon', kind: 'continuous', dataType: 'float',
    sourceUnit: 'deg from geoDataRefLon', normalizedUnit: 'deg', conversion: 'longitudeOffset', validation: 'validated', group: 'position', simulators: IRACING,
    evidence: 'See Lat.',
    description: 'Longitude',
  },
  {
    provider: VRS, providerChannel: 'YawRate', canonical: 'YawRate', kind: 'continuous', dataType: 'float',
    sourceUnit: 'rad/s', normalizedUnit: 'rad/s', conversion: 'identity', validation: 'validated', group: 'vehicleDynamics', simulators: IRACING,
    evidence: 'Its integral over the lap (-6.24 rad) matches the x/y path’s total heading change (-6.28 rad, one clockwise lap): rad/s, positive turning left.',
    description: 'Yaw rate, positive turning left',
  },
  ...(['LF', 'RF', 'LR', 'RR'] as const).map((corner): ChannelDefinition => ({
    provider: VRS, providerChannel: `${corner}slip`, canonical: `TireSlip${corner}`, kind: 'continuous', dataType: 'float',
    sourceUnit: 'provider units', normalizedUnit: 'provider units', conversion: 'identity', validation: 'unverified', group: 'vehicleDynamics', simulators: IRACING,
    evidence: 'Small signed values (about ±0.2); whether a slip ratio or an angle, and its sign, are unknown.',
    description: `${corner} tire slip`,
  })),
  {
    provider: VRS, providerChannel: 'FrontTiresSlip', canonical: 'FrontAxleSlip', kind: 'continuous', dataType: 'float',
    sourceUnit: 'provider units', normalizedUnit: 'provider units', conversion: 'identity', validation: 'unverified', group: 'vehicleDynamics', simulators: IRACING,
    evidence: 'Small signed values (about ±0.12); units and sign unknown.',
    description: 'Front axle tire slip',
  },
  {
    provider: VRS, providerChannel: 'RearTiresSlip', canonical: 'RearAxleSlip', kind: 'continuous', dataType: 'float',
    sourceUnit: 'provider units', normalizedUnit: 'provider units', conversion: 'identity', validation: 'unverified', group: 'vehicleDynamics', simulators: IRACING,
    evidence: 'Small signed values (about ±0.08); units and sign unknown.',
    description: 'Rear axle tire slip',
  },
  {
    provider: VRS, providerChannel: 'CarBalance', canonical: 'CarBalance', kind: 'continuous', dataType: 'float',
    sourceUnit: 'provider units', normalizedUnit: 'provider units', conversion: 'identity', validation: 'unverified', group: 'vehicleDynamics', simulators: IRACING,
    evidence: 'Small signed values (about ±0.1); which sign is understeer is unknown.',
    description: 'Vehicle balance metric',
  },
  {
    provider: VRS, providerChannel: 'SignedDistance', canonical: 'SignedDistance', kind: 'continuous', dataType: 'float',
    sourceUnit: 'provider units', normalizedUnit: 'provider units', conversion: 'identity', validation: 'unverified', group: 'position', simulators: IRACING,
    evidence: 'Requested by the Driving Analyzer but not returned in the captured responses.',
    description: 'Signed distance (likely from a reference line)',
  },
  {
    provider: VRS, providerChannel: 'TurnRadius', canonical: 'TurnRadius', kind: 'continuous', dataType: 'float',
    sourceUnit: 'provider units', normalizedUnit: 'provider units', conversion: 'identity', validation: 'unverified', group: 'vehicleDynamics', simulators: IRACING,
    evidence: 'Requested by the Driving Analyzer but not returned in the captured responses.',
    description: 'Turn radius',
  },
  {
    provider: VRS, providerChannel: 'BrakeABSactive', canonical: 'ABSActive', kind: 'boolean', dataType: 'boolean',
    sourceUnit: '0/1', normalizedUnit: '0/1', conversion: 'identity', validation: 'unverified', group: 'core', simulators: IRACING,
    evidence: 'Requested but not returned in the captured responses; iRacing’s BrakeABSactive is a boolean.',
    description: 'ABS active',
  },
  {
    provider: VRS, providerChannel: 'HandbrakeRaw', canonical: 'HandbrakeRaw', kind: 'continuous', dataType: 'float',
    sourceUnit: 'ratio 0-1', normalizedUnit: 'ratio 0-1', conversion: 'identity', validation: 'unverified', group: 'auxiliary', simulators: IRACING,
    evidence: 'Constant 0 in the laps seen.',
    description: 'Handbrake input',
  },
];

// Every registered channel, by provider
export const CHANNEL_REGISTRY: Record<string, ChannelDefinition[]> = { [VRS]: VRS_CHANNELS };

// The channels a reference must have to be imported at all, and those coaching expects (missing ones are warnings)
export const REQUIRED_CANONICAL = ['Speed', 'LapDist'];
export const EXPECTED_CANONICAL = ['Speed', 'LapDist', 'LapTime', 'Throttle', 'Brake', 'SteeringWheelAngle', 'Gear'];

// Dataset-level metadata keys VRS puts beside the channels (not channels)
export const VRS_METADATA_KEYS = ['geoDataRefLat', 'geoDataRefLon', 'hasGeoData'];

export function channelByProviderName(provider: string, name: string): ChannelDefinition | undefined {
  const lower = name.toLowerCase();
  return CHANNEL_REGISTRY[provider]?.find((c) => c.providerChannel.toLowerCase() === lower);
}

export function channelByCanonical(provider: string, canonical: string): ChannelDefinition | undefined {
  return CHANNEL_REGISTRY[provider]?.find((c) => c.canonical === canonical);
}

const FEET_PER_METER = 3.28084;

// A provider value as the normalized one. ref is the dataset's geographic reference, for the offset conversions;
// null (not 0) for a value that is missing or can't be converted
export function convertValue(conversion: Conversion, value: number | null, ref: { lat: number | null; lon: number | null }): number | null {
  if (value === null || !Number.isFinite(value)) return null;
  switch (conversion) {
    case 'identity':
      return value;
    case 'feetToMeters':
      return value / FEET_PER_METER;
    case 'latitudeOffset':
      return ref.lat === null ? null : ref.lat + value;
    case 'longitudeOffset':
      return ref.lon === null ? null : ref.lon + value;
  }
}
