import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildDemoRepo } from '../../scripts/demo-repo.js';

let tmp: string;
beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'bake-verify-epipe-'));
  buildDemoRepo(join(tmp, 'demo'), new Date());
});
afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe('stdout closed early (bake-verify … | head)', () => {
  it('exits quietly with code 0 instead of an EPIPE stack trace', async () => {
    const child = spawn(
      resolve('node_modules/.bin/tsx'),
      [
        resolve('src/cli/index.ts'),
        'assess',
        '--json',
        '-c',
        join(tmp, 'demo', 'bake-verify.config.yaml'),
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    // Close our end before the CLI writes anything, as head does after its first lines.
    child.stdout.destroy();
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    const code = await new Promise<number | null>((done) => child.on('close', done));
    expect({ code, stderr: stderr.replace(/^warning: .*\n/gm, '') }).toEqual({
      code: 0,
      stderr: '',
    });
  });
});
