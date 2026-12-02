import { timingSafeEqual } from 'node:crypto';

import { collectMetrics } from '@studio/db';

import { env } from '@/env';
import { readDatabase } from '@/lib/data/database';
import { renderMetrics } from '@/lib/metrics/render';

export const dynamic = 'force-dynamic';

const authorized = (header: string | null, token: string) => {
  const expected = Buffer.from(`Bearer ${token}`);
  const given = Buffer.from(header ?? '');

  return given.length === expected.length && timingSafeEqual(given, expected);
};

/**
 * Prometheus scrape target. Skipped by proxy.ts (Prometheus has no Access identity) and
 * guarded here by a bearer token instead; without METRICS_TOKEN the route does not exist.
 */
export const GET = (request: Request) => {
  const token = env.METRICS_TOKEN;

  if (!token) {
    return new Response(null, { status: 404 });
  }

  if (!authorized(request.headers.get('authorization'), token)) {
    return new Response(null, { status: 401, headers: { 'www-authenticate': 'Bearer' } });
  }

  return new Response(renderMetrics(collectMetrics(readDatabase())), {
    headers: {
      'content-type': 'text/plain; version=0.0.4; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
};
