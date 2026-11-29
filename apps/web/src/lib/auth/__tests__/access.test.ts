// jose and @t3-oss/env-nextjs are ESM-only, so both are replaced; the tests cover our logic.
const jwtVerify = jest.fn();
let mockEnv: Record<string, unknown> = {};

jest.mock('jose', () => ({ createRemoteJWKSet: jest.fn(() => 'jwks'), jwtVerify }));
jest.mock('@/env', () => ({
  get env() {
    return mockEnv;
  },
}));

import { verifyAccess } from '../access';

const configure = (overrides: Record<string, unknown> = {}) => {
  mockEnv = {
    NODE_ENV: 'production',
    ORGANIZER_EMAILS: ['org@example.test', 'second@example.test'],
    CF_ACCESS_TEAM_DOMAIN: 'team.cloudflareaccess.com',
    CF_ACCESS_AUD: 'a'.repeat(32),
    STUDIO_DEV_USER_EMAIL: undefined,
    ...overrides,
  };
};

describe('verifyAccess', () => {
  beforeEach(() => {
    jwtVerify.mockReset();
    configure();
  });

  it('rejects a request without a token', async () => {
    await expect(verifyAccess(null)).rejects.toMatchObject({ reason: 'missing_token' });
  });

  it('checks issuer and audience and returns the normalized organizer', async () => {
    jwtVerify.mockResolvedValue({ payload: { email: 'ORG@example.test' } });

    await expect(verifyAccess('token')).resolves.toEqual({ email: 'org@example.test' });
    expect(jwtVerify).toHaveBeenCalledWith('token', 'jwks', {
      issuer: 'https://team.cloudflareaccess.com',
      audience: 'a'.repeat(32),
    });
  });

  it('rejects valid tokens of people who are not organizers', async () => {
    jwtVerify.mockResolvedValue({ payload: { email: 'stranger@example.test' } });

    await expect(verifyAccess('token')).rejects.toMatchObject({ reason: 'not_organizer' });
  });

  it('rejects tokens without an email claim', async () => {
    jwtVerify.mockResolvedValue({ payload: { sub: 'service-token' } });

    await expect(verifyAccess('token')).rejects.toMatchObject({ reason: 'invalid_token' });
  });

  it('maps any verification failure to invalid_token', async () => {
    jwtVerify.mockRejectedValue(new Error('signature verification failed'));

    await expect(verifyAccess('forged')).rejects.toMatchObject({ reason: 'invalid_token' });
  });

  it('fails closed when Access is not configured', async () => {
    configure({ CF_ACCESS_TEAM_DOMAIN: undefined });

    await expect(verifyAccess('token')).rejects.toMatchObject({ reason: 'invalid_token' });
  });

  it('allows the configured developer only outside production', async () => {
    configure({ NODE_ENV: 'development', STUDIO_DEV_USER_EMAIL: 'second@example.test' });
    await expect(verifyAccess(null)).resolves.toEqual({ email: 'second@example.test' });

    configure({ NODE_ENV: 'production', STUDIO_DEV_USER_EMAIL: 'second@example.test' });
    await expect(verifyAccess(null)).rejects.toMatchObject({ reason: 'missing_token' });
    expect(jwtVerify).not.toHaveBeenCalled();
  });
});
