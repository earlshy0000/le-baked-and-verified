import { describe, expect, it } from 'vitest';
import {
  CATEGORY_DEFINITIONS,
  categorize,
  FIX_HINTS,
  mainCategory,
} from '../../../src/core/flaky/categorize.js';

describe('categorize (03 §2.5)', () => {
  it.each([
    { label: 'timeout', msg: 'locator.click: Timeout 5000ms exceeded.', expected: 'timeout' },
    { label: 'test timeout', msg: 'Test timeout of 30000ms exceeded.', expected: 'timeout' },
    {
      label: 'strict mode',
      msg: "Error: strict mode violation: getByText('Pay') resolved to 2 elements",
      expected: 'locator',
    },
    {
      label: 'not attached',
      msg: 'Error: element is not attached to the DOM',
      expected: 'locator',
    },
    {
      label: 'pointer events',
      msg: '<div class="overlay"> intercepts pointer events',
      expected: 'locator',
    },
    { label: 'not visible', msg: 'Error: element is not visible', expected: 'locator' },
    {
      label: 'expect',
      msg: 'Error: expect(received).toBe(expected)\n\nExpected: 2\nReceived: 3',
      expected: 'assertion',
    },
    {
      label: 'toHaveText',
      msg: 'Error: Timed out 5000ms waiting for expect(locator).toHaveText',
      expected: 'assertion',
    },
    {
      label: 'net::ERR',
      msg: 'page.goto: net::ERR_CONNECTION_RESET at https://shop.example/',
      expected: 'network',
    },
    {
      label: 'ECONNREFUSED',
      msg: 'apiRequestContext.get: connect ECONNREFUSED 127.0.0.1:3000',
      expected: 'network',
    },
    { label: 'socket', msg: 'Error: socket hang up', expected: 'network' },
    {
      label: '5xx response',
      msg: 'Request failed: response status 503 Service Unavailable',
      expected: 'network',
    },
    {
      label: 'goto',
      msg: 'page.goto: Navigation to "https://shop.example/" is interrupted',
      expected: 'navigation',
    },
    { label: 'frame detached', msg: 'Error: frame was detached', expected: 'navigation' },
    {
      label: 'duplicate key',
      msg: 'Error: duplicate key value violates unique constraint',
      expected: 'test-data',
    },
    {
      label: 'already exists',
      msg: 'Error: user demo@example.com already exists',
      expected: 'test-data',
    },
    { label: '409', msg: 'Error: POST /api/users returned 409', expected: 'test-data' },
    {
      label: 'launch',
      msg: 'browserType.launch: Executable does not exist',
      expected: 'environment',
    },
    {
      label: 'closed',
      msg: 'Error: Target page, context or browser has been closed',
      expected: 'environment',
    },
    { label: 'nothing', msg: 'Error: something odd happened', expected: 'unknown' },
  ])('$label → $expected', ({ msg, expected }) => {
    expect(categorize(msg, 'failed')).toBe(expected);
  });

  it('treats the timedOut status as timeout, whatever the message', () => {
    expect(categorize(null, 'timedOut')).toBe('timeout');
    expect(categorize('Error: expect(received).toBe(1)', 'timedOut')).toBe('timeout');
  });

  it('gives unknown for a failed attempt without a message', () => {
    expect(categorize(null, 'failed')).toBe('unknown');
  });

  it('takes the first match in table order', () => {
    const msg = "Error: expect(locator).toBeVisible() failed\n\nwaiting for locator('#pay')";
    expect(categorize(msg, 'failed')).toBe('locator');
    // A 5xx inside an expect() is network: the 5xx rule runs before the assertion patterns.
    expect(
      categorize('Error: expect(received).toBe(expected)\nExpected: 200\nReceived: 503', 'failed'),
    ).toBe('network');
  });

  it('reads the real messages from our Playwright and Allure fixtures', () => {
    expect(categorize('Test timeout of 200ms exceeded.', 'failed')).toBe('timeout');
    expect(categorize('Error: expect(received).toBeGreaterThan(expected)', 'failed')).toBe(
      'assertion',
    );
  });
});

describe('5xx responses inside expect() (Playwright wording, ANSI already stripped)', () => {
  it.each([
    {
      label: 'toBeOK call log',
      msg: 'Error: expect(response).toBeOK() failed\n\nCall log:\n\u2192 GET https://shop.example/api/cart\n\u2190 503 Service Unavailable\n',
    },
    {
      label: 'toBeOK call log with dashes',
      msg: 'Error: expect(response).toBeOK() failed\n\nCall log:\n  - \u2192 POST https://shop.example/api/pay\n  - \u2190 502 Bad Gateway\n',
    },
    {
      label: 'toBe(200) on status()',
      msg: 'Error: expect(received).toBe(expected) // Object.is equality\n\nExpected: 200\nReceived: 503',
    },
    {
      label: 'toEqual(201) on status()',
      msg: 'Error: expect(received).toEqual(expected) // deep equality\n\nExpected: 201\nReceived: 500',
    },
    { label: 'response status line', msg: 'Error: Response status: 504 Gateway Timeout' },
  ])('$label → network', ({ msg }) => {
    expect(categorize(msg, 'failed')).toBe('network');
  });

  it.each([
    {
      label: 'a 4xx status',
      msg: 'Error: expect(received).toBe(expected)\n\nExpected: 200\nReceived: 404',
    },
    {
      label: 'a price of 500',
      msg: 'Error: expect(received).toBe(expected)\n\nExpected: 19\nReceived: 500',
    },
    {
      label: 'toBeOK on a 404',
      msg: 'Error: expect(response).toBeOK() failed\n\nCall log:\n\u2190 404 Not Found\n',
    },
  ])('$label stays assertion', ({ msg }) => {
    expect(categorize(msg, 'failed')).toBe('assertion');
  });
});

describe('mainCategory', () => {
  it('picks the most common category', () => {
    expect(mainCategory(['assertion', 'timeout', 'assertion'])).toBe('assertion');
  });

  it('breaks ties in table order', () => {
    expect(mainCategory(['locator', 'timeout'])).toBe('timeout');
    expect(mainCategory(['unknown', 'environment'])).toBe('environment');
  });

  it('gives null for no failed attempts', () => {
    expect(mainCategory([])).toBeNull();
  });
});

describe('FIX_HINTS', () => {
  it('has a hint for every category, with the locator hint from 03 §2.5', () => {
    expect(Object.keys(FIX_HINTS)).toEqual([
      'timeout',
      'locator',
      'assertion',
      'network',
      'navigation',
      'test-data',
      'environment',
      'unknown',
    ]);
    expect(FIX_HINTS.locator).toContain('getByRole');
  });
});

// The flaky.categorize prompt quotes these (decisions.md "Category definitions"): with them,
// the local model got 6/6 Playwright categories right.
describe('CATEGORY_DEFINITIONS', () => {
  it('defines every category, in FIX_HINTS order', () => {
    expect(Object.keys(CATEGORY_DEFINITIONS)).toEqual(Object.keys(FIX_HINTS));
  });

  it('says any net::ERR_ error and a 5xx response are network', () => {
    expect(CATEGORY_DEFINITIONS.network).toContain('any net::ERR_ error');
    expect(CATEGORY_DEFINITIONS.network).toContain('5xx');
  });
});
