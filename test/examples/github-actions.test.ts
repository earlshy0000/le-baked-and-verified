import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { z } from 'zod';

const FILE = new URL('../../examples/github-actions/playwright-select.yml', import.meta.url);
const Step = z.object({
  id: z.string().optional(),
  uses: z.string().optional(),
  run: z.string().optional(),
  with: z.record(z.string(), z.unknown()).optional(),
  env: z.record(z.string(), z.string()).optional(),
});
const Workflow = z.object({
  on: z.record(z.string(), z.unknown()),
  jobs: z.record(z.string(), z.object({ if: z.string(), steps: z.array(Step) })),
});
const workflow = Workflow.parse(parse(readFileSync(FILE, 'utf8')));
const selected = workflow.jobs.selected?.steps ?? [];
const step = (id: string) => {
  const s = selected.find((x) => x.id === id);
  if (!s?.run) throw new Error(`no step ${id}`);
  return s;
};

describe('examples/github-actions/playwright-select.yml', () => {
  it('runs select on pull requests and the whole suite on main and nightly', () => {
    expect(Object.keys(workflow.on).sort()).toEqual(['pull_request', 'push', 'schedule']);
    expect(workflow.jobs.selected?.if).toBe("github.event_name == 'pull_request'");
    expect(workflow.jobs.full?.if).toBe("github.event_name != 'pull_request'");
    expect(workflow.jobs.full?.steps.some((s) => s.run === 'npx playwright test')).toBe(true);
  });

  it('checks out the full history and diffs against the base branch', () => {
    expect(selected.find((s) => s.uses?.startsWith('actions/checkout'))?.with).toEqual({
      'fetch-depth': 0,
    });
    expect(step('select').env).toEqual({ BASE_REF: '${{ github.base_ref }}' });
    expect(step('select').run).toContain('npx bake-verify select --base "origin/${BASE_REF}"');
  });
});

describe('the select and run steps, in bash with a stub npx', () => {
  let tmp: string;
  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'gha-'));
    // The stub: select prints $STUB_FILES (or fails with $STUB_EXIT); playwright records its args.
    writeFileSync(
      join(tmp, 'npx'),
      [
        '#!/usr/bin/env bash',
        'if [ "$1" = "bake-verify" ]; then',
        '  if [ "${STUB_EXIT:-0}" != 0 ]; then echo "error: Invalid bake-verify.config.yaml" >&2; exit "$STUB_EXIT"; fi',
        '  if [ "$5" = "--format" ]; then echo \'{"all":false}\'; else printf "%b" "$STUB_FILES"; fi',
        '  exit 0',
        'fi',
        'if [ "$1" = "playwright" ]; then shift 2; printf "%s\\n" "ARGS=$#" "$@" > "$OUT"; fi',
      ].join('\n'),
    );
    chmodSync(join(tmp, 'npx'), 0o755);
  });
  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  const runSteps = (stub: { files?: string; exit?: number }) => {
    const env = {
      PATH: `${tmp}:${process.env.PATH ?? ''}`,
      BASE_REF: 'main',
      GITHUB_STEP_SUMMARY: join(tmp, 'summary.md'),
      OUT: join(tmp, 'playwright-args.txt'),
      STUB_FILES: stub.files ?? '',
      STUB_EXIT: String(stub.exit ?? 0),
    };
    for (const id of ['select', 'test']) {
      const r = spawnSync('bash', ['-e', '-c', step(id).run ?? ''], {
        cwd: tmp,
        env,
        encoding: 'utf8',
      });
      if (r.status !== 0) throw new Error(`${id} failed: ${r.stderr}`);
      if (id === 'select') writeFileSync(join(tmp, 'select-stdout.txt'), r.stdout);
    }
    return {
      args: readFileSync(env.OUT, 'utf8').trimEnd().split('\n'),
      summary: readFileSync(env.GITHUB_STEP_SUMMARY, 'utf8'),
      stdout: readFileSync(join(tmp, 'select-stdout.txt'), 'utf8'),
    };
  };

  it('passes the selected specs to Playwright and lists them in the summary', () => {
    const r = runSteps({ files: 'tests/checkout/pay.spec.ts\\ntests/auth/login.spec.ts\\n' });
    expect(r.args).toEqual(['ARGS=2', 'tests/checkout/pay.spec.ts', 'tests/auth/login.spec.ts']);
    expect(r.summary).toContain('- tests/checkout/pay.spec.ts');
    expect(r.summary).toContain('{"all":false}');
  });

  it('keeps a path with spaces as one argument', () => {
    expect(runSteps({ files: 'tests/my flows/pay.spec.ts\\n' }).args).toEqual([
      'ARGS=1',
      'tests/my flows/pay.spec.ts',
    ]);
  });

  it('an empty selection runs Playwright with no file arguments (the whole suite)', () => {
    const r = runSteps({ files: '' });
    expect(r.args).toEqual(['ARGS=0']);
    expect(r.summary).toContain('Whole suite.');
  });

  it('W4: select failing gives a warning annotation and runs the whole suite', () => {
    const r = runSteps({ exit: 1 });
    expect(r.args).toEqual(['ARGS=0']);
    expect(r.stdout).toContain(
      '::warning title=bake-verify select failed::error: Invalid bake-verify.config.yaml (running the whole suite)',
    );
  });
});
