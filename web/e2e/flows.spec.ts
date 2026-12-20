import { expect, test, type Page } from '@playwright/test';

// Uses the demo data from `npm run seed` (synthetic). Manual workflow only, not a merge gate.
const PASSWORD = 'Demo-Passw0rd-2026!';
async function login(page: Page, email: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: /log in/i }).click();
  await page.waitForURL(/\/orgs\/[0-9a-f-]{36}/, { timeout: 15_000 });
}

test('unauthenticated users are redirected to login', async ({ page }) => {
  await page.goto('/orgs');
  await expect(page).toHaveURL(/\/login/);
});

test('admin sees the dashboard, claims queue and audit trail', async ({ page }) => {
  await login(page, 'admin@insurecore.test');
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
  await expect(page.getByText('Active policies')).toBeVisible();
  await page.getByRole('link', { name: 'Claims' }).first().click();
  await expect(page.getByRole('table', { name: 'Claims' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Audit trail' })).toBeVisible();
});

test('policyholder only gets self-service navigation', async ({ page }) => {
  await login(page, 'holder@insurecore.test');
  await expect(page.getByRole('link', { name: 'Audit trail' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Reports' })).toHaveCount(0);
  await page.goto(page.url() + '/reports');
  await expect(page.getByText(/not available for your role/i)).toBeVisible();
});
