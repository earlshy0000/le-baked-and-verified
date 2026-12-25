// Builds examples/demo-project/ into a git repo with a fixed, synthetic history so
// `bake-verify assess` can run end to end, plus a month of synthetic results for `ingest` and
// `flaky` (scripts/demo-results.ts). Usage: pnpm demo [targetDir]
import { execFileSync } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, realpathSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDemoResults } from './demo-results.js';

const SOURCE = fileURLToPath(new URL('../examples/demo-project/', import.meta.url));
const DEFAULT_TARGET = resolve('.bake-verify/demo-project');

// Commits relative to `now`. The first is outside the 90-day window, so it adds no churn.
// In-window churn: checkout 80 + 40 = 120, login 40, search 0 (its only edit is too old).
const HISTORY: { ageDays: number; message: string; append?: [string, number][] }[] = [
  { ageDays: 120, message: 'initial demo shop' },
  { ageDays: 100, message: 'search: tune ranking', append: [['src/search/query.ts', 10]] },
  { ageDays: 60, message: 'checkout: add vouchers', append: [['src/checkout/cart.ts', 80]] },
  { ageDays: 30, message: 'login: remember me', append: [['src/auth/session.ts', 40]] },
  { ageDays: 10, message: 'checkout: fix rounding', append: [['src/checkout/cart.ts', 40]] },
];

export function buildDemoRepo(target: string, now: Date): void {
  if (existsSync(target)) throw new Error(`demo target already exists: ${target}`);
  cpSync(SOURCE, target, { recursive: true });
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: '/dev/null', // keep the user's signing, hooks and diff drivers out
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Demo',
    GIT_AUTHOR_EMAIL: 'demo@example.invalid',
    GIT_COMMITTER_NAME: 'Demo',
    GIT_COMMITTER_EMAIL: 'demo@example.invalid',
  };
  const git = (args: string[], extra: Record<string, string> = {}) =>
    execFileSync('git', args, { cwd: target, env: { ...env, ...extra }, stdio: 'ignore' });

  git(['init', '-q', '-b', 'main']);
  for (const { ageDays, message, append = [] } of HISTORY) {
    for (const [file, count] of append) {
      for (let i = 0; i < count; i++) {
        appendFileSync(
          join(target, file),
          `export const change${String(ageDays)}_${String(i)} = ${String(i)};\n`,
        );
      }
    }
    git(['add', '-A']);
    const date = new Date(now.getTime() - ageDays * 86_400_000).toISOString();
    git(['commit', '-q', '-m', message], { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date });
  }
}

function isEntrypoint(): boolean {
  const argv1 = process.argv[1];
  return (
    argv1 !== undefined && realpathSync(argv1) === realpathSync(fileURLToPath(import.meta.url))
  );
}

if (isEntrypoint()) {
  const target = resolve(process.argv[2] ?? DEFAULT_TARGET);
  // Only the default target is ours to replace; a custom one must not exist yet.
  if (target === DEFAULT_TARGET) rmSync(target, { recursive: true, force: true });
  const now = new Date();
  buildDemoRepo(target, now);
  const results = buildDemoResults(target, now);
  const config = join(target, 'bake-verify.config.yaml');
  console.log(
    [
      `Built ${target} with ${String(results.length)} synthetic test runs in results/`,
      `Run: pnpm dev assess --config ${config}`,
      `     pnpm dev ingest --config ${config} ${join(target, 'results')}/run-*`,
      `     pnpm dev flaky --config ${config}`,
    ].join('\n'),
  );
}
