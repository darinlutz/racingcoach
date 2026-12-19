// Admin job report (Phase 12). Pure shaping of already-measured store data. Never invents FPS or queue depth.

export type ReportInput = {
  generatedAt: string;
  worker: { serverId: string; receivedAt: string; stale: boolean; payload: Record<string, unknown> } | null;
  counts: Record<string, number>;
  jobs: {
    id: string;
    agentId: string;
    kind: string;
    status: string;
    objective: string;
    circuit: string | null;
    createdAt: string;
    finishedAt: string | null;
  }[];
  memories: { id: string; key: string; approved: boolean }[];
  schedules: { id: number; agentId: string; enabled: boolean; lastEnqueuedAt: string | null }[];
};

export function platformReport(input: ReportInput): ReportInput & { invented: false } {
  return { ...input, invented: false };
}
