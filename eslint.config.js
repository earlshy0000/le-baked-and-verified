// @ts-check
import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      'dist/',
      'coverage/',
      'node_modules/',
      'examples/',
      '.bake-verify/',
      '.suite-health/',
      'test/fixtures/import-graph/',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  {
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-non-null-assertion': 'error',
    },
  },
  {
    // 02 §2 dependency rule: src/core is pure. No I/O, no adapters, no llm.
    files: ['src/core/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            'fs',
            'fs/promises',
            'path',
            'child_process',
            'http',
            'https',
            'net',
            'os',
            'worker_threads',
            'better-sqlite3',
            'simple-git',
            'ts-morph',
            'ollama',
          ].map((name) => ({ name, message: 'src/core must stay pure (02 §2).' })),
          patterns: [
            { group: ['node:*'], message: 'src/core must not import Node built-ins (02 §2).' },
            {
              group: [
                '**/adapters',
                '**/adapters/**',
                '**/llm',
                '**/llm/**',
                '**/cli',
                '**/cli/**',
              ],
              message: 'src/core must not import adapters, llm or cli (02 §2).',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['**/*.js'],
    ...tseslint.configs.disableTypeChecked,
  },
  prettier,
);
