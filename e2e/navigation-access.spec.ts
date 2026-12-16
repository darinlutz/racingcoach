import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import pg from 'pg';
import { POLICY_VERSIONS } from '../src/lib/policyVersions';

test('Support requires sign-in in the menu and Expert Laps follows paid membership', async ({ page }) => {
  const db = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL });
  const email = `nav-${randomUUID()}@example.test`;
  const nav = page.locator('nav').filter({ has: page.locator('a[href="/racing"]') });
  const support = nav.locator('a[href="/support"]');
  const expert = nav.locator('a[href="/expert-laps"]');
  await db.connect();
  try {
    await page.goto('/cookies');
    await page.getByRole('button', { name: 'Reject All' }).first().click();
    await expect(support).toHaveCount(0);
    await expect(expert).toHaveCount(0);
    await page.setViewportSize({ width: 390, height: 844 });
    await nav.getByRole('button', { name: 'Open menu' }).click();
    await expect(support).toHaveCount(0);
    await expect(expert).toHaveCount(0);
    const signup = await page.request.post('/api/auth/signup', { data: {
      userName: 'Nav Driver', emailAddress: email, password: 'correct-horse-9', preferredLanguage: 'en', acceptedPolicies: POLICY_VERSIONS,
    } });
    expect(signup.status()).toBe(201);
    await page.goto('/cookies');
    await nav.getByRole('button', { name: 'Open menu' }).click();
    await expect(support.filter({ visible: true })).toHaveCount(1);
    await expert.filter({ visible: true }).click();
    await expect(page).toHaveURL(/\/expert-laps$/);
    await expect(page.getByText('Bronze members do not have access to Expert Laps.', { exact: true })).toBeVisible();
    await page.getByRole('link', { name: 'Upgrade now', exact: true }).click();
    await expect(page).toHaveURL(/\/pricing$/);
    const target = await page.request.post('/api/coach/expert-laps/1/target');
    expect(target.status()).toBe(404);
    for (const level of ['Bronze', 'Silver', 'Gold']) {
      const card = page.getByRole('article').filter({ has: page.getByRole('heading', { name: level }) });
      await expect(card).toHaveCount(1);
      await expect(card.getByText('Expert Laps', { exact: true })).toHaveCount(level === 'Bronze' ? 0 : 1);
    }
    for (const level of ['Silver', 'Gold']) {
      await db.query('UPDATE racingcoach."Users" SET membership_level = $1 WHERE email_address = $2', [level, email]);
      await page.setViewportSize({ width: level === 'Silver' ? 390 : 1280, height: 844 });
      await page.goto('/expert-laps');
      await expect(page.getByRole('heading', { name: 'Expert Laps', level: 1, exact: true })).toBeVisible();
      if (level === 'Silver') await nav.getByRole('button', { name: 'Open menu' }).click();
      await expect(expert.filter({ visible: true })).toHaveCount(1);
      await expect(support.filter({ visible: true })).toHaveCount(1);
    }
  } finally {
    await db.end();
  }
});
