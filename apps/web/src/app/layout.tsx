import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import '@fontsource/ibm-plex-mono/600.css';
import './globals.css';

import type { Metadata } from 'next';
import type { ReactNode } from 'react';

import { NextIntlClientProvider } from 'next-intl';
import { getMessages, getTranslations } from 'next-intl/server';

import { SiteHeader } from '@/components/navigation/site-header';
import { LOCALE } from '@/i18n/request';

export const generateMetadata = async (): Promise<Metadata> => {
  const t = await getTranslations('app');

  return { title: t('name'), robots: { index: false, follow: false } };
};

type RootLayoutProps = { children: ReactNode };

const RootLayout = async ({ children }: RootLayoutProps) => {
  const t = await getTranslations('app');

  return (
    <html lang={LOCALE}>
      <body className="min-h-dvh antialiased">
        <a
          href="#content"
          className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:bg-azure focus:px-3 focus:py-2 focus:text-ground"
        >
          {t('skipToContent')}
        </a>
        <NextIntlClientProvider messages={await getMessages()}>
          <SiteHeader />
          {children}
        </NextIntlClientProvider>
      </body>
    </html>
  );
};

export default RootLayout;
