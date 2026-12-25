import { posix } from 'node:path';
import { describe, expect, it } from 'vitest';
import { RUN_ALL_REASON, type SelectInput, selectSpecs } from '../../../src/core/select/select.js';

// A small synthetic suite: 10 specs, 4 features.
const SPECS = [
  'tests/admin/users.spec.ts',
  'tests/auth/login.spec.ts',
  'tests/auth/logout.spec.ts',
  'tests/checkout/pay.spec.ts',
  'tests/checkout/voucher.spec.ts',
  'tests/misc/a.spec.ts',
  'tests/misc/b.spec.ts',
  'tests/misc/c.spec.ts',
  'tests/search/find.spec.ts',
  'tests/search/filter.spec.ts',
];
const IMPORTS: Record<string, string[]> = {
  'tests/pages/login.ts': ['tests/auth/login.spec.ts', 'tests/auth/logout.spec.ts'],
  'tests/pages/search.ts': ['tests/search/find.spec.ts'],
};

function input(changed: string[] | null, over: Partial<SelectInput> = {}): SelectInput {
  return {
    changed,
    testDir: 'tests',
    testMatch: ['**/*.spec.ts'],
    specs: SPECS,
    importersOf: (f) => (SPECS.includes(f) ? [f] : (IMPORTS[f] ?? [])),
    unresolvedLocal: [],
    features: [
      { id: 'checkout', tier: 'P0', testGlobs: ['tests/checkout/**'] },
      { id: 'login', tier: 'P1', testGlobs: ['tests/auth/**'] },
      { id: 'search', tier: 'P2', testGlobs: ['tests/search/**'] },
      { id: 'admin', tier: 'P3', testGlobs: ['tests/admin/**'] },
    ],
    mappings: [
      { glob: 'src/checkout/**', features: ['checkout'] },
      { glob: 'src/search/**', features: ['search'] },
      { glob: 'src/admin/**', features: ['admin'] },
    ],
    alwaysInclude: ['P0'],
    fallbackOnUnknown: 'P1',
    configFiles: ['bake-verify.config.yaml', 'features.yaml'],
    matchesGlob: (p, g) => posix.matchesGlob(p, g),
    ...over,
  };
}

const P0 = ['tests/checkout/pay.spec.ts', 'tests/checkout/voucher.spec.ts'];

describe('selectSpecs (03 §3.2)', () => {
  it('a changed spec selects itself, plus the P0 specs (alwaysInclude)', () => {
    const s = selectSpecs(input(['tests/misc/a.spec.ts']));
    expect(s.all).toBe(false);
    expect(s.specs).toEqual([...P0, 'tests/misc/a.spec.ts']);
    expect(s.reasons['tests/misc/a.spec.ts']).toEqual(['changed']);
    expect(s.reasons['tests/checkout/pay.spec.ts']).toEqual(['always: P0 feature checkout']);
    expect(s.features).toEqual(['checkout']);
  });

  it('a changed page object selects every spec that imports it (transitively)', () => {
    const s = selectSpecs(input(['tests/pages/login.ts']));
    expect(s.specs).toEqual([...P0, 'tests/auth/login.spec.ts', 'tests/auth/logout.spec.ts']);
    expect(s.reasons['tests/auth/logout.spec.ts']).toEqual([
      'imports tests/pages/login.ts (changed)',
    ]);
  });

  it('a mapped source file adds its features’ specs, sorted by tier then file', () => {
    const s = selectSpecs(input(['src/search/index.ts', 'src/admin/users.ts']));
    expect(s.specs).toEqual([
      ...P0,
      'tests/search/filter.spec.ts',
      'tests/search/find.spec.ts',
      'tests/admin/users.spec.ts',
    ]);
    expect(s.reasons['tests/search/find.spec.ts']).toEqual([
      'feature search (src/search/index.ts changed)',
    ]);
    expect(s.features).toEqual(['checkout', 'search', 'admin']);
  });

  it('an unmapped change falls back to every feature at tier ≤ fallbackOnUnknown (P0+P1)', () => {
    const s = selectSpecs(input(['src/shared/money.ts']));
    expect(s.specs).toEqual([...P0, 'tests/auth/login.spec.ts', 'tests/auth/logout.spec.ts']);
    expect(s.reasons['tests/auth/login.spec.ts']).toEqual([
      'unknown change src/shared/money.ts: P0–P1 fallback',
    ]);
    expect(s.reasons['tests/checkout/pay.spec.ts']).toEqual([
      'always: P0 feature checkout',
      'unknown change src/shared/money.ts: P0–P1 fallback',
    ]);
  });

  it('names the count of unknown changes in the reason', () => {
    const s = selectSpecs(input(['src/a.ts', 'src/b.ts', 'src/c.ts']));
    expect(s.reasons['tests/auth/login.spec.ts']).toEqual([
      'unknown change src/a.ts (and 2 more): P0–P1 fallback',
    ]);
  });

  it('S2: a testDir file no spec imports is an unknown change', () => {
    const s = selectSpecs(input(['tests/data/users.json']));
    expect(s.reasons['tests/auth/login.spec.ts']).toEqual([
      'unknown change tests/data/users.json (no spec imports it): P0–P1 fallback',
    ]);
  });

  it('S2: a testDir file no spec imports but a mapping matches uses the mapping', () => {
    const s = selectSpecs(
      input(['tests/search/README.md'], {
        mappings: [{ glob: 'tests/search/*.md', features: ['search'] }],
      }),
    );
    expect(s.specs).toEqual([...P0, 'tests/search/filter.spec.ts', 'tests/search/find.spec.ts']);
  });

  it('S1: a local unresolved import selects its specs when a non-spec testDir file changes', () => {
    const over = {
      unresolvedLocal: [{ from: 'tests/pages/search.ts', specifier: '@/pages/old-base' }],
    };
    const s = selectSpecs(input(['tests/pages/login.ts'], over));
    expect(s.specs).toContain('tests/search/find.spec.ts');
    expect(s.reasons['tests/search/find.spec.ts']).toEqual([
      'import of @/pages/old-base in tests/pages/search.ts could not be resolved',
    ]);
    // Only a spec changed: the unresolved import plays no part.
    expect(selectSpecs(input(['tests/misc/a.spec.ts'], over)).specs).not.toContain(
      'tests/search/find.spec.ts',
    );
  });

  it('S5: a deleted spec is dropped, without a fallback', () => {
    const s = selectSpecs(input(['tests/misc/gone.spec.ts']));
    expect(s.specs).toEqual(P0);
    expect(s.reasons['tests/auth/login.spec.ts']).toBeUndefined();
  });

  it('with testDir ".", a source file goes by the graph, then mappings, then unknown', () => {
    const over = { testDir: '.' };
    expect(selectSpecs(input(['src/search/x.ts'], over)).specs).toContain(
      'tests/search/find.spec.ts',
    );
    expect(selectSpecs(input(['tests/pages/search.ts'], over)).specs).toContain(
      'tests/search/find.spec.ts',
    );
    expect(selectSpecs(input(['src/other.ts'], over)).specs).toContain('tests/auth/login.spec.ts');
  });

  it('a feature with no tier is never pulled in by alwaysInclude or the fallback', () => {
    const features = [{ id: 'checkout', tier: null, testGlobs: ['tests/checkout/**'] }];
    expect(selectSpecs(input(['src/x.ts'], { features })).specs).toEqual([]);
  });
});

describe('selectSpecs safety rules (03 §3.4)', () => {
  it.each([
    [null, 'git diff failed'],
    [[], 'the diff is empty'],
  ])('%j runs everything', (changed, reason) => {
    const s = selectSpecs(input(changed));
    expect(s).toMatchObject({ all: true, allReason: reason });
    expect(s.specs).toHaveLength(10);
    expect(s.specs.slice(0, 2)).toEqual(P0);
  });

  it.each([
    'playwright.config.ts',
    'e2e/playwright.config.mjs',
    'package.json',
    'apps/web/package.json',
    'pnpm-lock.yaml',
    'package-lock.json',
    'yarn.lock',
    'bun.lock',
    'bun.lockb',
    '.github/workflows/e2e.yml',
    '.gitlab-ci.yml',
    '.circleci/config.yml',
    'azure-pipelines.yml',
    'Jenkinsfile',
    'tsconfig.json',
    'tests/tsconfig.e2e.json',
    'bake-verify.config.yaml',
    'features.yaml',
  ])('a change to %s runs everything (S4)', (file) => {
    const s = selectSpecs(input(['src/checkout/x.ts', file]));
    expect(s).toMatchObject({ all: true, allReason: `${file} changed (${RUN_ALL_REASON})` });
  });

  it.each([
    'src/package.json.bak',
    'docs/tsconfig.md',
    'my-features.yaml.txt',
    'tests/Jenkinsfile.md',
  ])('%s does not run everything', (file) => {
    expect(selectSpecs(input([file])).all).toBe(false);
  });

  it('more than 60% of the specs runs everything; exactly 60% does not', () => {
    // P0 (2) + login (2) + search (2) = 6 of 10 = 60%.
    const six = selectSpecs(input(['src/search/x.ts', 'tests/pages/login.ts']));
    expect(six.all).toBe(false);
    expect(six.specs).toHaveLength(6);
    const seven = selectSpecs(
      input(['src/search/x.ts', 'tests/pages/login.ts', 'tests/misc/a.spec.ts']),
    );
    expect(seven).toMatchObject({ all: true, allReason: '7 of 10 specs selected (more than 60%)' });
  });

  it('with no specs at all, runs everything', () => {
    expect(selectSpecs(input(['src/x.ts'], { specs: [] }))).toMatchObject({ all: true, specs: [] });
  });
});
