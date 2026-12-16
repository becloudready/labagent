import { expect, test, type Browser } from '@playwright/test';

const TRAINER = 'tess@example.com';
const LEARNER = 'ada.late@example.com';

async function signIn(browser: Browser, role: string, email: string) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(`/api/dev-login?role=${role}&email=${email}`);
  return { ctx, page };
}
const local = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);

// Cohorts are switched off by default (lib/features.ts). Run with NEXT_PUBLIC_COHORTS=1 to test them.
test.skip(process.env.NEXT_PUBLIC_COHORTS !== '1', 'cohorts are switched off');

test('a trainer adds a learner to a cohort that exists and removes them again', async ({ browser }) => {
  const learner = await signIn(browser, 'learner', LEARNER);          // signs in first, so adding them links the enrollment at once
  const trainer = await signIn(browser, 'trainer', TRAINER);
  const page = trainer.page;

  // 1. a class with nobody in it
  await page.goto('/instructor/cohorts/new');
  await page.getByLabel('Name').fill('Added later');
  await page.getByLabel('Starts').fill(local(new Date(Date.now() - 3600_000)));
  await page.getByLabel('Ends').fill(local(new Date(Date.now() + 7 * 86400_000)));
  await page.getByLabel(/Budget cap/).fill('100');
  await page.getByLabel(/Hours cap/).fill('4');
  await page.getByRole('button', { name: 'Create cohort' }).click();
  await expect(page.getByRole('heading', { name: 'Added later' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Learners (0)' })).toBeVisible();

  // 3. the trainer pastes two emails, one of them twice; a typo is refused and nothing is added
  const add = page.getByRole('button', { name: 'Add learners' });
  await expect(add).toBeDisabled();
  await page.getByLabel('Add learners').fill('not-an-email@');
  await add.click();
  await expect(page.getByText(/not valid emails/)).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Learners (0)' })).toBeVisible();
  await page.getByLabel('Add learners').fill(`${LEARNER}\nsecond.person@example.com, ${LEARNER}`);
  await add.click();
  await expect(page.getByRole('heading', { name: 'Learners (2)' })).toBeVisible();
  const roster = page.getByRole('list', { name: 'Cohort roster' });
  await expect(roster).toContainText(LEARNER);
  await expect(roster).toContainText('second.person@example.com');
  await expect(roster.getByText('not signed in yet')).toHaveCount(1);              // only the second person has never signed in

  // 4. the trainer removes the learner again
  await page.getByRole('checkbox', { name: `Select ${LEARNER}` }).check();
  await expect(page.getByText('1 selected')).toBeVisible();
  await page.getByRole('button', { name: /Remove selected \(1\)/ }).click();
  await expect(page.getByText(/leaves this cohort and no longer sees it/)).toBeVisible();
  await page.getByRole('button', { name: 'Remove 1 learner' }).click();
  await expect(page.getByRole('heading', { name: 'Learners (1)' })).toBeVisible();
  await expect(roster).not.toContainText(LEARNER);

  // 5. several at once: add two more, select everyone, remove them all
  await page.getByLabel('Add learners').fill('third.person@example.com\nfourth.person@example.com');
  await add.click();
  await expect(page.getByRole('heading', { name: 'Learners (3)' })).toBeVisible();
  await page.getByRole('checkbox', { name: 'Select everyone' }).check();
  await expect(page.getByText('3 selected')).toBeVisible();
  await page.getByRole('button', { name: /Remove selected \(3\)/ }).click();
  await page.getByRole('button', { name: 'Remove 3 learners' }).click();
  await expect(page.getByRole('heading', { name: 'Learners (0)' })).toBeVisible();

  await learner.ctx.close(); await trainer.ctx.close();
});
