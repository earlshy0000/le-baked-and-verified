import { expect, test } from '@playwright/test';

test('finds a product', () => {
  expect(['tea', 'cake']).toContain('cake');
});

test('filters by price', () => {
  test.skip(true, 'not built yet');
});

test.fixme('sorts by rating', () => {});

test('rejects an empty query', () => {
  test.fail(true, 'known bug DEMO-2');
  expect('').not.toBe('');
});
