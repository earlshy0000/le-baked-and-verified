import { ESLint } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';

// Guards the 02 §2 dependency rule: the lint config must reject I/O imports in src/core.
const VIRTUAL_FILE = 'src/core/__purity__.ts';
// The virtual file is not in tsconfig, so lint it without type information.
const lint = new ESLint({
  overrideConfig: { files: [VIRTUAL_FILE], ...tseslint.configs.disableTypeChecked },
});

async function errorsFor(code: string): Promise<string[]> {
  const [result] = await lint.lintText(code, { filePath: VIRTUAL_FILE });
  return (result?.messages ?? [])
    .filter((m) => m.ruleId === 'no-restricted-imports')
    .map((m) => m.message);
}

describe('src/core import restriction', () => {
  it.each([
    "import { readFileSync } from 'node:fs';",
    "import { readFileSync } from 'fs';",
    "import { execSync } from 'child_process';",
    "import { x } from '../adapters/git.js';",
    "import { x } from '../../llm/provider.js';",
  ])('rejects %s', async (code) => {
    expect(await errorsFor(`${code}\nexport const y = x;\n`)).not.toHaveLength(0);
  });

  it('allows pure relative imports', async () => {
    expect(await errorsFor("import { x } from './tiers.js';\nexport const y = x;\n")).toHaveLength(
      0,
    );
  });
});
