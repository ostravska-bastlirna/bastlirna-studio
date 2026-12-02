import * as Sentry from '@sentry/nextjs';

import { initWebSentry } from '@/lib/observability/sentry-client';

initWebSentry();

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
