import { expect, test, type Browser, type Page } from '@playwright/test';

const TRAINER = 'cora@example.com';
const LEARNER = 'lia@example.com';
const OTHER = 'zed.person@example.com';

async function signIn(browser: Browser, role: string, email: string) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(`/api/dev-login?role=${role}&email=${email}`);
  return { ctx, page };
}
const shot = (page: Page, name: string) => process.env.E2E_SHOTS ? page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png`, fullPage: true }) : Promise.resolve();
const local = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);

// Cohorts are switched off by default (lib/features.ts). Run with NEXT_PUBLIC_COHORTS=1 to test them.
test.skip(process.env.NEXT_PUBLIC_COHORTS !== '1', 'cohorts are switched off');

test('a cohort with two labs: a GPU session is started for the cohort and every learner opens their own link', async ({ browser }) => {
  const learner = await signIn(browser, 'learner', LEARNER);          // signs in first so the enrollment links to this person
  const trainer = await signIn(browser, 'trainer', TRAINER);
  const page = trainer.page;

  // 1. one class, two labs: the Browser IDE (already ticked) and the GPU lab
  await page.goto('/instructor/cohorts/new');
  await page.getByLabel('Name').fill('Two labs');
  await page.getByRole('checkbox', { name: /GPU notebooks/ }).check();
  await page.getByLabel('Starts').fill(local(new Date(Date.now() - 3600_000)));
  await page.getByLabel('Ends').fill(local(new Date(Date.now() + 7 * 86400_000)));
  await page.getByLabel(/Budget cap/).fill('100');
  await page.getByLabel(/Hours cap/).fill('4');
  await page.getByLabel('Learners').fill(`${LEARNER}\n${OTHER}`);
  await page.getByRole('button', { name: 'Create cohort' }).click();
  await expect(page.getByRole('heading', { name: 'Two labs' })).toBeVisible();
  const classUrl = page.url();

  // 2. the class page has a section per lab; the IDE launches from its section, the GPU lab from the GPU page
  const ide = page.getByRole('region', { name: /Browser IDE/ });
  const gpu = page.getByRole('region', { name: /GPU notebooks/ });
  await expect(ide.getByRole('button', { name: /Launch .* for all/ })).toBeVisible();
  await expect(gpu.getByRole('button', { name: 'Start GPU session' })).toBeVisible();
  await expect(gpu.getByRole('button', { name: /Launch/ })).toHaveCount(0);

  // 3. the learner sees the class right away, but none of its labs until the trainer starts one: nothing says "Not started"
  await learner.page.goto('/learner/labs');
  const cls = learner.page.getByRole('region', { name: 'Cohort Two labs' });
  await expect(cls.getByRole('heading', { name: 'Two labs' })).toBeVisible();
  await expect(cls.getByRole('region', { name: /Browser IDE/ })).toHaveCount(0);
  await expect(cls.getByRole('region', { name: /GPU notebooks/ })).toHaveCount(0);
  await expect(learner.page.getByText('Not started')).toHaveCount(0);

  // 4. the GPU form is for this class: the learner count is the class, nothing to type
  await gpu.getByRole('button', { name: 'Start GPU session' }).click();
  await expect(page.getByLabel('Start for')).toHaveValue(/.+/);
  await expect(page.getByLabel('Learners')).toHaveValue('2');
  await expect(page.getByLabel('Learners')).toBeDisabled();
  await page.getByRole('button', { name: 'Launch', exact: true }).click();
  const row = page.getByRole('region', { name: 'Instances', exact: true }).getByRole('row', { name: /NVIDIA H100/ });
  await expect(row.getByText('Running')).toBeVisible({ timeout: 30_000 });
  await expect(row).toContainText('7 notebooks');                                           // every slice of the GPU is started, so late joiners can be given one
  await expect(row).toContainText('Two labs');
  await row.getByRole('button', { name: 'Notebook links' }).click();
  await expect(page.getByRole('listitem', { name: LEARNER })).toContainText('http://127.0.0.1:9/lab-01/lab?token=fake-token-lab-01');
  await expect(page.getByRole('listitem', { name: OTHER })).toContainText('http://127.0.0.1:9/lab-02/lab?token=fake-token-lab-02');
  await page.getByRole('button', { name: 'Done' }).click();

  // 5. the learner finds their own lab under My classes and opens it with their own token, not the other learner's
  await learner.ctx.route('http://127.0.0.1:9/**', route => route.fulfill({ body: 'lab', contentType: 'text/html' }));
  await learner.page.goto('/learner/labs');
  const mine = learner.page.getByRole('region', { name: /GPU notebooks/ });
  await expect(mine.getByText('Running')).toBeVisible({ timeout: 15_000 });
  await expect(mine.getByText('JupyterLab address')).toBeVisible();
  await expect(mine).toContainText('/lab-01/lab');                                      // their own address, without the token in the page
  await expect(mine).not.toContainText('fake-token');
  const [popup] = await Promise.all([learner.page.waitForEvent('popup'), mine.getByRole('button', { name: /^Open/ }).click()]);
  await popup.waitForURL(/127\.0\.0\.1:9\/lab-01\/lab\?token=/);
  expect(popup.url()).toBe('http://127.0.0.1:9/lab-01/lab?token=fake-token-lab-01');

  // 6. the class page shows the GPU lab running for both learners, and offers each one's own Open
  await page.goto(page.url().includes('/instructor/gpu') ? '/instructor/cohorts' : page.url());
  await page.getByRole('link', { name: 'Two labs' }).click();
  await expect(page.getByRole('region', { name: /GPU notebooks/ }).getByRole('row', { name: new RegExp(OTHER) }).getByText('Running')).toBeVisible();

  // 6b. the slot table: both learners hold a slot (lia opened hers), and a learner who joins later is given one from the table
  const late = await signIn(browser, 'learner', 'late.joiner@example.com');
  await page.getByLabel('Add learners').fill('late.joiner@example.com');
  await page.getByRole('button', { name: 'Add learners' }).click();
  await expect(page.getByRole('heading', { name: 'Learners (3)' })).toBeVisible();
  await page.goto('/instructor/gpu');
  await page.getByRole('region', { name: 'Instances', exact: true }).getByRole('row', { name: /NVIDIA H100/ }).getByRole('link', { name: 'Slots' }).click();
  await expect(page.getByRole('heading', { name: /: slots/ })).toBeVisible();
  await expect(page.getByRole('row', { name: /lab-01/ })).toContainText(LEARNER);
  await expect(page.getByRole('row', { name: /lab-01/ })).toContainText('Opened');
  await expect(page.getByRole('row', { name: /lab-02/ })).toContainText('Not opened yet');
  await expect(page.getByRole('img', { name: /^Slot usage:/ })).toBeVisible();                   // the segmented bar, with its table view for screen readers
  await page.getByRole('button', { name: /Give every waiting learner a slot \(1\)/ }).click();
  // (a free slot's dropdown lists the waiting learner too, so wait for the state that only exists once the slot is given: nobody is waiting any more)
  await expect(page.getByRole('button', { name: 'Give every waiting learner a slot', exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('row', { name: /lab-03/ })).toContainText('Not opened yet');
  await expect(page.getByRole('row', { name: /lab-03/ }).getByRole('button', { name: 'Take back' })).toBeVisible();
  await shot(page, 'gpu-slots');
  await late.ctx.route('http://127.0.0.1:9/**', route => route.fulfill({ body: 'lab', contentType: 'text/html' }));
  await late.page.goto('/learner/labs');
  await expect(late.page.getByRole('region', { name: /GPU notebooks/ })).toContainText('/lab-03/lab', { timeout: 15_000 });
  await shot(late.page, 'learner-my-classes');

  // 6b2. the trainer writes how to sign in once, and students read it on their class card
  await page.goto(classUrl);
  await page.getByLabel('Instructions', { exact: true }).fill('1. Click Open on the GPU card.\n2. Start with Start-here.ipynb.');
  await page.getByRole('button', { name: 'Save instructions' }).click();
  await expect(page.getByText(/Saved\. Students see it/)).toBeVisible();
  await late.page.goto('/learner/labs');
  await expect(late.page.getByText('How to get started')).toBeVisible();
  await expect(late.page.getByText(/Start with Start-here\.ipynb/)).toBeVisible();

  // 6c. take lia out of the class while the machine runs: her slot is retired (she opened it), the machine keeps running, the VM is destroyed later
  await page.goto(classUrl);
  await page.getByRole('checkbox', { name: `Select ${LEARNER}` }).check();
  await page.getByRole('button', { name: /Remove selected \(1\)/ }).click();
  await expect(page.getByText(/retired/)).toBeVisible();
  await page.getByRole('button', { name: 'Remove 1 learner' }).click();
  await expect(page.getByRole('heading', { name: 'Learners (2)' })).toBeVisible();
  await page.goto('/instructor/gpu');
  await expect(page.getByRole('region', { name: 'Instances', exact: true }).getByRole('row', { name: /NVIDIA H100/ }).getByText('Running')).toBeVisible();
  await page.getByRole('region', { name: 'Instances', exact: true }).getByRole('row', { name: /NVIDIA H100/ }).getByRole('link', { name: 'Slots' }).click();
  await expect(page.getByRole('row', { name: /lab-01/ })).toContainText('Retired');

  // 7. the instructor destroys the session from the GPU page
  await page.goto('/instructor/gpu');
  await page.getByRole('region', { name: 'Instances', exact: true }).getByRole('row', { name: /NVIDIA H100/ }).getByRole('button', { name: 'Destroy' }).click();
  await page.getByRole('button', { name: 'Destroy 1 lab' }).click();
  await expect(page.getByText('No GPU instances')).toBeVisible({ timeout: 30_000 });

  await trainer.ctx.close(); await learner.ctx.close(); await late.ctx.close();
});
