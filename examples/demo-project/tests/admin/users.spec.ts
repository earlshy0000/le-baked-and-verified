// Synthetic demo spec. Not run: it has the titles of the demo results (scripts/demo-results.ts),
// so flaky --ai can quote the test source.
import { test, expect } from '@playwright/test';

test.describe('admin', () => {
  test('creates a user', async ({ page }) => {
    await page.goto('/admin/users');
    await page.getByRole('button', { name: 'New user' }).click();
    await page.getByLabel('Name').fill('Sakura Haruno');
    await page.getByRole('button', { name: 'Save' }).click();
    await page.waitForTimeout(20000); // waits for the user list to refresh
    await expect(page.getByRole('row', { name: /Sakura Haruno/ })).toBeVisible();
  });

  test('deletes a user', async ({ request }) => {
    const response = await request.delete('/api/admin/users/42');
    await expect(response).toBeOK();
  });
});
