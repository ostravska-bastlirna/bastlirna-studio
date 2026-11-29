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
  },
  experimental__runtimeEnv: {},
  emptyStringAsUndefined: true,
  skipValidation: process.env.SKIP_ENV_VALIDATION === '1',
});
