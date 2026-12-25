// Synthetic demo spec. Not run: it has the titles of the demo results (scripts/demo-results.ts),
// so flaky --ai can quote the test source.
import { test, expect } from '@playwright/test';

test.describe('checkout', () => {
  test('pays by card', async ({ page }) => {
    await page.goto('/checkout');
    await page.getByLabel('Card number').fill('4242 4242 4242 4242');
    await page.getByRole('button', { name: 'Pay' }).click();
    await expect(page.getByText('Thank you for your order')).toBeVisible();
  });

  test('applies a voucher', async ({ page }) => {
    await page.goto('/checkout');
    await page.getByLabel('Voucher').fill('DEMO10');
    await page.getByRole('button', { name: 'Apply' }).click();
    await expect(page.getByTestId('discount')).toHaveText('-10%');
  });
});
