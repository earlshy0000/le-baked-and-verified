// What npm would publish: only dist/, migrations/, README, LICENSE and package.json, with the CLI
// and migrations present. Run after `pnpm build` (prepublishOnly does both).
import { execFileSync } from 'node:child_process';

const out = execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
  encoding: 'utf8',
});
const [pack] = JSON.parse(out) as { files: { path: string }[]; size: number }[];
if (!pack) throw new Error('npm pack printed nothing');
const files = pack.files.map((f) => f.path);
const allowed = /^(dist\/.+|migrations\/.+\.sql|README\.md|LICENSE|package\.json)$/;
const extra = files.filter((f) => !allowed.test(f));
const required = [
  'dist/cli/index.js',
  'migrations/0001_initial.sql',
  'README.md',
  'LICENSE',
  'package.json',
];
const missing = required.filter((f) => !files.includes(f));
if (extra.length > 0 || missing.length > 0) {
  console.error(
    `npm package is wrong. Unexpected: ${extra.join(', ') || 'none'}. Missing: ${missing.join(', ') || 'none'}.`,
  );
  process.exit(1);
}
console.log(
  `npm package ok: ${String(files.length)} files, ${String(Math.round(pack.size / 1024))} KB packed`,
);
