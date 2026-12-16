import { expect, test, type Browser } from '@playwright/test';

const INSTRUCTOR = 'ina@example.com';
const LEARNER = 'lee@example.com';

async function signIn(browser: Browser, role: string, email: string) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(`/api/dev-login?role=${role}&email=${email}`);
  return { ctx, page };
}

const local = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);

test('instructor creates a cohort and launches it, the learner sees the link, the instructor destroys it', async ({ browser }) => {
  test.skip(process.env.NEXT_PUBLIC_COHORTS !== '1', 'cohorts are switched off (lib/features.ts)');
  const learner = await signIn(browser, 'learner', LEARNER);        // signs in first so the enrollment links to this person
  await expect(learner.page).toHaveURL(/\/learner\/labs/);         // a learner's home is how to sign in to their labs, nothing else

  const ins = await signIn(browser, 'trainer', INSTRUCTOR);
  const page = ins.page;
  await expect(page).toHaveURL(/\/instructor\/cohorts/);
  await expect(page.getByText('No cohorts yet')).toBeVisible();

  // 1. create the cohort
  await page.getByRole('link', { name: 'New cohort' }).click();
  await page.getByLabel('Name').fill('October RAG');
  await page.getByLabel('Starts').fill(local(new Date(Date.now() - 3600_000)));
  await page.getByLabel('Ends').fill(local(new Date(Date.now() + 7 * 86400_000)));
  await page.getByLabel(/Budget cap/).fill('10');
  await page.getByLabel(/Hours cap/).fill('4');
  await page.getByLabel('Learners').fill(`${LEARNER}\nnew.person@example.com`);
  await page.getByRole('button', { name: 'Create cohort' }).click();
  await expect(page.getByRole('heading', { name: 'October RAG' })).toBeVisible();
  await expect(page.getByRole('table').getByText(LEARNER)).toBeVisible();          // the roster above the table lists them too

  // 2. bulk launch, behind a confirm dialog
  await page.getByRole('button', { name: 'Launch all' }).click();
  await expect(page.getByText(/starts labs for the learners in October RAG/)).toBeVisible();
  await page.getByRole('button', { name: /^Launch \d+ labs?$/ }).click();
  const row = page.getByRole('row', { name: new RegExp(LEARNER) });
  await expect(row.getByText('Running')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('row', { name: /new.person/ }).getByText('Running')).toBeVisible();

  // 3. the learner sees the link and can show the password; nobody else's
  await learner.page.goto('/learner/labs');
  const mine = learner.page.getByRole('region', { name: /Browser IDE lab/ });
  await expect(mine.getByText('Running')).toBeVisible({ timeout: 15_000 });
  await expect(mine.getByText('Lab address')).toBeVisible();
  await expect(mine.getByRole('link', { name: 'Open the lab' })).toHaveAttribute('href', /^http:\/\/127\.0\.0\.1:9\//);
  await expect(mine.getByRole('button', { name: /Extend|Destroy|Log/ })).toHaveCount(0);        // a learner only signs in: the trainer runs the lab
  await expect(learner.page.getByRole('link', { name: /Templates/ })).toHaveCount(0);
  await mine.getByRole('button', { name: 'Show password' }).click();
  await expect(learner.page.getByText(/^fake-pass-e/)).toBeVisible();
  await learner.page.getByRole('button', { name: 'Done' }).click();

  // 4. the instructor destroys that one lab: the confirm names the count
  await row.getByRole('checkbox').check();
  await page.getByRole('button', { name: /Destroy selected \(1\)/ }).click();
  await expect(page.getByText(/destroys 1 lab and removes/)).toBeVisible();
  await page.getByRole('button', { name: 'Destroy 1 lab' }).click();
  await expect(row.getByText('No lab')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('row', { name: /new.person/ }).getByText('Running')).toBeVisible();      // the other learner is untouched

  // 5. the learner still sees the class, and its lab now says it has been shut down (no address left to use)
  await learner.page.goto('/learner/labs');
  const after = learner.page.getByRole('region', { name: 'Cohort October RAG' }).getByRole('region', { name: /Browser IDE lab/ });
  await expect(after).toContainText('This lab has been shut down');
  await expect(after.getByText('Lab address')).toHaveCount(0);

  await ins.ctx.close();
  await learner.ctx.close();
});

test('a learner cannot open instructor or admin pages', async ({ browser }) => {
  const l = await signIn(browser, 'learner', 'other.learner@example.com');
  await l.page.goto('/instructor/cohorts');
  await expect(l.page).toHaveURL(/\/learner/);
  await l.page.goto('/admin/jobs');
  await expect(l.page).toHaveURL(/\/learner/);
  const res = await l.page.request.get('/api/jobs');
  expect(res.status()).toBe(403);
  await l.ctx.close();
});
