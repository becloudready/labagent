import { expect, test, type Browser } from '@playwright/test';

const COHORTS = process.env.NEXT_PUBLIC_COHORTS === '1';                                    // lib/features.ts: off by default
const LEARNER_HOME = COHORTS ? /\/learner\/labs/ : /\/learner\/gpu/;

async function signIn(browser: Browser, role: string, email: string) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(`/api/dev-login?role=${role}&email=${email}`);
  return { ctx, page };
}

test('admin builds the directory, the manager sees only their team, the learner cannot open it', async ({ browser }) => {
  const mgr = await signIn(browser, 'manager', 'mia@example.com');
  await expect(mgr.page).toHaveURL(/\/manager\/team/);
  await expect(mgr.page.getByText('No one reports to you yet')).toBeVisible();

  const admin = await signIn(browser, 'super_admin', 'ada@example.com');
  const page = admin.page;
  await page.goto('/admin/departments');
  await page.getByRole('button', { name: 'Add department' }).click();
  await page.getByLabel('Name').fill('Engineering');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('heading', { name: 'Engineering' })).toBeVisible();

  await page.goto('/people');
  await page.getByRole('button', { name: 'Add from list' }).click();
  await page.locator('textarea').fill('alice@example.com, Alice, Wong, Engineering, mia@example.com, Engineer\nben@example.com, Ben, Ortiz, Operations, other@example.com, Analyst');
  await page.getByRole('button', { name: 'Import' }).click();
  await expect(page.getByRole('cell', { name: /^Alice Wong alice@example.com/ })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Operations' })).toBeVisible();          // created by the import
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/people-admin.png`, fullPage: true });

  await mgr.page.goto('/manager/team?x=1');
  await expect(mgr.page.getByText('Alice Wong')).toBeVisible();
  await expect(mgr.page.getByText('Ben Ortiz')).toHaveCount(0);       // reports to someone else
  if (process.env.SHOTS) await mgr.page.screenshot({ path: `${process.env.SHOTS}/manager-team.png`, fullPage: true });

  const lrn = await signIn(browser, 'learner', 'lee@example.com');
  await lrn.page.goto('/people');
  await expect(lrn.page).toHaveURL(LEARNER_HOME);
  const res = await lrn.page.request.get('/api/people');
  expect(res.status()).toBe(404);
});
