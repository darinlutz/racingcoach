// Admin-pilot authorization for Driver Development and Setup Engineer (ADR-008). Pure: no I/O.
// Must stay aligned with IRACEPLAN_SHARED_ACCOUNTS in src/lib/users.ts (the site owner's own addresses).

export const PILOT_EMAILS = ['darinlutz@yahoo.com', 'darinlutz648@gmail.com'] as const;

export const PILOT_KINDS = ['driverDevelopment', 'setupEngineer'] as const;
export type PilotKind = (typeof PILOT_KINDS)[number];

export const PILOT_GATE_REASONS = ['notAdmin', 'notPilot', 'unverified', 'crossUser', 'memoryConsent'] as const;
export type PilotGateReason = (typeof PILOT_GATE_REASONS)[number];

export function isPilotKind(kind: string): kind is PilotKind {
  return (PILOT_KINDS as readonly string[]).includes(kind);
}

export function isPilotEmail(email: string | null | undefined): boolean {
  return PILOT_EMAILS.includes(normalizeEmail(email) as (typeof PILOT_EMAILS)[number]);
}

export function normalizeEmail(email: string | null | undefined): string {
  return String(email ?? '')
    .trim()
    .toLowerCase();
}

export type PilotGateInput = {
  requesterIsAdmin: boolean;
  requesterEmail: string;
  subjectEmail: string;
  subjectEmailVerified: boolean;
  memoryConsent: boolean;
  kind: PilotKind;
};

export function pilotGate(input: PilotGateInput): { ok: true } | { ok: false; reason: PilotGateReason } {
  if (!input.requesterIsAdmin) return { ok: false, reason: 'notAdmin' };
  if (!isPilotEmail(input.requesterEmail) || !isPilotEmail(input.subjectEmail)) return { ok: false, reason: 'notPilot' };
  if (normalizeEmail(input.requesterEmail) !== normalizeEmail(input.subjectEmail)) return { ok: false, reason: 'crossUser' };
  if (!input.subjectEmailVerified) return { ok: false, reason: 'unverified' };
  if (input.kind === 'driverDevelopment' && !input.memoryConsent) return { ok: false, reason: 'memoryConsent' };
  return { ok: true };
}

export function coachPipeline(kind: PilotKind): 'driver' | 'setup' {
  return kind === 'driverDevelopment' ? 'driver' : 'setup';
}

// Jobs sent to the Mac carry no account, lap, or memory payload — only the synthetic pipeline id.
export function sanitizeCoachPayload(kind: PilotKind): Record<string, unknown> {
  return {
    pipeline: coachPipeline(kind),
    synthetic: true,
    wroteSimulator: false,
    wroteUserMemory: false,
  };
}
