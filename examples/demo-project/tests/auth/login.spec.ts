// Synthetic demo spec. Not run: it has the titles of the demo results (scripts/demo-results.ts),
// so flaky --ai can quote the test source.
import { test, expect } from '@playwright/test';

test.describe('login', () => {
  test('signs in', async ({ page }) => {
    await page.goto('/login');
    await page.getByLabel('Email').fill('demo-user@example.test');
    await page.getByLabel('Password').fill(process.env.DEMO_PASSWORD ?? '');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('heading', { name: 'My account' })).toBeVisible();
  });

  test('remembers the session', async ({ page }) => {
    await page.goto('/account');
    await expect(page.getByRole('heading', { name: 'My account' })).toBeVisible();
  });
});
