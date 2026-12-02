/** @type {import('jest').Config} */
module.exports = {
  testEnvironment: 'node',
  roots: ['<rootDir>/src'],
  testMatch: ['**/__tests__/**/*.test.ts?(x)'],
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/src/$1',
    '^server-only$': '<rootDir>/src/__mocks__/server-only.ts',
  },
  // client-zip ships ESM only; ts-jest compiles it to CommonJS like our own sources.
  transformIgnorePatterns: [
    '/node_modules/(?!(\\.pnpm/client-zip@[^/]+/node_modules/)?client-zip/)',
  ],
  transform: {
    '/client-zip/.+\\.js$': ['ts-jest', { tsconfig: { allowJs: true, module: 'commonjs' } }],
    '^.+\\.tsx?$': [
      'ts-jest',
      {
        tsconfig: {
          module: 'node16',
          moduleResolution: 'node16',
          jsx: 'react-jsx',
          verbatimModuleSyntax: false,
          esModuleInterop: true,
        },
        diagnostics: { ignoreCodes: ['TS151001'] },
      },
    ],
  },
};
