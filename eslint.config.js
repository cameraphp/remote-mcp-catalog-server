import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['node_modules/', 'dist/'] },
  js.configs.recommended,
  {
    files: ['**/*.ts'],
    extends: [tseslint.configs.recommendedTypeChecked],
    languageOptions: { parserOptions: { project: './tsconfig.json', tsconfigRootDir: import.meta.dirname } },
    rules: {
      '@typescript-eslint/no-floating-promises': [
        'error',
        { allowForKnownSafeCalls: [{ from: 'package', package: 'node:test', name: ['test', 'describe', 'it'] }] },
      ],
      'no-restricted-imports': [
        'error',
        { paths: [{ name: 'node:sqlite', message: 'Only apps/mock-backend/database.ts may use SQLite (R-ARCH-4).' }] },
      ],
    },
  },
  { files: ['apps/mock-backend/database.ts'], rules: { 'no-restricted-imports': 'off' } },
  {
    // The v1 SDK is a test-only dependency.
    files: ['apps/**/*.ts', 'packages/**/*.ts', 'scripts/**/*.ts'],
    ignores: ['apps/mock-backend/database.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [{ name: 'node:sqlite', message: 'Only apps/mock-backend/database.ts may use SQLite (R-ARCH-4).' }],
          patterns: [
            { group: ['@modelcontextprotocol/sdk*'], message: 'The v1 SDK is for the legacy client test only.' },
          ],
        },
      ],
    },
  },
);
