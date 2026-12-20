// How Live Racing chooses a Circuit Factory environment (docs/agent-platform/ARCHITECTURE.md). Pure: Track Studio
// remains the publish gate. A missing or refused Blender GLB is procedural EnvironmentAssets. TV never loads these.

import { join, sep } from 'node:path';
import type { GraphicsQuality } from '../virtualCircuit/types.ts';
import type { JobStatus } from './rules.ts';

export type CircuitGlbCandidate = {
  artifactId: string;
  jobId: string;
  status: JobStatus;
  createdAt: string;
  path: string;
  bytes: number | null;
  payloadObjective?: string;
  /** False when AgentArtifacts.glb is empty (Render cannot read the Mac path). */
  hasPayload?: boolean;
};

export type LiveEnvironmentChoice =
  | { source: 'procedural' }
  | { source: 'glb'; artifactId: string; jobId: string; url: string; draft: true; status: JobStatus };

export function glbAllowedAtQuality(quality: GraphicsQuality): boolean {
  return quality !== 'low';
}

export function artifactPathLooksSafe(filePath: string, cwd: string, tmp: string): boolean {
  if (!filePath || filePath.includes('\0') || filePath.includes('..')) return false;
  if (!filePath.endsWith('.glb')) return false;
  const jobs = join(cwd, '.blender-jobs');
  const prefix = (root: string) => (root.endsWith(sep) ? root : root + sep);
  return filePath.startsWith(prefix(jobs)) || filePath.startsWith(prefix(tmp));
}

export function rankCircuitGlb(candidates: CircuitGlbCandidate[]): CircuitGlbCandidate | null {
  const usable = candidates.filter(
    (row) => (row.status === 'completed' || row.status === 'awaiting_approval') && row.hasPayload !== false
  );
  if (!usable.length) return null;
  const score = (row: CircuitGlbCandidate) => {
    let value = row.status === 'completed' ? 2 : 1;
    const objective = (row.payloadObjective ?? '').toLowerCase();
    if (objective === 'visual' || objective === 'complete') value += 0.5;
    return value;
  };
  return [...usable].sort((a, b) => {
    const diff = score(b) - score(a);
    if (diff) return diff;
    return b.createdAt.localeCompare(a.createdAt);
  })[0];
}

export function liveEnvironmentChoice(input: {
  admin: boolean;
  quality: GraphicsQuality;
  ranked: CircuitGlbCandidate | null;
}): LiveEnvironmentChoice {
  if (!input.admin || !glbAllowedAtQuality(input.quality) || !input.ranked) return { source: 'procedural' };
  return {
    source: 'glb',
    artifactId: input.ranked.artifactId,
    jobId: input.ranked.jobId,
    url: `/api/admin/agent-platform/artifacts/${input.ranked.artifactId}/file`,
    draft: true,
    status: input.ranked.status,
  };
}
