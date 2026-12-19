// Cron schedules for the agent platform (Phase 11). Pure: five UTC fields. Only evaluation and probe agents may
// be scheduled. Circuit construction and pilot coaching cannot run unattended.

export const SCHEDULE_AGENT_IDS = [
  'resource-probe',
  'broadcast-director',
  'announcer-evaluation',
  'race-strategy',
  'model-evaluation',
  'performance-optimization',
] as const;

export type ScheduleAgentId = (typeof SCHEDULE_AGENT_IDS)[number];

export function isScheduleAgentId(value: unknown): value is ScheduleAgentId {
  return typeof value === 'string' && (SCHEDULE_AGENT_IDS as readonly string[]).includes(value);
}

const FIELD = {
  minute: { min: 0, max: 59 },
  hour: { min: 0, max: 23 },
  day: { min: 1, max: 31 },
  month: { min: 1, max: 12 },
  weekday: { min: 0, max: 6 },
} as const;

type FieldName = keyof typeof FIELD;

function expand(token: string, name: FieldName): number[] | null {
  const { min, max } = FIELD[name];
  const add = (n: number, out: number[]) => {
    if (!Number.isInteger(n) || n < min || n > max) return false;
    if (!out.includes(n)) out.push(n);
    return true;
  };
  const out: number[] = [];
  if (token === '*') {
    for (let n = min; n <= max; n += 1) out.push(n);
    return out;
  }
  const stepMatch = /^\*\/(\d+)$/.exec(token);
  if (stepMatch) {
    const step = Number(stepMatch[1]);
    if (step < 1) return null;
    for (let n = min; n <= max; n += step) if (!add(n, out)) return null;
    return out;
  }
  for (const part of token.split(',')) {
    const range = /^(\d+)-(\d+)$/.exec(part);
    if (range) {
      const a = Number(range[1]);
      const b = Number(range[2]);
      if (a > b) return null;
      for (let n = a; n <= b; n += 1) if (!add(n, out)) return null;
      continue;
    }
    if (!add(Number(part), out)) return null;
  }
  return out.length ? out : null;
}

export type ParsedCron = { minute: number[]; hour: number[]; day: number[]; month: number[]; weekday: number[] };

export function parseCron(value: unknown): ParsedCron | { error: string } {
  if (typeof value !== 'string') return { error: 'cron' };
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 64) return { error: 'cron' };
  const parts = trimmed.split(/\s+/);
  if (parts.length !== 5) return { error: 'cron fields' };
  const minute = expand(parts[0], 'minute');
  const hour = expand(parts[1], 'hour');
  const day = expand(parts[2], 'day');
  const month = expand(parts[3], 'month');
  const weekday = expand(parts[4], 'weekday');
  if (!minute || !hour || !day || !month || !weekday) return { error: 'cron range' };
  return { minute, hour, day, month, weekday };
}

export function cronMatches(cron: string, now: Date): boolean {
  const parsed = parseCron(cron);
  if ('error' in parsed) return false;
  return (
    parsed.minute.includes(now.getUTCMinutes()) &&
    parsed.hour.includes(now.getUTCHours()) &&
    parsed.day.includes(now.getUTCDate()) &&
    parsed.month.includes(now.getUTCMonth() + 1) &&
    parsed.weekday.includes(now.getUTCDay())
  );
}

export function sameUtcMinute(a: Date, b: Date): boolean {
  return (
    a.getUTCFullYear() === b.getUTCFullYear() &&
    a.getUTCMonth() === b.getUTCMonth() &&
    a.getUTCDate() === b.getUTCDate() &&
    a.getUTCHours() === b.getUTCHours() &&
    a.getUTCMinutes() === b.getUTCMinutes()
  );
}

export function scheduleDue(input: {
  agentId: string;
  cron: string;
  enabled: boolean;
  lastEnqueuedAt: Date | null;
  now: Date;
}): boolean {
  if (!input.enabled) return false;
  if (!isScheduleAgentId(input.agentId)) return false;
  if (!cronMatches(input.cron, input.now)) return false;
  if (input.lastEnqueuedAt && sameUtcMinute(input.lastEnqueuedAt, input.now)) return false;
  return true;
}

export function scheduleObjective(agentId: ScheduleAgentId): string {
  if (agentId === 'resource-probe') return 'Scheduled resource probe';
  if (agentId === 'broadcast-director') return 'Scheduled director evaluation';
  if (agentId === 'announcer-evaluation') return 'Scheduled announcer evaluation';
  if (agentId === 'race-strategy') return 'Scheduled strategy evaluation';
  if (agentId === 'performance-optimization') return 'Scheduled performance evaluation';
  return 'Scheduled model evaluation';
}
