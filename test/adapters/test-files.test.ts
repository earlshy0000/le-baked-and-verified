import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { coverageInput, listTestFiles, tierByTestFile } from '../../src/adapters/test-files.js';
import type { Feature } from '../../src/config/schema.js';
import { BakeVerifyError } from '../../src/errors.js';

let repo: string;
const touch = (path: string): void => {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), '');
};
beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'bake-verify-tests-'));
});
afterEach(() => {
  rmSync(repo, { recursive: true, force: true });
});

describe('listTestFiles', () => {
  it('lists files (not folders) under testDir as repo-relative posix paths', async () => {
    touch('tests/checkout/pay.spec.ts');
    touch('tests/a b/x.spec.ts');
    touch('src/app.ts'); // outside testDir
    mkdirSync(join(repo, 'tests/empty'));
    expect((await listTestFiles(repo, 'tests')).sort()).toEqual([
      'tests/a b/x.spec.ts',
      'tests/checkout/pay.spec.ts',
    ]);
  });

  it('throws BakeVerifyError when testDir does not exist', async () => {
    const err: unknown = await listTestFiles(repo, 'nope').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BakeVerifyError);
    expect((err as BakeVerifyError).hint).toContain('project.testDir');
  });
});

describe('coverageInput', () => {
  const files = ['tests/checkout/pay.spec.ts', 'tests/auth/login.spec.ts'];
  const base: Feature = {
    id: 'f',
    name: 'F',
    paths: [],
    impact: { revenue: 1, usersAffected: 1, dataIntegrity: 1, regulatory: 1, reputation: 1 },
    complexity: 1,
    defectsLast90d: 0,
    tags: [],
  };

  it('feature-level globs that match a file', () => {
    expect(coverageInput({ ...base, tests: ['tests/auth/**'] }, files)).toEqual({
      featureTestsMatch: true,
      pathTestsMatch: [],
    });
  });

  it('feature-level globs that match nothing, or none declared', () => {
    expect(coverageInput({ ...base, tests: ['tests/search/**'] }, files).featureTestsMatch).toBe(
      false,
    );
    expect(coverageInput(base, files).featureTestsMatch).toBe(false);
  });

  it('per path: string → null, { path } → null, { path, tests } → whether a glob matches', () => {
    const feature: Feature = {
      ...base,
      paths: [
        '/cart',
        { path: '/account' },
        { path: '/checkout', tests: ['tests/checkout/*.spec.ts'] },
        { path: '/search', tests: ['tests/search/*.spec.ts'] },
      ],
    };
    expect(coverageInput(feature, files).pathTestsMatch).toEqual([null, null, true, false]);
  });
});

describe('tierByTestFile (03 §2.4 escalation)', () => {
  const feature = (id: string, extra: Partial<Feature>): Feature => ({
    id,
    name: id,
    paths: ['/x'],
    impact: { revenue: 1, usersAffected: 1, dataIntegrity: 1, regulatory: 1, reputation: 1 },
    complexity: 1,
    defectsLast90d: 0,
    tags: [],
    ...extra,
  });
  const features = [
    feature('checkout', {
      paths: ['/cart', { path: '/pay', tests: ['tests/checkout/pay.spec.ts'] }],
    }),
    feature('shared', { tests: ['tests/checkout/**', 'tests/common/*.spec.ts'] }),
    feature('login', { tests: ['tests/auth/**/*.spec.ts'] }),
  ];
  const tiers = new Map([
    ['checkout', 'P0'],
    ['shared', 'P2'],
    ['login', 'P1'],
  ] as const);

  it('matches feature-level and per-path test globs, and the highest tier wins', () => {
    const files = [
      'tests/checkout/pay.spec.ts',
      'tests/checkout/cart.spec.ts',
      'tests/auth/deep/login.spec.ts',
      'tests/common/a.spec.ts',
      'tests/other.spec.ts',
    ];
    expect(Object.fromEntries(tierByTestFile(features, tiers, files))).toEqual({
      'tests/checkout/pay.spec.ts': 'P0',
      'tests/checkout/cart.spec.ts': 'P2',
      'tests/auth/deep/login.spec.ts': 'P1',
      'tests/common/a.spec.ts': 'P2',
    });
  });

  it('ignores features without a tier', () => {
    expect(tierByTestFile(features, new Map(), ['tests/checkout/pay.spec.ts']).size).toBe(0);
  });
});
