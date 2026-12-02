import type { ErrorEvent } from '@sentry/nextjs';

import { createLogger } from '@/lib/log';

import { apiErrorResponse } from '../api-error-response';
import { sanitizeSentryEvent } from '../sentry-shared';

const captureException = jest.fn();
const captureMessage = jest.fn();
const scope = {
  setLevel: jest.fn(),
  setTag: jest.fn(),
  setContext: jest.fn(),
  setFingerprint: jest.fn(),
  setExtra: jest.fn(),
};
const logs = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };

jest.mock('@sentry/nextjs', () => ({
  captureException: (...args: unknown[]) => captureException(...args),
  captureMessage: (...args: unknown[]) => captureMessage(...args),
  withScope: (callback: (value: typeof scope) => void) => callback(scope),
  logger: {
    debug: (...args: unknown[]) => logs.debug(...args),
    info: (...args: unknown[]) => logs.info(...args),
    warn: (...args: unknown[]) => logs.warn(...args),
    error: (...args: unknown[]) => logs.error(...args),
  },
}));

const log = createLogger('studio_web.test');

describe('web Sentry', () => {
  const dsn = process.env.SENTRY_DSN;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.SENTRY_DSN = 'https://public@sentry.invalid/1';
    jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
    jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
  });

  afterEach(() => {
    process.env.SENTRY_DSN = dsn;
    jest.restoreAllMocks();
  });

  it('strips identity, request data and query strings from events', () => {
    const event = sanitizeSentryEvent({
      type: undefined,
      user: { email: 'someone@example.com' },
      extra: { body: 'secret' },
      breadcrumbs: [{ message: 'click' }],
      request: {
        url: 'https://studio.example/files/abc?token=secret#x',
        data: 'form',
        cookies: { session: 'x' },
        headers: { 'cf-access-jwt-assertion': 'jwt' },
        query_string: 'token=secret',
      },
    } as ErrorEvent);

    expect(event).toEqual({
      type: undefined,
      request: { url: 'https://studio.example/files/abc' },
    });
  });

  it('keeps the response contract and reports server errors once', async () => {
    const response = apiErrorResponse({
      body: { code: 'upload_service_unavailable' },
      status: 502,
      code: 'upload_service_unavailable',
      endpoint: 'files',
      message: 'tusd unreachable',
    });

    expect(response.status).toBe(502);
    await expect(response.json()).resolves.toEqual({ code: 'upload_service_unavailable' });
    expect(captureException).toHaveBeenCalledTimes(1);
    expect(scope.setFingerprint).toHaveBeenCalledWith(['files', 'upload_service_unavailable']);
  });

  it('does not report an error that was already logged', () => {
    apiErrorResponse({
      body: {},
      status: 503,
      code: 'uploads_not_configured',
      endpoint: 'files',
      message: 'not configured',
      reported: true,
    });

    expect(captureException).not.toHaveBeenCalled();
  });

  it('sends log lines as Sentry logs and errors as issues', () => {
    log.warn('upload rejected', { recording_id: 'r1', status: 409, skipped: undefined });
    log.error('tusd unreachable', { status: 502 });

    expect(logs.warn).toHaveBeenCalledWith('upload rejected', {
      logger: 'studio_web.test',
      recording_id: 'r1',
      status: 409,
    });
    expect(logs.error).toHaveBeenCalledTimes(1);
    expect(captureException).toHaveBeenCalledTimes(1);
    expect(scope.setFingerprint).toHaveBeenCalledWith(['studio_web.test', 'tusd unreachable']);
  });

  it('stays local without a DSN', () => {
    delete process.env.SENTRY_DSN;
    log.error('tusd unreachable');

    expect(logs.error).not.toHaveBeenCalled();
    expect(captureException).not.toHaveBeenCalled();
  });
});
