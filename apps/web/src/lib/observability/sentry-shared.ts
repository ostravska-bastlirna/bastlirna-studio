import type { ErrorEvent } from '@sentry/nextjs';

// agents-md boilerplate/sentry/sentry.shared.ts, with Sentry Logs enabled.

export const ignoreErrors: (string | RegExp)[] = [];

export const ignoreErrorMessages: string[] = [];

export const getSentryClientDsn = () => process.env.NEXT_PUBLIC_SENTRY_DSN?.trim();

export const getSentryServerDsn = () => process.env.SENTRY_DSN?.trim() || getSentryClientDsn();

export const sanitizeSentryEvent = (event: ErrorEvent): ErrorEvent => {
  // Keep form values, credentials, cookies, signed URLs, and user identity out of diagnostics.
  delete event.user;
  delete event.extra;
  delete event.breadcrumbs;

  if (event.request) {
    delete event.request.data;
    delete event.request.cookies;
    delete event.request.headers;
    delete event.request.query_string;

    if (event.request.url) {
      event.request.url = event.request.url.split(/[?#]/)[0] ?? '';
    }
  }

  return event;
};

export const sentryBaseConfig = {
  sendDefaultPii: false,
  tracesSampleRate: 0,
  skipOpenTelemetrySetup: true,
  attachStacktrace: true,
  enableLogs: true,
  environment:
    process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT?.trim() || process.env.NODE_ENV || 'development',
  beforeSend: sanitizeSentryEvent,
};
