import { expect, test, type Browser } from '@playwright/test';

const COHORTS = process.env.NEXT_PUBLIC_COHORTS === '1';                                    // lib/features.ts: off by default
const LEARNER_HOME = COHORTS ? /\/learner\/labs/ : /\/learner\/gpu/;

async function signIn(browser: Browser, role: string, email: string) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(`/api/dev-login?role=${role}&email=${email}`);
  return { ctx, page };
}
const shot = (page: import('@playwright/test').Page, name: string) => process.env.E2E_SHOTS ? page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png`, fullPage: true }) : Promise.resolve();

test('one shared key needs no setup on the page, and an admin can still pin a key id', async ({ browser }) => {
  const gina = await signIn(browser, 'trainer', 'gina@example.com');
  await gina.page.goto('/instructor/gpu');
  await expect(gina.page.getByRole('button', { name: 'Launch', exact: true })).toBeEnabled();      // no key id to enter first
  await expect(gina.page.getByRole('heading', { name: 'SSH key' })).toHaveCount(0);            // the key panel is for admins

  const ada = await signIn(browser, 'super_admin', 'ada@example.com');
  await ada.page.goto('/instructor/gpu');
  await expect(ada.page.getByRole('heading', { name: 'SSH key' })).toBeVisible();
  await expect(ada.page.getByText(/The shared key on the console's machine/)).toBeVisible();
  await expect(ada.page.getByText(/not a cloud account.s default key/)).toBeVisible();
  await ada.page.getByLabel('SSH key id').fill('key-1');
  await ada.page.getByRole('button', { name: 'Save' }).click();
  await expect(ada.page.getByText(/\(set on this page;/)).toBeVisible();
  await shot(ada.page, 'gpu-key-panel');

  await gina.ctx.close(); await ada.ctx.close();
});

test('an instructor launches a GPU lab from one prefilled form and hands out each notebook link on its own', async ({ browser }) => {
  const { ctx, page } = await signIn(browser, 'trainer', 'gina@example.com');
  await page.getByRole('link', { name: 'GPU instances' }).click();
  await expect(page.getByRole('heading', { name: 'GPU instances' })).toBeVisible();

  // The form is already filled in: H100, one slice of 10 GB per learner, seven learners, anywhere.
  await expect(page.getByRole('button', { name: /NVIDIA H100/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByLabel('Notebooks')).toHaveValue('7');
  await expect(page.getByLabel('Memory per notebook')).toHaveValue('1g.10gb');
  await expect(page.getByLabel('Location')).toHaveValue('any');
  await expect(page.getByText(/Costs at most \$20\.00/)).toBeVisible();
  await expect(page.getByLabel('Cloud provider')).toHaveValue('auto');            // the cheapest cloud unless an admin picks one
  // Only clouds that have a key here, and only GPUs someone offers right now (the fake has H100, RTX 5090 and L40S on Shadeform).
  await expect(page.getByLabel('Cloud provider').locator('option')).toHaveText(['Cheapest (automatic)', 'Shadeform']);
  await expect(page.getByRole('button', { name: /L40S/ })).toBeVisible();
  // Before launching, the exact machine: provider, vendor, region, instance type and price.
  const machine = page.getByRole('region', { name: 'Machine' });
  await expect(machine.getByRole('row').nth(1)).toContainText('Shadeform');
  await expect(machine.getByRole('row').nth(1)).toContainText('via scaleway');
  await expect(machine.getByRole('row').nth(1)).toContainText('France, Paris');
  await expect(machine.getByRole('row').nth(1)).toContainText('$0.73');
  await shot(page, 'gpu-form');

  // The RTX option starts small and says it is shared.
  await page.getByRole('button', { name: /NVIDIA RTX 5090/ }).click();
  await expect(page.getByLabel('Notebooks')).toHaveValue('4');
  await expect(page.getByText(/no isolation/i)).toBeVisible();
  await shot(page, 'gpu-form-rtx');
  await page.getByRole('button', { name: /NVIDIA H100/ }).click();

  await page.getByLabel('Notebooks').fill('3');
  await page.getByLabel('Location').selectOption('europe');
  await page.getByRole('button', { name: 'Launch', exact: true }).click();

  const row = page.getByRole('region', { name: 'Instances', exact: true }).getByRole('row', { name: /NVIDIA H100/ });
  await expect(row.getByText('Running')).toBeVisible({ timeout: 30_000 });
  await expect(row).toContainText('3 notebooks, 10 GB each');
  await expect(row).toContainText('Paris, France');
  await expect(row).toContainText('$2.73/h');
  await shot(page, 'gpu-sessions');

  await row.getByRole('button', { name: 'Notebook links' }).click();
  // One row per notebook, named for what it is, each copied on its own
  await expect(page.getByRole('listitem', { name: 'Notebook 1' })).toContainText('http://127.0.0.1:9/lab-01/lab?token=fake-token-lab-01');
  await expect(page.getByRole('listitem', { name: 'Notebook 3' })).toContainText('http://127.0.0.1:9/lab-03/lab?token=fake-token-lab-03');
  await expect(page.getByRole('dialog').filter({ hasText: 'Notebook links' }).getByText(/learner/i)).toHaveCount(0);
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.getByRole('button', { name: 'Copy Notebook 3 link' }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('http://127.0.0.1:9/lab-03/lab?token=fake-token-lab-03');
  await shot(page, 'gpu-links');
  await page.getByRole('button', { name: 'Done' }).click();

  // A GPU lab is not in the generic catalog, and a learner cannot open the page.
  await page.goto('/learner/catalog');
  await expect(page.getByText('GPU notebooks')).toHaveCount(0);

  await page.goto('/instructor/gpu');
  await page.getByRole('region', { name: 'Instances', exact: true }).getByRole('row', { name: /NVIDIA H100/ }).getByRole('button', { name: 'Destroy' }).click();
  await page.getByRole('button', { name: 'Destroy 1 lab' }).click();
  await expect(page.getByText('No GPU instances')).toBeVisible({ timeout: 30_000 });
  await ctx.close();
});

test('a learner is sent away from the GPU page and cannot start a GPU lab', async ({ browser }) => {
  const { ctx, page } = await signIn(browser, 'learner', 'gus@example.com');
  await page.goto('/instructor/gpu');
  await expect(page).toHaveURL(LEARNER_HOME);
  const r = await page.request.post('/api/gpu', { data: { card: 'h100', learners: 1, hours: 1, location: 'any' } });
  expect(r.status()).toBe(403);
  await ctx.close();
});

test('signing out ends the session', async ({ browser }) => {
  const { ctx, page } = await signIn(browser, 'trainer', 'hal@example.com');
  await expect(page).toHaveURL(COHORTS ? /\/instructor\/cohorts/ : /\/instructor\/gpu/);
  await page.getByRole('banner').getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login/);
  await page.goto('/instructor/cohorts');
  await expect(page).toHaveURL(/\/login/);              // the cookie is gone: the page sends you back to sign in
  const r = await page.request.get('/api/instances');
  expect(r.status()).toBe(401);
  await ctx.close();
});

test('a launch that fails says which key was used and that the GPU is gone, and a stuck one is destroyed by the console', async ({ browser }) => {
  const ada = await signIn(browser, 'super_admin', 'ada@example.com');
  const gina = await signIn(browser, 'trainer', 'gina@example.com');
  const setKey = async (id: string) => {
    await ada.page.goto('/instructor/gpu');
    await ada.page.getByLabel('SSH key id').fill(id);
    await ada.page.getByRole('button', { name: 'Save' }).click();
    await expect(ada.page.getByText(id, { exact: true })).toBeVisible();
  };
  const launch = async () => {
    await gina.page.goto('/instructor/gpu');
    if (!(await gina.page.locator('details#launch').evaluate(d => (d as HTMLDetailsElement).open))) await gina.page.getByText('Launch instance').click();   // closed once an instance exists
    await gina.page.getByRole('button', { name: 'Launch', exact: true }).click();          // waits for the GPU list and the machine to load
  };

  // The private file belongs to a different key: stopped before a GPU exists. Nothing is billing, and the page says why.
  await setKey('bad-key');
  await launch();
  const row = gina.page.getByRole('region', { name: 'Instances', exact: true }).getByRole('row', { name: /NVIDIA H100/ });
  await expect(row.getByText('Failed', { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(row).toContainText('is not the private half of key labagent-console');
  await expect(row).toContainText('The GPU was deleted. Nothing is billing.');
  // The reason for a failure is in the session's log, reached from Status, and the key panel does not repeat it.
  await row.getByRole('button', { name: 'Logs' }).click();
  await expect(gina.page.getByRole('heading', { name: 'Launch log: failed' })).toBeVisible();
  await expect(gina.page.getByText(/^Error: step 'preflight' failed: .*is not the private half of key labagent-console/)).toBeVisible();
  await gina.page.getByRole('button', { name: 'Close' }).click();
  await ada.page.reload();
  await expect(ada.page.getByRole('region', { name: 'SSH key' })).not.toContainText('private half');

  // A VM was rented, ssh failed, and labagent could not delete it: the console sends its own destroy, and the session goes away.
  await setKey('stuck-key');
  await launch();
  // Only the first failure is left on the page: the stuck one was destroyed by the console and disappears.
  await expect(async () => {
    await gina.page.reload();
    await expect(gina.page.getByRole('region', { name: 'Instances', exact: true }).getByRole('row', { name: /NVIDIA H100/ })).toHaveCount(1);
  }).toPass({ timeout: 60_000 });
  await ada.page.goto('/instructor/gpu');
  const panel = ada.page.getByRole('region', { name: 'SSH key' });
  await expect(panel).toContainText('labagent-console');
  await expect(panel).toContainText('SHA256:e2eFingerprint0000000000000000000000000000');
  await expect(panel).not.toContainText('cannot log in');                                                    // that is in the session's Logs
  await shot(ada.page, 'gpu-key-after-failure');
  await gina.ctx.close(); await ada.ctx.close();
});

test('the landing page shows what every provider has now, and a machine picked there opens Launch instance on it', async ({ browser }) => {
  const ada = await signIn(browser, 'super_admin', 'ada@example.com');
  await ada.page.goto('/admin/overview');
  const market = ada.page.getByRole('region', { name: 'Compute available now' });
  await expect(market.getByRole('group', { name: 'NVIDIA H100' })).toContainText('$0.73/gpu/h');      // the fake provider's cheapest H100
  await expect(market.getByRole('group', { name: 'L40S' })).toBeVisible();                          // no preset: it is on the list because someone offers it
  // Instances: every machine, filterable. Source is the company behind the aggregator's offer.
  await market.getByLabel('Source').selectOption('massedcompute');
  await market.getByLabel('Num GPUs').selectOption('8');
  const row = market.getByRole('row', { name: /8 x NVIDIA H100/ });
  await expect(row).toContainText('via massedcompute');
  await shot(ada.page, 'marketplace');
  await row.getByRole('link', { name: 'Launch' }).click();
  await expect(ada.page).toHaveURL(/\/instructor\/gpu\?card=h100&gpus=8/);
  const machine = ada.page.getByRole('region', { name: 'Machine' });
  await expect(machine.getByRole('radio', { checked: true })).toHaveAccessibleName(/massedcompute/);   // that machine, not the cheapest
  await ada.ctx.close();
});
