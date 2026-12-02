import { readDatabase } from '@/lib/data/database';
import { apiErrorResponse } from '@/lib/observability/api-error-response';

export const dynamic = 'force-dynamic';

/**
 * Container health check. Reachable without Access (proxy.ts skips it) because Docker
 * calls it from inside the container; it reveals nothing but ok or not.
 */
export const GET = () => {
  try {
    readDatabase().prepare('SELECT 1').get();

    return Response.json({ status: 'ok' }, { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    return apiErrorResponse({
      body: { status: 'error' },
      status: 503,
      code: 'database_unavailable',
      endpoint: 'health',
      message: 'health check could not read the database',
      error,
    });
  }
};
