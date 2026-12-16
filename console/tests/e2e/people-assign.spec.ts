import { join } from 'node:path';
import { expect, test } from '@playwright/test';

const fixture = (name: string) => join(process.cwd(), 'tests', 'fixtures', name);
const local = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);

// Cohorts are switched off by default (lib/features.ts). Run with NEXT_PUBLIC_COHORTS=1 to test them.
test.skip(process.env.NEXT_PUBLIC_COHORTS !== '1', 'cohorts are switched off');

test('an admin imports people from an Excel file, ticks them and adds them to a cohort, then adds a cohort list from Excel', async ({ browser }) => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto('/api/dev-login?role=super_admin&email=root.admin@example.com');

  // 1. a class to put people in
  await page.goto('/instructor/cohorts/new');
  await page.getByLabel('Name').fill('From the directory');
  await page.getByLabel('Starts').fill(local(new Date(Date.now() - 3600_000)));
  await page.getByLabel('Ends').fill(local(new Date(Date.now() + 7 * 86400_000)));
  await page.getByLabel(/Budget cap/).fill('100');
  await page.getByLabel(/Hours cap/).fill('4');
  await page.getByRole('button', { name: 'Create cohort' }).click();
  await expect(page.getByRole('heading', { name: 'From the directory' })).toBeVisible();
  const classPage = page.url();

  // 2. the People page takes an Excel file: columns by heading, in the file's own order
  await page.goto('/people');
  await page.getByRole('button', { name: 'Add from list' }).click();
  await page.locator('input[type=file]').setInputFiles(fixture('people.xlsx'));
  await expect(page.getByLabel('List')).toHaveValue(/Employee ID,Surname,Given name,Work email/);
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(page.getByRole('cell', { name: /^Ruth Okafor, Jr ruth\.okafor@example\.com/ })).toBeVisible();       // the surname holds a comma and survived the sheet

  // 3. tick two people and add them to the class
  await page.getByRole('checkbox', { name: 'Select ruth.okafor@example.com' }).check();
  await page.getByRole('checkbox', { name: 'Select sam.petrov@example.com' }).check();
  await expect(page.getByText('2 people selected')).toBeVisible();
  await page.getByRole('button', { name: 'Add to cohort' }).click();
  const choose = page.getByLabel('Cohort', { exact: true });
  await choose.selectOption(await choose.locator('option', { hasText: 'From the directory' }).getAttribute('value') ?? '');
  await page.getByRole('button', { name: 'Add 2 people' }).click();
  await expect(page.getByText(/2 added to From the directory/)).toBeVisible();

  // 4. they are on the class, and a class list from Excel adds the rest
  await page.goto(classPage);
  await expect(page.getByRole('heading', { name: 'Learners (2)' })).toBeVisible();
  const roster = page.getByRole('list', { name: 'Cohort roster' });
  await expect(roster).toContainText('ruth.okafor@example.com');
  await expect(roster).toContainText('sam.petrov@example.com');
  await page.locator('input[type=file]').setInputFiles(fixture('learners.xlsx'));
  await expect(page.getByLabel('Add learners')).toHaveValue('ada.lovelace@example.com\ngrace@example.com\nalan@example.com');   // only the emails, once each, first sheet only
  await page.getByRole('button', { name: 'Add learners' }).click();
  await expect(page.getByRole('heading', { name: 'Learners (5)' })).toBeVisible();
  await expect(roster).toContainText('alan@example.com');
  await expect(roster).not.toContainText('ignored@example.com');

  await ctx.close();
});
