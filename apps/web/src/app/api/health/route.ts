import { readDatabase } from '@/lib/data/database';

export const dynamic = 'force-dynamic';

/**
 * Container health check. Reachable without Access (proxy.ts skips it) because Docker
 * calls it from inside the container; it reveals nothing but ok or not.
 */
export const GET = () => {
  try {
    readDatabase().prepare('SELECT 1').get();

    return Response.json({ status: 'ok' }, { headers: { 'cache-control': 'no-store' } });
  } catch {
    return Response.json({ status: 'error' }, { status: 503 });
  }
};
