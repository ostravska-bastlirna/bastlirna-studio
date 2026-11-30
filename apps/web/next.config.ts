import path from 'node:path';

import type { NextConfig } from 'next';
import createNextIntlPlugin from 'next-intl/plugin';

const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts');

const config: NextConfig = {
  // Self-contained server for the container image; tracing starts at the workspace root.
  output: 'standalone',
  outputFileTracingRoot: path.resolve(process.cwd(), '../..'),
  // Workspace packages are TypeScript sources.
  transpilePackages: ['@studio/contracts', '@studio/db'],
  // Native SQLite binding stays a Node.js require, never bundled.
  serverExternalPackages: ['better-sqlite3'],
  poweredByHeader: false,
  // forbidden() / unauthorized() in requireViewer.
  experimental: { authInterrupts: true },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'same-origin' },
          { key: 'X-Frame-Options', value: 'DENY' },
        ],
      },
    ];
  },
};

export default withNextIntl(config);
