import { createEnv } from '@t3-oss/env-nextjs';
import { z } from 'zod';

const isProduction = process.env.NODE_ENV === 'production';

// Server-only settings. Nothing here is exposed to the browser.
export const env = createEnv({
  server: {
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    DATABASE_PATH: z.string().min(1),
    // Cloudflare Zero Trust Access: team domain (e.g. team.cloudflareaccess.com) and app AUD tag.
    CF_ACCESS_TEAM_DOMAIN: isProduction
      ? z.string().regex(/^[a-z0-9-]+\.cloudflareaccess\.com$/)
      : z.string().optional(),
    CF_ACCESS_AUD: isProduction ? z.string().min(16) : z.string().optional(),
    // Comma-separated organizer emails allowed in the app.
    ORGANIZER_EMAILS: z
      .string()
      .min(3)
      .transform((value) =>
        value
          .split(',')
          .map((item) => item.trim().toLowerCase())
          .filter(Boolean),
      ),
    // Local development only: acts as this organizer without Cloudflare Access.
    STUDIO_DEV_USER_EMAIL: isProduction ? z.undefined() : z.email().optional(),
    // Internal tusd base URL (never public; /files is proxied through this app).
    TUSD_URL: isProduction ? z.url() : z.url().optional(),
    // Signs the viewer assertion the /files proxy passes to tusd hooks.
    TUSD_HOOK_SECRET: isProduction ? z.string().min(32) : z.string().min(32).optional(),
    MAX_UPLOAD_BYTES: z.coerce
      .number()
      .int()
      .positive()
      .default(50 * 1024 ** 3),
    // Private RustFS bucket: reads only (container check, later playback).
    S3_ENDPOINT: isProduction ? z.url() : z.url().optional(),
    S3_BUCKET: isProduction ? z.string().min(3) : z.string().min(3).optional(),
    S3_ACCESS_KEY_ID: isProduction ? z.string().min(3) : z.string().min(3).optional(),
    S3_SECRET_ACCESS_KEY: isProduction ? z.string().min(8) : z.string().min(8).optional(),
    S3_REGION: z.string().default('us-east-1'),
    PIPELINE_VERSION: z.string().min(1).default('0.1.0'),
    // Bearer token Prometheus sends to /api/metrics; unset disables the endpoint.
    METRICS_TOKEN: z.string().min(32).optional(),
  },
  experimental__runtimeEnv: {},
  emptyStringAsUndefined: true,
  skipValidation: process.env.SKIP_ENV_VALIDATION === '1',
});
