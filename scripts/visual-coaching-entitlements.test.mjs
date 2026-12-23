// Visual Coaching Phase 7: entitlements, monthly limits, cost controls, the admin area's guards and the player's
// keyboard shortcuts. npm run test:visual-coaching. Synthetic values only.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ADMIN_ENTITLEMENT,
  canSaveAnother,
  DEFAULT_SETTINGS,
  enabledTemplates,
  entitlementFor,
  monthWindow,
  narrationCostUsd,
  parseVisualCoachingSettings,
  refusalFor,
  settingsProblems,
} from '../src/lib/visualCoaching/entitlementRules.ts';
import { playerKeyAction } from '../src/lib/visualCoaching/playerKeys.ts';

const clone = (v) => JSON.parse(JSON.stringify(v));
const noUsage = { userAiLessons: 0, userNarrationClips: 0, siteAiLessons: 0, siteNarrationCharacters: 0, aiCostUsd: 0 };

test('the defaults are the owner’s decision: Gold members get Visual Coaching, Bronze and Silver nothing', () => {
  const gold = entitlementFor({ role: 'User', membershipLevel: 'Gold' }, DEFAULT_SETTINGS);
  assert.equal(gold.access && gold.aiLessons && gold.narration && gold.coach, true);
  for (const level of ['Bronze', 'Silver']) {
    const e = entitlementFor({ role: 'User', membershipLevel: level }, DEFAULT_SETTINGS);
    assert.deepEqual([e.access, e.aiLessons, e.narration, e.coach], [false, false, false, false], level);
  }
  // A Coach is a role, not a level: they get their membership level's
  assert.equal(entitlementFor({ role: 'Coach', membershipLevel: 'Bronze' }, DEFAULT_SETTINGS).access, false);
  // An unknown level gets nothing; an Admin everything, unlimited, whatever the settings say
  assert.equal(entitlementFor({ role: 'User', membershipLevel: 'Platinum' }, DEFAULT_SETTINGS).access, false);
  const locked = clone(DEFAULT_SETTINGS);
  locked.levels.Gold.access = false;
  assert.deepEqual(entitlementFor({ role: 'Admin', membershipLevel: 'Bronze' }, parseVisualCoachingSettings(locked)), ADMIN_ENTITLEMENT);
  assert.equal(entitlementFor({ role: 'User', membershipLevel: 'Gold' }, parseVisualCoachingSettings(locked)).access, false);
});

test('reading settings: anything missing or broken takes its default, never more access', () => {
  assert.deepEqual(parseVisualCoachingSettings(null), DEFAULT_SETTINGS);
  assert.deepEqual(parseVisualCoachingSettings('nonsense'), DEFAULT_SETTINGS);
  const raw = { levels: { Silver: { access: 'yes', aiLessons: true }, Gold: { aiLessonsPerMonth: -3, savedLessons: null } }, templates: { 'trail-braking': false, x: true } };
  const s = parseVisualCoachingSettings(raw);
  assert.equal(s.levels.Silver.access, false, 'a broken flag is the default');
  assert.equal(s.levels.Silver.aiLessons, false, 'nothing without access');
  assert.equal(s.levels.Gold.aiLessonsPerMonth, DEFAULT_SETTINGS.levels.Gold.aiLessonsPerMonth, 'a negative limit is the default');
  assert.equal(s.levels.Gold.savedLessons, null, 'null is unlimited');
  assert.equal(s.templates['trail-braking'], false);
  assert.ok(!('x' in s.templates), 'no template that doesn’t exist');
  assert.deepEqual(enabledTemplates(s).includes('trail-braking'), false);
});

test('saving settings: every field checked, and at least one template stays on', () => {
  assert.deepEqual(settingsProblems(clone(DEFAULT_SETTINGS)), []);
  assert.deepEqual(settingsProblems(null), ['settings']);
  const bad = clone(DEFAULT_SETTINGS);
  bad.levels.Gold.coach = 'on';
  bad.levels.Silver.aiLessonsPerMonth = 1.5;
  bad.monthlyAiCostLimitUsd = -1;
  bad.siteAiLessonsPerMonth = 'lots';
  assert.deepEqual(settingsProblems(bad).sort(), ['levels.Gold.coach', 'levels.Silver.aiLessonsPerMonth', 'monthlyAiCostLimitUsd', 'siteAiLessonsPerMonth'].sort());
  const none = clone(DEFAULT_SETTINGS);
  for (const t of Object.keys(none.templates)) none.templates[t] = false;
  assert.deepEqual(settingsProblems(none), ['templates.none']);
});

test('refusals come in the order a driver can do something about them, and Admins are never limited', () => {
  const s = clone(DEFAULT_SETTINGS);
  s.siteAiLessonsPerMonth = 100;
  s.siteNarrationCharactersPerMonth = 50_000;
  s.monthlyAiCostLimitUsd = 20;
  const settings = parseVisualCoachingSettings(s);
  const gold = settings.levels.Gold;
  const silver = settings.levels.Silver;
  assert.equal(refusalFor('aiLesson', silver, settings, noUsage, false), 'notIncluded');
  assert.equal(refusalFor('aiLesson', gold, settings, noUsage, false), null);
  assert.equal(refusalFor('aiLesson', gold, settings, { ...noUsage, userAiLessons: gold.aiLessonsPerMonth }, false), 'monthlyLimit');
  assert.equal(refusalFor('aiLesson', gold, settings, { ...noUsage, userAiLessons: 1, siteAiLessons: 100 }, false), 'siteLimit');
  assert.equal(refusalFor('aiLesson', gold, settings, { ...noUsage, aiCostUsd: 20 }, false), 'costLimit');
  assert.equal(refusalFor('coach', gold, settings, { ...noUsage, aiCostUsd: 25 }, false), 'costLimit');
  assert.equal(refusalFor('narration', gold, settings, { ...noUsage, aiCostUsd: 25 }, false), null, 'narration isn’t AI tokens');
  assert.equal(refusalFor('narration', gold, settings, { ...noUsage, siteNarrationCharacters: 50_000 }, false), 'siteLimit');
  assert.equal(refusalFor('narration', gold, settings, { ...noUsage, userNarrationClips: gold.narrationClipsPerMonth }, false), 'monthlyLimit');
  const everything = { userAiLessons: 1e6, userNarrationClips: 1e6, siteAiLessons: 1e6, siteNarrationCharacters: 1e9, aiCostUsd: 1e6 };
  for (const kind of ['aiLesson', 'narration', 'coach']) assert.equal(refusalFor(kind, ADMIN_ENTITLEMENT, settings, everything, true), null, kind);
  // An unlimited level only meets the site's caps
  const open = { ...gold, aiLessonsPerMonth: null };
  assert.equal(refusalFor('aiLesson', open, settings, { ...noUsage, userAiLessons: 1e6 }, false), null);
});

test('bookmarks, months and the narration estimate', () => {
  const gold = DEFAULT_SETTINGS.levels.Gold;
  assert.equal(canSaveAnother(gold, gold.savedLessons - 1, false), true);
  assert.equal(canSaveAnother(gold, gold.savedLessons, false), false);
  assert.equal(canSaveAnother(gold, 1e6, true), true);
  assert.equal(canSaveAnother({ ...gold, savedLessons: null }, 1e6, false), true);
  const { start, end } = monthWindow(new Date('2026-12-31T23:59:59.999Z'));
  assert.equal(start.toISOString(), '2026-12-01T00:00:00.000Z');
  assert.equal(end.toISOString(), '2027-01-01T00:00:00.000Z');
  assert.equal(monthWindow(new Date('2027-01-01T00:00:00.000Z')).start.toISOString(), '2027-01-01T00:00:00.000Z');
  assert.equal(narrationCostUsd(10_000, DEFAULT_SETTINGS), null, 'not priced until an Admin sets the price');
  assert.equal(narrationCostUsd(10_000, { ...DEFAULT_SETTINGS, narrationPricePer1000Chars: 0.3 }), 3);
});

test('the player’s keys: inside the player only, never over a field, a modifier or a button’s own Space', () => {
  const div = { tagName: 'DIV' };
  assert.equal(playerKeyAction({ key: ' ' }, div), 'toggle');
  assert.equal(playerKeyAction({ key: 'K' }, div), 'toggle');
  assert.equal(playerKeyAction({ key: 'j' }, div), 'previous');
  assert.equal(playerKeyAction({ key: 'l' }, div), 'next');
  assert.equal(playerKeyAction({ key: 'ArrowLeft' }, div), 'stepBack');
  assert.equal(playerKeyAction({ key: 'ArrowRight' }, div), 'stepForward');
  assert.equal(playerKeyAction({ key: 'Home' }, div), 'restart');
  assert.equal(playerKeyAction({ key: ' ' }, { tagName: 'BUTTON' }), null, 'a button’s Space clicks it');
  assert.equal(playerKeyAction({ key: 'k' }, { tagName: 'BUTTON' }), 'toggle');
  assert.equal(playerKeyAction({ key: 'ArrowLeft' }, { tagName: 'INPUT', type: 'range' }), null, 'the timeline seeks itself');
  assert.equal(playerKeyAction({ key: 'k' }, { tagName: 'TEXTAREA' }), null);
  assert.equal(playerKeyAction({ key: 'k' }, { tagName: 'DIV', isContentEditable: true }), null);
  assert.equal(playerKeyAction({ key: 'l', metaKey: true }, div), null);
  assert.equal(playerKeyAction({ key: 'x' }, div), null);
});

const read = (file) => readFileSync(file, 'utf8');

test('one rule decides access everywhere, from the Admin page’s entitlements', () => {
  assert.doesNotMatch(read('src/lib/roles.ts'), /canUseVisualCoaching/, 'no second rule in roles.ts');
  assert.match(read('src/app/api/visual-coaching/guard.ts'), /visualCoachingEntitlement\(user\)[\s\S]*if \(!entitlement\.access\) return null/);
  assert.match(read('src/app/visual-coaching/page.tsx'), /if \(!entitlement\.access\) notFound\(\)/);
  assert.match(read('src/app/layout.tsx'), /canUseVisualCoachingNow\(user\)/);
  assert.match(read('src/app/my-dashboard/page.tsx'), /canUseVisualCoachingNow\(user\)/);
  assert.match(read('src/app/api/voice/conversation-token/route.ts'), /visualCoachingEntitlement\(user\)\)\.entitlement\.coach/);
});

test('the costly parts check the entitlements before any AI or speech call', () => {
  const before = (file, check, call) => {
    const s = read(file);
    assert.ok(s.indexOf(check) > 0, `${file}: ${check}`);
    assert.ok(s.indexOf(check) < s.indexOf(call), `${file}: ${check} before ${call}`);
  };
  before('src/app/api/visual-coaching/generate/route.ts', "refusalResponse(ctx, 'aiLesson')", "aiRateLimit(request, 'visualLessonGenerator'");
  before('src/app/api/visual-coaching/narration/route.ts', "refusalResponse(ctx, 'narration')", "aiRateLimit(request, 'visualLessonNarration'");
  before('src/app/api/visual-coaching/coach/route.ts', '!ctx.entitlement.coach', 'quickCommands(');
  before('src/app/api/visual-coaching/coach/route.ts', "refusalResponse(ctx, 'coach')", "aiRateLimit(request, 'visualCoachingCoach'");
  before('src/app/api/visual-coaching/coach/voice/route.ts', "refusalResponse(ctx, 'coach')", 'transcribeRadio(');
  before('src/app/api/visual-coaching/saved/route.ts', 'canSaveAnother(', 'await setSaved(');
  // Templates switched off are left out where every lesson is assessed
  assert.match(read('src/lib/visualCoaching/lessonSource.ts'), /assessTemplates\(evidence\)\.filter\(\(a\) => !pair\.templates \|\| pair\.templates\.includes\(a\.template\)\)/);
});

test('the admin area is Admins only and never gives a driver’s name or email', () => {
  for (const file of ['src/app/api/admin/visual-coaching/route.ts', 'src/app/api/admin/visual-coaching/lessons/route.ts', 'src/app/api/admin/visual-coaching/lessons/[id]/route.ts']) {
    const s = read(file);
    assert.match(s, /isAdmin\(user\.role\)/, file);
    assert.match(s, /status: 404/, file);
    assert.doesNotMatch(s, /request\.(json|formData|text|arrayBuffer)\(/, file);
  }
  assert.match(read('src/app/admin/visual-coaching/page.tsx'), /if \(!user \|\| !isAdmin\(user\.role\)\) notFound\(\)/);
  const report = read('src/lib/visualCoaching/adminReport.ts');
  assert.doesNotMatch(report, /email_address|user_name/, 'account numbers only');
  assert.match(report, /expires_at > now\(\)/, 'expired lessons stay hidden');
  // Stored JSON is shown as text, never as markup
  assert.doesNotMatch(read('src/components/visualCoaching/VisualCoachingAdmin.tsx'), /dangerouslySetInnerHTML/);
});
