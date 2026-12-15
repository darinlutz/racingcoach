// The daily Collector Status email's rules (src/lib/collectorDigestRules.ts): when it's due at 6:48 AM Eastern Time
// across daylight saving, how log lines group, and the status in its subject. npm run test:collector-digest
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  checkedIssues,
  collectorStatus,
  compareVersions,
  countsNoFailure,
  digestDay,
  digestDue,
  groupLines,
  lineKind,
  localTime,
  nextDigestAt,
} from '../src/lib/collectorDigestRules.ts';

test('6:48 AM Eastern is 11:48 UTC in winter and 10:48 UTC in summer', () => {
  assert.equal(nextDigestAt(new Date('2026-12-15T05:00:00Z')).toISOString(), '2026-12-15T11:48:00.000Z');
  assert.equal(nextDigestAt(new Date('2026-07-01T05:00:00Z')).toISOString(), '2026-07-01T10:48:00.000Z');
  // Past today's: tomorrow's
  assert.equal(nextDigestAt(new Date('2026-12-15T11:48:00Z')).toISOString(), '2026-12-16T11:48:00.000Z');
  // Across the changes: clocks go forward on 2027-03-14, back on 2026-11-01
  assert.equal(nextDigestAt(new Date('2027-03-13T12:00:00Z')).toISOString(), '2027-03-14T10:48:00.000Z');
  assert.equal(nextDigestAt(new Date('2026-10-31T12:00:00Z')).toISOString(), '2026-11-01T11:48:00.000Z');
  const local = localTime(nextDigestAt(new Date('2027-03-13T12:00:00Z')));
  assert.deepEqual([local.hour, local.minute], [6, 48]);
});

test('due from 6:48 AM Eastern until noon, once a day', () => {
  assert.equal(digestDue(new Date('2026-12-15T11:47:00Z'), null), false);
  assert.equal(digestDue(new Date('2026-12-15T11:48:00Z'), null), true);
  assert.equal(digestDue(new Date('2026-12-15T11:48:00Z'), '2026-12-15'), false);
  assert.equal(digestDue(new Date('2026-12-15T11:48:00Z'), '2026-12-14'), true);
  // Caught up after a restart at 9 AM, not in the afternoon
  assert.equal(digestDue(new Date('2026-12-15T14:00:00Z'), '2026-12-14'), true);
  assert.equal(digestDue(new Date('2026-12-15T17:00:00Z'), '2026-12-14'), false);
  // The day is Eastern Time's: 02:00 UTC on the 16th is still the 15th in New York
  assert.equal(digestDay(new Date('2026-12-16T02:00:00Z')), '2026-12-15');
});

test('log lines group by kind, numbers, IDs, paths and quoted values taken out', () => {
  assert.equal(lineKind('Could not upload lap 12 (S0L012): timed out after 30.5 s'), lineKind('Could not upload lap 7 (S0L007): timed out after 12 s'));
  assert.equal(
    lineKind('Could not read C:\\Users\\Bob\\Documents\\iRacing\\telemetry\\a.ibt'),
    lineKind('Could not read C:\\Users\\Ann\\Documents\\iRacing\\telemetry\\b.ibt')
  );
  assert.equal(lineKind('Run 3f2a9c1e-1111-4222-8333-444455556666 failed'), 'Run <id> failed');
  assert.notEqual(lineKind('Could not upload lap 3'), lineKind('The coach voice isn\'t available'));

  const line = (userId, runId, seq, message, at = '2026-12-15T01:00:00Z', version = '1.128.0') => ({
    userId, runId, seq, loggedAt: at, isError: true, message, version,
  });
  const { kinds, otherKinds } = groupLines([
    line(1, 'r1', 1, 'Could not upload lap 3: timed out'),
    line(1, 'r1', 2, 'Could not upload lap 4: timed out', '2026-12-15T02:00:00Z'),
    line(2, 'r2', 9, 'Could not upload lap 9: timed out', '2026-12-15T03:00:00Z', '1.127.0'),
    line(3, 'r3', 4, 'The coach voice isn\'t available'),
    line(3, 'r3', 5, 'The coach voice isn\'t available'),
    line(3, 'r3', 6, 'The coach voice isn\'t available'),
  ]);
  assert.equal(otherKinds, 0);
  assert.equal(kinds[0].id, 'K1');
  // Two drivers beat three lines from one
  assert.deepEqual(kinds[0].users, [1, 2]);
  assert.equal(kinds[0].count, 3);
  assert.equal(kinds[0].runs, 2);
  assert.deepEqual(kinds[0].versions, ['1.128.0', '1.127.0']);
  assert.deepEqual(kinds[0].latest, { userId: 2, runId: 'r2', seq: 9 });
  assert.equal(kinds[1].count, 3);

  const many = Array.from({ length: 5 }, (_, i) => line(1, 'r', i, `Kind ${'abcde'[i]} broke`));
  const capped = groupLines(many, 2);
  assert.equal(capped.kinds.length, 2);
  assert.equal(capped.otherKinds, 3);
  assert.equal(capped.otherLines, 3);
});

test('summary lines counting no failures are left out', () => {
  assert.equal(countsNoFailure('Car setups: 0 failed', false), true);
  assert.equal(countsNoFailure('Car setups: 12 uploaded, 0 failed', false), true);
  assert.equal(countsNoFailure('Car setups: 0 failed', true), false);
  assert.equal(countsNoFailure('Car setups: 2 failed', false), false);
  assert.equal(countsNoFailure('0 failed, but the upload timed out', false), false);
});

test('versions compare as numbers', () => {
  assert.ok(compareVersions('1.128.0', '1.99.3') > 0);
  assert.equal(compareVersions('1.2', '1.2.0'), 0);
  assert.deepEqual(['1.9.0', '1.128.0', '1.12.0'].sort(compareVersions), ['1.9.0', '1.12.0', '1.128.0']);
});

test('the status in the subject', () => {
  const base = { activeDrivers: 2, lapsUploaded: 40, issues: [], unreviewedKinds: 0, newServerErrors: 0 };
  assert.equal(collectorStatus(base), 'All Good');
  assert.equal(collectorStatus({ ...base, activeDrivers: 0, lapsUploaded: 0 }), 'No Activity');
  // Benign error lines the AI judged harmless still read All Good
  assert.equal(collectorStatus({ ...base, unreviewedKinds: 4 }), 'All Good');
  const issue = (severity) => ({ severity, title: 't', explanation: 'e', fix: 'f', kindIds: ['K1'] });
  assert.equal(collectorStatus({ ...base, issues: [issue('low'), issue('medium')] }), 'Warnings (2)');
  assert.equal(collectorStatus({ ...base, issues: [issue('low'), issue('high')] }), 'Action Needed (2)');
  assert.equal(collectorStatus({ ...base, issues: null, unreviewedKinds: 3 }), 'Review Needed (3)');
  assert.equal(collectorStatus({ ...base, issues: null }), 'All Good');
});

test("the AI's issues keep only kinds it was given, worst first", () => {
  const issues = checkedIssues(
    [
      { severity: 'low', title: 'Minor', explanation: 'x', fix: 'y', kindIds: ['K2'] },
      { severity: 'high', title: ' Uploads failing ', explanation: 'x', fix: 'y', kindIds: ['K1', 'K1', 'A1'] },
      { severity: 'medium', title: 'Invented', explanation: 'x', fix: 'y', kindIds: ['K9', 'A5'] },
      { severity: 'medium', title: '', explanation: 'x', fix: 'y', kindIds: ['K2'] },
    ],
    new Set(['K1', 'K2']),
    1
  );
  assert.deepEqual(issues.map((i) => i.title), ['Uploads failing', 'Minor']);
  assert.deepEqual(issues[0].kindIds, ['K1', 'A1']);
});

test('the digest is wired in: live-server job, site AI feature, limits and CI', () => {
  const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
  assert.match(read('src/instrumentation.ts'), /monitorsEnabled\(\)[\s\S]*startCollectorDigest\(\)/);
  assert.match(read('src/lib/rateLimitConfig.ts'), /SITE_AI_FEATURES = \[[^\]]*'collectorDigest'/);
  assert.match(read('src/lib/aiCallLimits.ts'), /collectorDigest: \{/);
  assert.match(read('src/lib/collectorDigest.ts'), /siteAiCall\('collectorDigest'/);
  assert.match(read('src/lib/collectorDigest.ts'), /subject: `Collector Status: \$\{status\}`/);
  assert.match(read('src/app/api/admin/collector-digest/route.ts'), /isAdmin\(user\.role\)[\s\S]*status: 404/);
  assert.match(read('.github/workflows/ci.yml'), /\bcollector-digest\b/);
});
