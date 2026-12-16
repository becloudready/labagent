import { expect, test } from '@playwright/test';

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

  // student: their cohorts and their GPU notebooks, with nothing to launch or manage
  await page.getByRole('link', { name: /Sign in as Student/ }).click();
  await expect(page).toHaveURL(/\/learner\/labs/);
  await expect(page.getByRole('heading', { name: 'My cohorts' })).toBeVisible();
  await expect(page.getByText('You are not in a cohort yet')).toBeVisible();
  const nav = page.getByRole('navigation');
  await expect(nav.getByRole('link')).toHaveCount(2);                                      // My cohorts and My GPU instances, nothing else
  await expect(nav.getByRole('link', { name: 'My cohorts' })).toBeVisible();
  await expect(nav.getByRole('link', { name: 'My GPU instances' })).toBeVisible();
  await page.goto('/learner/catalog');
  await expect(page).toHaveURL(/\/learner\/labs/);                                          // the catalog is for trainers
  await page.goto('/instructor/gpu');
  await expect(page).toHaveURL(/\/learner\/labs/);                                          // and so is the GPU page
});

test('an unknown test user is refused', async ({ request }) => {
  expect((await request.get('/api/dev-login?user=root', { maxRedirects: 0 })).status()).toBe(400);
});
