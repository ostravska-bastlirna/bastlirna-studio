import 'server-only';

import { createRemoteJWKSet, jwtVerify } from 'jose';

import { env } from '@/env';

export type Viewer = { email: string };

export class AccessDeniedError extends Error {
  constructor(readonly reason: 'missing_token' | 'invalid_token' | 'not_organizer') {
    super(`Access denied: ${reason}`);
    this.name = 'AccessDeniedError';
  }
}

export const ACCESS_HEADER = 'cf-access-jwt-assertion';

let jwks: ReturnType<typeof createRemoteJWKSet> | null = null;

const keys = (team: string) => {
  jwks ??= createRemoteJWKSet(new URL(`https://${team}/cdn-cgi/access/certs`));

  return jwks;
};

const allow = (email: string): Viewer => {
  const normalized = email.trim().toLowerCase();

  if (!env.ORGANIZER_EMAILS.includes(normalized)) {
    throw new AccessDeniedError('not_organizer');
  }

  return { email: normalized };
};

/**
 * Verifies the Cloudflare Access JWT (signature, issuer, audience, expiry) and the
 * organizer allowlist. Joining the Docker network is never enough: requests that reach
 * the container without a valid token are rejected.
 */
export const verifyAccess = async (token: string | null): Promise<Viewer> => {
  if (env.STUDIO_DEV_USER_EMAIL && env.NODE_ENV !== 'production') {
    return allow(env.STUDIO_DEV_USER_EMAIL);
  }

  if (!token) {
    throw new AccessDeniedError('missing_token');
  }

  const team = env.CF_ACCESS_TEAM_DOMAIN;
  const audience = env.CF_ACCESS_AUD;

  if (!team || !audience) {
    throw new AccessDeniedError('invalid_token');
  }

  try {
    const { payload } = await jwtVerify(token, keys(team), { issuer: `https://${team}`, audience });

    if (typeof payload.email !== 'string') {
      throw new AccessDeniedError('invalid_token');
    }

    return allow(payload.email);
  } catch (error) {
    if (error instanceof AccessDeniedError) {
      throw error;
    }

    throw new AccessDeniedError('invalid_token');
  }
};
