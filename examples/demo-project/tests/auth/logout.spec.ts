// Synthetic demo spec. Not run: it has the titles of the demo results (scripts/demo-results.ts),
// so flaky --ai can quote the test source.
import { test, expect } from '@playwright/test';

test.describe('logout', () => {
  test('signs out', async ({ page }) => {
    await page.goto('/account');
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/\/login/);
  });

  test('clears the cart', async ({ page }) => {
    await page.goto('/account');
    await page.getByRole('button', { name: 'Sign out' }).click();
    await page.goto('/cart');
    await expect(page.getByText('Your cart is empty')).toBeVisible();
  });
});
