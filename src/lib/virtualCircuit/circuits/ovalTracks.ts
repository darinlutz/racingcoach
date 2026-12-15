// Track Studio starting layouts for iRacing's paved ovals, read from their aerials (ovalTrackSpecs.ts)
import { dirtTrack } from './dirtTracks.ts';
import { OVAL_TRACK_SPECS } from './ovalTrackSpecs.ts';
import type { VirtualCircuitConfig } from '../types.ts';

export const OVAL_TRACKS: VirtualCircuitConfig[] = OVAL_TRACK_SPECS.map(dirtTrack);
