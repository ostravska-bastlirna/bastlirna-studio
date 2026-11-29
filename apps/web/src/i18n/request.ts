import { getRequestConfig } from 'next-intl/server';

// Czech only for now (central default locale). Adding a locale means adding a messages file.
export const LOCALE = 'cs';

export default getRequestConfig(async () => ({
  locale: LOCALE,
  messages: (await import(`../messages/${LOCALE}.json`)).default,
}));
