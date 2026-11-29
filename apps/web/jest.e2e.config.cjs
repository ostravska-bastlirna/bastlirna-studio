/** End-to-end tests against a running web app with tusd and RustFS (e2e/upload.e2e.ts). */
// eslint-disable-next-line @typescript-eslint/no-require-imports -- CommonJS Jest config
const base = require('./jest.config.cjs');

module.exports = {
  ...base,
  roots: ['<rootDir>/e2e'],
  testMatch: ['**/*.e2e.ts'],
  testTimeout: 120_000,
};
