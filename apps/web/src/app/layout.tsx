import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import '@fontsource/ibm-plex-mono/600.css';
import './globals.css';

import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';

import { NextIntlClientProvider } from 'next-intl';
import { getMessages, getTranslations } from 'next-intl/server';

import { SiteHeader } from '@/components/navigation/site-header';
import { StatusBar } from '@/components/navigation/status-bar';
import { TabBar } from '@/components/navigation/tab-bar';
import { ServiceWorker } from '@/components/pwa/service-worker';
import { UploadKeeper } from '@/components/recordings/upload-keeper';
import { LOCALE } from '@/i18n/request';

export const generateMetadata = async (): Promise<Metadata> => {
  const t = await getTranslations('app');

  return {
    title: t('name'),
    robots: { index: false, follow: false },
    // The manifest link is rendered in RootLayout: it needs crossOrigin="use-credentials"
    // so the Cloudflare Access cookie is sent, which metadata.manifest does not set.
    appleWebApp: { capable: true, title: 'studio', statusBarStyle: 'black-translucent' },
    formatDetection: { telephone: false },
  };
};

export const viewport: Viewport = {
  themeColor: '#05080c',
  colorScheme: 'dark',
  viewportFit: 'cover',
};

type RootLayoutProps = { children: ReactNode };

const RootLayout = async ({ children }: RootLayoutProps) => {
  const t = await getTranslations('app');

  return (
    <html lang={LOCALE}>
      <head>
        <link rel="manifest" href="/manifest.webmanifest" crossOrigin="use-credentials" />
      </head>
      <body className="min-h-dvh pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)] pb-[calc(4rem+env(safe-area-inset-bottom))] antialiased sm:pb-[env(safe-area-inset-bottom)]">
        <a
          href="#content"
          className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:bg-azure focus:px-3 focus:py-2 focus:text-ground"
        >
          {t('skipToContent')}
        </a>
        <NextIntlClientProvider messages={await getMessages()}>
          <StatusBar />
          <SiteHeader />
          {children}
          <TabBar />
          <UploadKeeper />
        </NextIntlClientProvider>
        <ServiceWorker />
      </body>
    </html>
  );
};

export default RootLayout;
