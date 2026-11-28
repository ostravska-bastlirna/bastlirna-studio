// Adapted from agents-md boilerplate/eslint.config.mjs.
// Differences: ESLint 10 flat config via typescript-eslint, no eslint-plugin-import
// (not compatible with ESLint 10 yet), and only deep relative imports are restricted
// because the workspace packages have no shared path alias.
import js from '@eslint/js';
import prettierRecommended from 'eslint-plugin-prettier/recommended';
import { defineConfig, globalIgnores } from 'eslint/config';
import tseslint from 'typescript-eslint';

export default defineConfig([
  globalIgnores([
    '**/node_modules',
    '**/.next',
    '**/out',
    '**/dist',
    '**/coverage',
    '**/*.snap',
    'workers/media/**',
    '**/pnpm-lock.yaml',
  ]),
  js.configs.recommended,
  tseslint.configs.strict,
  prettierRecommended,
  {
    files: ['**/*.ts', '**/*.tsx'],
    rules: {
      'prettier/prettier': 'warn',
      'no-console': ['warn', { allow: ['warn', 'error', 'info', 'debug'] }],
      'no-restricted-imports': [
        'warn',
        {
          patterns: [
            {
              group: ['../../*'],
              message: 'Use the package alias instead of deep relative imports.',
            },
          ],
        },
      ],
      'arrow-parens': ['error', 'always'],
      'object-shorthand': ['warn', 'always'],
      curly: ['error', 'all'],
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      'padding-line-between-statements': ['warn', { blankLine: 'always', prev: 'if', next: '*' }],
      '@typescript-eslint/consistent-type-imports': ['warn', { prefer: 'type-imports' }],
      '@typescript-eslint/consistent-type-definitions': ['warn', 'type'],
      '@typescript-eslint/naming-convention': [
        'error',
        {
          selector: 'variable',
          format: ['camelCase', 'PascalCase', 'UPPER_CASE'],
          leadingUnderscore: 'allow',
        },
        { selector: 'function', format: ['camelCase', 'PascalCase'], leadingUnderscore: 'allow' },
      ],
      '@typescript-eslint/no-unused-vars': [
        'warn',
        {
          args: 'after-used',
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          ignoreRestSiblings: true,
        },
      ],
      '@typescript-eslint/no-explicit-any': 'error',
    },
  },
  {
    files: ['**/*.cjs'],
    languageOptions: {
      sourceType: 'commonjs',
      globals: { module: 'writable', require: 'readonly' },
    },
  },
]);
