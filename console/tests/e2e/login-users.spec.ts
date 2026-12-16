import { expect, test } from '@playwright/test';

const COHORTS = process.env.NEXT_PUBLIC_COHORTS === '1';                                    // lib/features.ts: off by default
const LEARNER_HOME = COHORTS ? /\/learner\/labs/ : /\/learner\/gpu/;

test('the login page offers a super admin and a student, and the student sees only how to sign in to their labs', async ({ page }) => {
  await page.goto('/login');
  await expect(page.getByRole('link', { name: /Sign in as Super admin/ })).toContainText('superadmin@labagent.test');
  await expect(page.getByRole('link', { name: /Sign in as Student/ })).toContainText('student@labagent.test');

  // super admin: the full navigation, then sign out (the test-user switcher was replaced by Sign out)
  await page.getByRole('link', { name: /Sign in as Super admin/ }).click();
  await expect(page).toHaveURL(/\/admin\/overview/);
  await expect(page.getByRole('link', { name: 'GPU instances', exact: true })).toBeVisible();
  await page.locator('header').getByRole('button', { name: 'Sign out' }).click();      // the header button: the sidebar one can sit under the fold
  await expect(page).toHaveURL(/\/login/);

  // student: their GPU notebooks (and their cohorts, while cohorts are on), with nothing to launch or manage
  await page.getByRole('link', { name: /Sign in as Student/ }).click();
  await expect(page).toHaveURL(LEARNER_HOME);
  const nav = page.getByRole('navigation');
  if (COHORTS) {
    await expect(page.getByRole('heading', { name: 'My cohorts' })).toBeVisible();
    await expect(page.getByText('You are not in a cohort yet')).toBeVisible();
  } else {
    await expect(page.getByRole('heading', { name: 'My GPU instances' })).toBeVisible();
    await expect(page.getByText('Nothing is assigned to you yet')).toBeVisible();
    await page.goto('/learner/labs');
    await expect(page).toHaveURL(LEARNER_HOME);                                             // the cohorts page is switched off
  }
  await expect(nav.getByRole('link')).toHaveCount(COHORTS ? 2 : 1);                         // My GPU instances (and My cohorts), nothing else
  await expect(nav.getByRole('link', { name: 'My cohorts' })).toHaveCount(COHORTS ? 1 : 0);
  await expect(nav.getByRole('link', { name: 'My GPU instances' })).toBeVisible();
  await page.goto('/learner/catalog');
  await expect(page).toHaveURL(LEARNER_HOME);                                               // the catalog is for trainers
  await page.goto('/instructor/gpu');
  await expect(page).toHaveURL(LEARNER_HOME);                                               // and so is the GPU page
});

test('an unknown test user is refused', async ({ request }) => {
  expect((await request.get('/api/dev-login?user=root', { maxRedirects: 0 })).status()).toBe(400);
});
