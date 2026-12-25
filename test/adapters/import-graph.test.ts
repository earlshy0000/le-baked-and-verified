import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  buildImportGraph,
  type ImportGraph,
  unresolvedKind,
} from '../../src/adapters/import-graph.js';
import { BakeVerifyError } from '../../src/errors.js';

const REPO = fileURLToPath(new URL('../fixtures/import-graph/repo', import.meta.url));

describe('buildImportGraph on the fixture project', () => {
  let graph: ImportGraph;
  beforeEach(async () => {
    graph = await buildImportGraph(REPO, 'tests');
  });

  it("finds the spec files by Playwright's default testMatch", () => {
    expect(graph.specs).toEqual([
      'tests/broken.spec.ts',
      'tests/checkout.spec.ts',
      'tests/legacy.spec.js',
      'tests/login.spec.ts',
      'tests/search.test.ts',
    ]);
  });

  it.each([
    [
      'a tsconfig paths alias from an extends outside the repo',
      'tests/pages/login.ts',
      ['tests/login.spec.ts'],
    ],
    [
      'transitively, through both page objects',
      'tests/pages/base.ts',
      ['tests/checkout.spec.ts', 'tests/login.spec.ts'],
    ],
    [
      'through an import cycle',
      'tests/pages/cycle-b.ts',
      ['tests/checkout.spec.ts', 'tests/login.spec.ts'],
    ],
    [
      'a .js extension written for a .ts file',
      'tests/pages/checkout.ts',
      ['tests/checkout.spec.ts'],
    ],
    [
      'export * from a folder index, then export { } from',
      'tests/helpers/money.ts',
      ['tests/checkout.spec.ts'],
    ],
    ['a JSON import', 'tests/data/prices.json', ['tests/checkout.spec.ts']],
    ['a type-only import (D2)', 'tests/types/user.ts', ['tests/login.spec.ts']],
    ['a dynamic import()', 'tests/helpers/lazy.ts', ['tests/search.test.ts']],
    ['a require() from a .js spec', 'tests/helpers/seed.js', ['tests/legacy.spec.js']],
    ['a spec itself', 'tests/login.spec.ts', ['tests/login.spec.ts']],
    ['a file nothing imports', 'tests/flows.e2e.ts', []],
    ['a file not in the graph', 'tests/nowhere.ts', []],
  ])('importersOf: %s', (_why, file, specs) => {
    expect(graph.importersOf(file)).toEqual(specs);
  });

  it('records imports it cannot resolve as local or package (S1), and skips node built-ins', () => {
    expect(graph.unresolved).toEqual([
      { from: 'tests/broken.spec.ts', specifier: './pages/missing', kind: 'local' },
      { from: 'tests/broken.spec.ts', specifier: '@/pages/nope', kind: 'local' },
      { from: 'tests/login.spec.ts', specifier: 'not-installed-package', kind: 'package' },
    ]);
  });

  it.each([
    ['./x', 'local'],
    ['../x', 'local'],
    ['/abs/x', 'local'],
    ['#internal/x', 'local'],
    ['~/pages/x', 'local'],
    ['@/pages/x', 'local'],
    ['@scope/pkg', 'package'],
    ['@scope/pkg/sub', 'package'],
    ['lodash', 'package'],
    ['lodash/fp', 'package'],
    ['JSONStream', 'package'],
  ])('unresolvedKind(%s) is %s', (specifier, kind) => {
    expect(unresolvedKind(specifier, [])).toBe(kind);
  });

  it('a bare specifier that matches a tsconfig paths pattern is local', () => {
    expect(unresolvedKind('app/pages/x', ['app/*'])).toBe('local');
    expect(unresolvedKind('config', ['config'])).toBe('local');
    expect(unresolvedKind('config-x', ['config'])).toBe('package');
  });

  it('select.testMatch replaces the default spec pattern', async () => {
    const custom = await buildImportGraph(REPO, 'tests', { testMatch: ['**/*.e2e.ts'] });
    expect(custom.specs).toEqual(['tests/flows.e2e.ts']);
    expect(custom.importersOf('tests/pages/base.ts')).toEqual(['tests/flows.e2e.ts']);
  });
});

describe('buildImportGraph: tsconfig and packages', () => {
  let tmp: string;
  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'import-graph-'));
  });
  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
  });
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(tmp, path)), { recursive: true });
    writeFileSync(join(tmp, path), text);
  };

  it('without a tsconfig, resolves relative imports with default options', async () => {
    write('repo/e2e/a.spec.ts', "import { h } from './lib/h';\nh();\n");
    write('repo/e2e/lib/h.ts', 'export const h = () => 1;\n');
    const graph = await buildImportGraph(join(tmp, 'repo'), 'e2e');
    expect(graph.importersOf('e2e/lib/h.ts')).toEqual(['e2e/a.spec.ts']);
    expect(graph.unresolved).toEqual([]);
  });

  it('stops looking for a tsconfig at the repo root', async () => {
    write(
      'tsconfig.json',
      '{ "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["repo/e2e/*"] } } }',
    );
    write('repo/e2e/a.spec.ts', "import { h } from '@/h';\nh();\n");
    write('repo/e2e/h.ts', 'export const h = () => 1;\n');
    const graph = await buildImportGraph(join(tmp, 'repo'), 'e2e');
    expect(graph.importersOf('e2e/h.ts')).toEqual([]);
    expect(graph.unresolved).toEqual([{ from: 'e2e/a.spec.ts', specifier: '@/h', kind: 'local' }]);
  });

  it('finds the tsconfig in testDir before the repo root', async () => {
    write(
      'repo/tsconfig.json',
      '{ "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["wrong/*"] } } }',
    );
    write(
      'repo/e2e/tsconfig.json',
      '{ "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["./*"] } } }',
    );
    write('repo/e2e/a.spec.ts', "import { h } from '@/h';\nh();\n");
    write('repo/e2e/h.ts', 'export const h = () => 1;\n');
    const graph = await buildImportGraph(join(tmp, 'repo'), 'e2e');
    expect(graph.importersOf('e2e/h.ts')).toEqual(['e2e/a.spec.ts']);
  });

  it('ignores installed packages (node_modules) without recording them', async () => {
    write('repo/node_modules/fake-pkg/package.json', '{ "name": "fake-pkg", "main": "index.js" }');
    write('repo/node_modules/fake-pkg/index.js', 'module.exports = {};\n');
    write('repo/e2e/a.spec.ts', "import 'fake-pkg';\n");
    const graph = await buildImportGraph(join(tmp, 'repo'), 'e2e');
    expect(graph.unresolved).toEqual([]);
    expect(graph.importersOf('node_modules/fake-pkg/index.js')).toEqual([]);
  });

  it('fails on a tsconfig that does not parse, naming the file', async () => {
    write('repo/tsconfig.json', '{ "compilerOptions": { ');
    write('repo/e2e/a.spec.ts', '');
    const err = await buildImportGraph(join(tmp, 'repo'), 'e2e').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BakeVerifyError);
    expect((err as Error).message).toContain(join(tmp, 'repo', 'tsconfig.json'));
  });

  // Results only, never elapsed time: a quadratic regression still hits the 30 s test timeout.
  it('builds a graph of 2,000 files', async () => {
    for (let i = 0; i < 1000; i++) {
      write(
        `repo/e2e/s${String(i)}.spec.ts`,
        `import { p } from './pages/p${String(i % 100)}';\np();\n`,
      );
      write(
        `repo/e2e/pages/p${String(i)}.ts`,
        `import '../shared';\nexport const p = () => ${String(i)};\n`,
      );
    }
    write('repo/e2e/shared.ts', 'export {};\n');
    const graph = await buildImportGraph(join(tmp, 'repo'), 'e2e');
    expect(graph.importersOf('e2e/shared.ts')).toHaveLength(1000);
    expect(graph.importersOf('e2e/pages/p7.ts')).toEqual(
      Array.from({ length: 10 }, (_, k) => `e2e/s${String(7 + 100 * k)}.spec.ts`).sort(),
    );
  });
});
