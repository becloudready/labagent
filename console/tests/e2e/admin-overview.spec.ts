import { expect, test, type Browser, type Page } from '@playwright/test';

const COHORTS = process.env.NEXT_PUBLIC_COHORTS === '1';                                    // lib/features.ts: off by default
const LEARNER_HOME = COHORTS ? /\/learner\/labs/ : /\/learner\/gpu/;
import { execSync } from 'child_process';

async function signIn(browser: Browser, role: string, email: string) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(`/api/dev-login?role=${role}&email=${email}`);
  return { ctx, page };
}
const shot = (page: Page, name: string) => process.env.E2E_SHOTS ? page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png`, fullPage: true }) : Promise.resolve();
const sql = (file: string) => execSync(`npx tsx scripts/apply-sql.ts ${file}`, { stdio: 'ignore', env: { ...process.env, CONSOLE_DB_PATH: '.e2e-state/console.sqlite' } });

test('the admin overview shows spend, slots and budgets, and is closed to a trainer', async ({ browser }) => {
  const ada = await signIn(browser, 'super_admin', 'ada.overview@example.com');       // signed in first: the demo history is filed under the first admin
  execSync('mkdir -p .data && npx tsx scripts/demo-dashboard-sql.ts > .data/e2e-demo.sql && npx tsx scripts/demo-dashboard-sql.ts --remove > .data/e2e-demo-remove.sql', { shell: '/bin/sh' });
  sql('.data/e2e-demo.sql');
  try {
    const page = ada.page;
    await page.goto('/admin/overview');
    await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
    await expect(page.getByText('Estimated spend, last 30 days')).toBeVisible();
    await expect(page.getByRole('img', { name: /^Estimated spend per day/ })).toBeVisible();
    await expect(page.getByRole('img', { name: /^Launches per day/ })).toBeVisible();
    await expect(page.getByText('Nebius', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('RAG Engineering, Cohort 4 (demo)')).toHaveCount(COHORTS ? 1 : 0);   // cohort budgets, shown only while cohorts are on
    await expect(page.getByText('Created cohort Fall GPU Bootcamp (demo)')).toBeVisible();    // recent activity, in plain words
    await page.getByText('Table view').first().click();
    await expect(page.getByRole('table').first()).toBeVisible();
    await page.setViewportSize({ width: 1440, height: 1900 });                              // tall enough that the fixed sidebar spans the whole page in a screenshot
    await shot(page, 'admin-overview');

    await page.getByRole('link', { name: '7 days' }).click();
    await expect(page).toHaveURL(/days=7/);
    await expect(page.getByText('Estimated spend, last 7 days')).toBeVisible();

    // the first thing an admin sees after signing in, and a way to reach it again
    await page.goto('/');
    await expect(page).toHaveURL(/\/admin\/overview/);
    await expect(page.getByRole('navigation').getByRole('link', { name: 'Overview' })).toBeVisible();

    // a trainer is sent away
    const tess = await signIn(browser, 'trainer', 'tess.overview@example.com');
    await tess.page.goto('/admin/overview');
    await expect(tess.page).not.toHaveURL(/\/admin\/overview/);
    await tess.ctx.close();
  } finally {
    sql('.data/e2e-demo-remove.sql');
  }
  await ada.ctx.close();
});

test('machine size: a trainer picks up to two GPUs, an admin can rent a full HGX machine and fit 50 learners', async ({ browser }) => {
  const tess = await signIn(browser, 'trainer', 'tess.size@example.com');
  await tess.page.goto('/instructor/gpu');
  const sizes = tess.page.getByLabel('Machine size');
  await expect(sizes.locator('option')).toHaveCount(2);                                       // 1 GPU and 2 GPUs, nothing bigger
  await expect(sizes).not.toContainText('HGX');
  await tess.ctx.close();

  const ada = await signIn(browser, 'super_admin', 'ada.size@example.com');
  const page = ada.page;
  await page.goto('/instructor/gpu');
  await page.getByLabel('Machine size').selectOption({ label: '8 GPUs, full HGX (56 notebooks)' });
  await expect(page.getByText('One JupyterLab each, up to 56 on 8 GPUs')).toBeVisible();
  await page.getByLabel('Notebooks').fill('57');
  await expect(page.getByText('1 to 56')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Launch', exact: true })).toBeDisabled();
  await page.getByLabel('Notebooks').fill('50');
  await expect(page.getByText(/50 notebooks on 8 NVIDIA H100s \(a full HGX machine\)/)).toBeVisible();
  await expect(page.getByText(/up to \$40\.00 an hour/)).toBeVisible();
  await shot(page, 'gpu-launch-hgx');
  await page.getByRole('button', { name: 'Launch', exact: true }).click();
  const row = page.getByRole('region', { name: 'Instances', exact: true }).getByRole('row', { name: /8 x NVIDIA H100/ });
  await expect(row.getByText('Running')).toBeVisible({ timeout: 30_000 });
  await expect(row).toContainText('full HGX');
  await expect(row).toContainText('50 notebooks');

  await row.getByRole('button', { name: 'Destroy' }).click();
  await page.getByRole('button', { name: 'Destroy 1 lab' }).click();
  await expect(page.getByRole('region', { name: 'Instances', exact: true }).getByRole('row', { name: /8 x NVIDIA H100/ })).toHaveCount(0, { timeout: 30_000 });
  await ada.ctx.close();
});
