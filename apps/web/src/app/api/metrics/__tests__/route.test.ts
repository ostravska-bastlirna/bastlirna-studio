import { collectMetrics, migrate, openDatabase, type StudioDatabase } from '@studio/db';

import { GET } from '../route';

const mockSettings: { METRICS_TOKEN?: string } = {};
let mockDb: StudioDatabase;

jest.mock('@/env', () => ({
  get env() {
    return mockSettings;
  },
}));
jest.mock('@/lib/data/database', () => ({ readDatabase: () => mockDb }));

const TOKEN = 'metrics-token-metrics-token-metrics-token';
const scrape = (authorization?: string) =>
  GET(
    new Request('http://studio.test/api/metrics', {
      headers: authorization ? { authorization } : {},
    }),
  );

describe('GET /api/metrics', () => {
  beforeAll(() => {
    mockDb = openDatabase(':memory:');
    migrate(mockDb);
  });

  afterAll(() => mockDb.close());

  it('does not exist without a configured token', () => {
    delete mockSettings.METRICS_TOKEN;

    expect(scrape(`Bearer ${TOKEN}`).status).toBe(404);
  });

  it('rejects a missing or wrong token', () => {
    mockSettings.METRICS_TOKEN = TOKEN;

    expect(scrape().status).toBe(401);
    expect(scrape('Bearer wrong').status).toBe(401);
  });

  it('serves Prometheus text with the right token', async () => {
    mockSettings.METRICS_TOKEN = TOKEN;
    const response = scrape(`Bearer ${TOKEN}`);

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/plain; version=0.0.4');
    expect(await response.text()).toContain('studio_recordings{status="DRAFT"} 0');
    expect(collectMetrics(mockDb).worker.state).toBe('unknown');
  });
});
