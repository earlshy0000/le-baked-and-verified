import type { AttemptStatus } from './outcome.js';

export type Category =
  | 'timeout'
  | 'locator'
  | 'assertion'
  | 'network'
  | 'navigation'
  | 'test-data'
  | 'environment'
  | 'unknown';

/** 03 §2.5 in table order, except the 5xx rule: the first matching rule wins. */
const RULES: { category: Exclude<Category, 'unknown'>; patterns: RegExp[] }[] = [
  // "Test timeout of 30000ms exceeded." is Playwright's own wording; the spec's form is
  // "Timeout 5000ms exceeded" (decisions.md).
  { category: 'timeout', patterns: [/timeout( of)? \d+ms exceeded/i] },
  {
    category: 'locator',
    patterns: [
      /strict mode violation/i,
      /waiting for locator/i,
      /element is not attached/i,
      /not visible/i,
      /intercepts pointer events/i,
    ],
  },
  // A 5xx inside an expect() is a backend problem, so this one network rule runs before the
  // assertion patterns (decisions.md). Playwright's toBeOK() logs "← 503 Service Unavailable";
  // toBe(200) on status() prints "Expected: 200 / Received: 503".
  {
    category: 'network',
    patterns: [
      /\u2190 5\d\d\b/,
      /Expected:\s*[23]\d\d\b[\s\S]*?Received:\s*5\d\d\b/,
      /\b(status|response)\b[^\n]*\b5\d\d\b/i,
    ],
  },
  {
    category: 'assertion',
    patterns: [/expect\(/, /toHaveText/, /toBe\(/, /Expected:/, /Received:/],
  },
  { category: 'network', patterns: [/net::ERR_/, /ECONNREFUSED/, /ECONNRESET/, /socket hang up/i] },
  { category: 'navigation', patterns: [/page\.goto/, /navigation/i, /frame was detached/i] },
  { category: 'test-data', patterns: [/already exists/i, /duplicate key/i, /\b409\b/] },
  {
    category: 'environment',
    patterns: [/browserType\.launch/, /Target page, context or browser has been closed/],
  },
];

/**
 * What each category means, for the flaky.categorize prompt (decisions.md "Category definitions").
 * The rules above follow these; the model only sees errors the rules left as unknown.
 */
export const CATEGORY_DEFINITIONS: Record<Category, string> = {
  timeout:
    'a test or action ran out of time ("Timeout 5000ms exceeded", "Test timeout of 30000ms exceeded").',
  locator:
    'the element could not be found or used: strict mode violation (several matches), waiting for locator, not visible, not attached, another element intercepts pointer events.',
  assertion:
    'an expect() check got a different value than expected, when the cause is not a backend error or one of the categories above.',
  network:
    'any net::ERR_ error, a refused or reset connection (ECONNREFUSED, ECONNRESET, socket hang up), or a 5xx response, even inside an expect().',
  navigation:
    'page.goto or another navigation failed or was interrupted, or the frame was detached.',
  'test-data':
    'the data the test needs was missing or taken: already exists, duplicate key, HTTP 409 conflict.',
  environment:
    'the browser or machine failed: browserType.launch errors, the page, context or browser was closed, out of memory.',
  unknown: 'none of the above, or not enough information to tell.',
};

/** One line per category; 03 §2.5 gives the locator hint. */
export const FIX_HINTS: Record<Category, string> = {
  timeout:
    'Find what the test is waiting for and wait on that state (expect(...).toBeVisible(), waitForResponse) instead of raising the timeout.',
  locator:
    'Prefer getByRole/getByTestId, check for duplicate elements, wait on state rather than time.',
  assertion:
    'Check whether the expected value depends on timing or shared data; use web-first assertions (await expect(locator).toHaveText(...)) that retry.',
  network:
    'Check the backend or mock behind the failing call; stub unstable third-party calls and wait for the response before asserting.',
  navigation:
    'Wait for the navigation to finish (page.waitForURL) and avoid acting on the page during redirects.',
  'test-data':
    'Create unique test data per run and per worker, clean it up, and do not depend on records other tests change.',
  environment:
    'Check the CI machine and browser setup (resources, browser install, crashes) before changing the test.',
  unknown: 'No rule matched: read the error and trace (flaky --ai can suggest a category).',
};

// Tie order for mainCategory: the 03 §2.5 table order.
const ORDER = Object.keys(FIX_HINTS) as Category[];

export function categorize(message: string | null, status: AttemptStatus): Category {
  if (status === 'timedOut') return 'timeout';
  if (message === null) return 'unknown';
  return RULES.find((r) => r.patterns.some((p) => p.test(message)))?.category ?? 'unknown';
}

/** Most common category; ties go to the earlier one in table order. null for none. */
export function mainCategory(categories: readonly Category[]): Category | null {
  let best: Category | null = null;
  let bestCount = 0;
  for (const c of ORDER) {
    const count = categories.filter((x) => x === c).length;
    if (count > bestCount) [best, bestCount] = [c, count];
  }
  return best;
}
