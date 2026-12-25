import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEMO_TESTS } from '../../scripts/demo-results.js';
import { testSourceExcerpt } from '../../src/adapters/test-source.js';

let repo: string;
const SPEC = `import { test, expect } from '@playwright/test';

test.describe('checkout', () => {
  test.describe.serial('card', () => {
    test('pays by card', async ({ page }) => {
      await page.getByRole('button', { name: 'Pay' }).click();
    });
  });

  test.only("it's a title with 'quotes' › and a separator", async () => {
    expect(1).toBe(1);
  });

  test.fixme(\`template title\`, async () => {});
});

test('top level', async () => {});
it('mocha style', () => {});
`;

beforeAll(() => {
  repo = mkdtempSync(join(tmpdir(), 'test-source-'));
  mkdirSync(join(repo, 'tests'));
  writeFileSync(join(repo, 'tests', 'pay.spec.ts'), SPEC);
  writeFileSync(
    join(repo, 'tests', 'long.spec.ts'),
    `import { test } from '@playwright/test';\ntest('long', async () => {\n${'  // line\n'.repeat(200)}});\n`,
  );
});
afterAll(() => {
  rmSync(repo, { recursive: true, force: true });
});

const excerpt = (titlePath: string[], file = 'tests/pay.spec.ts') =>
  testSourceExcerpt(repo, file, titlePath);

describe('testSourceExcerpt (04 §5.1: the test body found by title)', () => {
  it('finds a test inside nested describes, including describe.serial', async () => {
    expect(await excerpt(['checkout', 'card', 'pays by card'])).toBe(
      [
        "    test('pays by card', async ({ page }) => {",
        "      await page.getByRole('button', { name: 'Pay' }).click();",
        '    });',
      ].join('\n'),
    );
  });

  it('finds test.only, test.fixme, template titles, top-level tests and it()', async () => {
    expect(await excerpt(['checkout', "it's a title with 'quotes' › and a separator"])).toContain(
      'expect(1)',
    );
    expect(await excerpt(['checkout', 'template title'])).toContain('test.fixme');
    expect(await excerpt(['top level'])).toContain("test('top level'");
    expect(await excerpt(['mocha style'])).toContain("it('mocha style'");
  });

  it('needs the whole title path: the right title under the wrong describe is not it', async () => {
    expect(await excerpt(['pays by card'])).toBeNull();
    expect(await excerpt(['other', 'card', 'pays by card'])).toBeNull();
  });

  it('returns null for a missing file', async () => {
    expect(await excerpt(['x'], 'tests/missing.spec.ts')).toBeNull();
  });

  it('keeps at most 150 lines', async () => {
    const out = await excerpt(['long'], 'tests/long.spec.ts');
    expect(out?.split('\n')).toHaveLength(151);
    expect(out?.endsWith('…[truncated]')).toBe(true);
  });
});

// So flaky --ai on the demo has test source to send (pnpm demo).
describe('the demo project specs', () => {
  it.each(DEMO_TESTS.map((t) => [`${t.file} › ${t.describe} › ${t.title}`, t] as const))(
    'contain %s',
    async (_label, t) => {
      expect(
        await testSourceExcerpt('examples/demo-project', `tests/${t.file}`, [t.describe, t.title]),
      ).toContain(t.title);
    },
  );
});
