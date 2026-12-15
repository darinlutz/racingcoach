// The daily Collector Status email's rules (src/lib/collectorDigest.ts), with no imports so tests run them directly:
// when it's due (6:48 AM Eastern Time, daylight saving included), the day it belongs to, how the collector's error
// lines are grouped, and the status in its subject, "Collector Status: {collectorStatus}".

export const DIGEST_TIME_ZONE = 'America/New_York';
export const DIGEST_HOUR = 6;
export const DIGEST_MINUTE = 48;
// A server that was down at 6:48 (a deploy, a restart) still sends that day's email when it comes back before this
// hour; later, the day is skipped rather than arriving in the afternoon
export const DIGEST_CATCH_UP_UNTIL_HOUR = 12;
// The report covers this long before it's sent
export const DIGEST_WINDOW_HOURS = 24;

// How much of the log goes into the email and the AI's prompt
export const MAX_KINDS = 40;
export const MAX_SAMPLE_CHARS = 300;
export const MAX_ISSUES = 10;

type LocalTime = { year: number; month: number; day: number; hour: number; minute: number };

const formatters = new Map<string, Intl.DateTimeFormat>();

// The wall clock in a time zone at an instant
export function localTime(at: Date, timeZone = DIGEST_TIME_ZONE): LocalTime {
  let format = formatters.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
    });
    formatters.set(timeZone, format);
  }
  const parts = Object.fromEntries(format.formatToParts(at).map((p) => [p.type, p.value]));
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour) % 24,
    minute: Number(parts.minute),
  };
}

// The day an instant falls on in Eastern Time, e.g. 2026-12-15: each day's email is sent once
export function digestDay(at: Date): string {
  const t = localTime(at);
  return `${t.year}-${String(t.month).padStart(2, '0')}-${String(t.day).padStart(2, '0')}`;
}

// The instant a wall clock time happens in the time zone (the earlier one when clocks go back)
function instantOf(t: LocalTime, timeZone: string): Date {
  const asUtc = Date.UTC(t.year, t.month - 1, t.day, t.hour, t.minute);
  let guess = asUtc;
  // Two passes settle the zone's offset on either side of a daylight saving change
  for (let i = 0; i < 2; i++) {
    const seen = localTime(new Date(guess), timeZone);
    const offset = Date.UTC(seen.year, seen.month - 1, seen.day, seen.hour, seen.minute) - guess;
    guess = asUtc - offset;
  }
  return new Date(guess);
}

// When the next email is due: today's 6:48 AM Eastern Time, or tomorrow's once it's past
export function nextDigestAt(now: Date, timeZone = DIGEST_TIME_ZONE): Date {
  const t = localTime(now, timeZone);
  const today = instantOf({ ...t, hour: DIGEST_HOUR, minute: DIGEST_MINUTE }, timeZone);
  if (today.getTime() > now.getTime()) return today;
  const tomorrow = new Date(Date.UTC(t.year, t.month - 1, t.day + 1));
  return instantOf(
    { year: tomorrow.getUTCFullYear(), month: tomorrow.getUTCMonth() + 1, day: tomorrow.getUTCDate(), hour: DIGEST_HOUR, minute: DIGEST_MINUTE },
    timeZone
  );
}

// Whether today's email should go now: it's 6:48 AM or later (before the catch-up ends) and it hasn't gone today
export function digestDue(now: Date, lastSentDay: string | null): boolean {
  const t = localTime(now);
  const minutes = t.hour * 60 + t.minute;
  if (minutes < DIGEST_HOUR * 60 + DIGEST_MINUTE || t.hour >= DIGEST_CATCH_UP_UNTIL_HOUR) return false;
  return lastSentDay !== digestDay(now);
}

// A collector log line's kind: the same failure on different PCs, runs and laps groups together (numbers, IDs,
// paths, quoted values and times taken out)
export function lineKind(message: string): string {
  return message
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<id>')
    .replace(/(["'`“”‘’])(?:(?!\1)[^"'`“”‘’]){0,200}["'`“”‘’]/g, '<s>')
    .replace(/[A-Za-z]:\\[^\s,;)]*|%[A-Z]+%\\[^\s,;)]*|\/(?:[\w.-]+\/)+[\w.-]*/g, '<path>')
    .replace(/\b0x[0-9a-f]+\b/gi, '<n>')
    .replace(/\d+([.:]\d+)*/g, '<n>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}

// A summary line that only matched by counting nothing, e.g. "Car setups: 12 uploaded, 0 failed", unless the
// collector marked it an error or it says something else went wrong
export function countsNoFailure(message: string, isError: boolean): boolean {
  if (isError || !/\b0 (failed|failures?|errors?)\b/i.test(message)) return false;
  const rest = message.replace(/\b0 (failed|failures?|errors?)\b/gi, '');
  return !/could ?n[o'’]t|failed|failure|error|exception|timed out|refused|crash/i.test(rest);
}

export type DigestLine = {
  userId: number;
  runId: string;
  seq: number;
  loggedAt: string;
  isError: boolean;
  message: string;
  version: string | null;
};

export type LineKindGroup = {
  id: string;
  kind: string;
  sample: string;
  count: number;
  errorCount: number;
  users: number[];
  runs: number;
  versions: string[];
  firstAt: string;
  lastAt: string;
  // The newest line's run, for the Admin page link
  latest: { userId: number; runId: string; seq: number };
};

// Groups the day's error and failure lines by kind, the most widespread first (drivers, then lines), K1, K2, ...
export function groupLines(lines: DigestLine[], maxKinds = MAX_KINDS): { kinds: LineKindGroup[]; otherKinds: number; otherLines: number } {
  const groups = new Map<string, { group: LineKindGroup; users: Set<number>; runs: Set<string>; versions: Set<string> }>();
  for (const line of lines) {
    const kind = lineKind(line.message);
    let entry = groups.get(kind);
    if (!entry) {
      entry = {
        group: {
          id: '',
          kind,
          sample: line.message.length > MAX_SAMPLE_CHARS ? `${line.message.slice(0, MAX_SAMPLE_CHARS)}…` : line.message,
          count: 0,
          errorCount: 0,
          users: [],
          runs: 0,
          versions: [],
          firstAt: line.loggedAt,
          lastAt: line.loggedAt,
          latest: { userId: line.userId, runId: line.runId, seq: line.seq },
        },
        users: new Set(),
        runs: new Set(),
        versions: new Set(),
      };
      groups.set(kind, entry);
    }
    const g = entry.group;
    g.count++;
    if (line.isError) g.errorCount++;
    entry.users.add(line.userId);
    entry.runs.add(line.runId);
    if (line.version) entry.versions.add(line.version);
    if (line.loggedAt < g.firstAt) g.firstAt = line.loggedAt;
    if (line.loggedAt >= g.lastAt) {
      g.lastAt = line.loggedAt;
      g.latest = { userId: line.userId, runId: line.runId, seq: line.seq };
    }
  }
  const all = [...groups.values()].map(({ group, users, runs, versions }) => ({
    ...group,
    users: [...users].sort((a, b) => a - b),
    runs: runs.size,
    versions: [...versions].sort(compareVersions).reverse(),
  }));
  all.sort((a, b) => b.users.length - a.users.length || b.count - a.count || a.kind.localeCompare(b.kind));
  const kept = all.slice(0, maxKinds).map((g, i) => ({ ...g, id: `K${i + 1}` }));
  const rest = all.slice(maxKinds);
  return { kinds: kept, otherKinds: rest.length, otherLines: rest.reduce((sum, g) => sum + g.count, 0) };
}

// 1.128.0 against 1.99.3; anything not a version sorts first
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) => (/^\d+(\.\d+)*$/.test(v) ? v.split('.').map(Number) : null);
  const pa = parts(a);
  const pb = parts(b);
  if (!pa || !pb) return pa ? 1 : pb ? -1 : a.localeCompare(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

export type IssueSeverity = 'high' | 'medium' | 'low';
export const SEVERITY_ORDER: Record<IssueSeverity, number> = { high: 0, medium: 1, low: 2 };

export type DigestIssue = {
  severity: IssueSeverity;
  title: string;
  explanation: string;
  fix: string;
  kindIds: string[];
};

// The status in the subject, "Collector Status: {collectorStatus}":
// No Activity - no collector ran and nothing went wrong on the server
// All Good - nothing needs looking at
// Warnings (N) - N issues, none of them high
// Action Needed (N) - at least one high issue
// Review Needed (N) - the AI couldn't read the day's N kinds of error line, so they're listed as they are
export function collectorStatus(input: {
  activeDrivers: number;
  lapsUploaded: number;
  issues: DigestIssue[] | null;
  unreviewedKinds: number;
  newServerErrors: number;
}): string {
  if (input.issues === null) {
    if (input.unreviewedKinds > 0) return `Review Needed (${input.unreviewedKinds})`;
  } else if (input.issues.length > 0) {
    const n = input.issues.length;
    return input.issues.some((i) => i.severity === 'high') ? `Action Needed (${n})` : `Warnings (${n})`;
  }
  if (input.activeDrivers === 0 && input.lapsUploaded === 0 && input.newServerErrors === 0) return 'No Activity';
  return 'All Good';
}

// The AI's issues, kept only when they name kinds it was given, worst first, at most MAX_ISSUES
export function checkedIssues(issues: DigestIssue[], kindIds: Set<string>, alertTitles: number): DigestIssue[] {
  return issues
    .map((issue) => ({
      ...issue,
      title: issue.title.trim().slice(0, 120),
      explanation: issue.explanation.trim().slice(0, 1500),
      fix: issue.fix.trim().slice(0, 1500),
      kindIds: [...new Set(issue.kindIds.filter((id) => kindIds.has(id) || (/^A\d+$/.test(id) && Number(id.slice(1)) <= alertTitles)))],
    }))
    .filter((issue) => issue.title && issue.kindIds.length > 0)
    .sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity])
    .slice(0, MAX_ISSUES);
}
