import * as Sentry from '@sentry/nextjs';

import {
  getSentryClientDsn,
  ignoreErrorMessages,
  ignoreErrors,
  sanitizeSentryEvent,
  sentryBaseConfig,
} from './sentry-shared';

/** Browser Sentry: public DSN only, no replay, no tracing. */
export const initWebSentry = () => {
  const dsn = getSentryClientDsn();

  Sentry.init({
    ...sentryBaseConfig,
    dsn,
    enabled: Boolean(dsn),
    integrations: [],
    ignoreErrors,
    beforeSend(event) {
      const sanitizedEvent = sanitizeSentryEvent(event);
      const message = sanitizedEvent.exception?.values?.[0]?.value ?? '';

      if (
        ignoreErrorMessages.some((ignored) =>
          message.toLocaleLowerCase().includes(ignored.toLocaleLowerCase()),
        )
      ) {
        return null;
      }

      sanitizedEvent.tags = { ...sanitizedEvent.tags, section: 'web' };

      return sanitizedEvent;
    },
  });
};
