import * as Sentry from '@sentry/nextjs';

import { getSentryServerDsn, sentryBaseConfig } from './sentry-shared';

// Node.js and Edge runtimes: the private DSN, the public one only as a fallback.
const dsn = getSentryServerDsn();

Sentry.init({
  ...sentryBaseConfig,
  dsn,
  enabled: Boolean(dsn),
});
