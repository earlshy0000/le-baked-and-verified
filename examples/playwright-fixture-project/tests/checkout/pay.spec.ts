import { expect, test } from '@playwright/test';

test.describe('checkout', () => {
  test.describe('card', () => {
    test('pays with a valid card', { tag: '@smoke', annotation: { type: 'issue', description: 'DEMO-1' } }, () => {
      expect(1 + 1).toBe(2);
    });

    test('rejects an expired card', () => {
      expect('expired').toBe('accepted');
    });
  });

  test('applies a voucher on retry', ({}, testInfo) => {
    expect(testInfo.retry).toBeGreaterThan(0);
  });

  test('confirms within the timeout', async () => {
    test.setTimeout(200);
    await new Promise((r) => setTimeout(r, 1000));
  });
});
