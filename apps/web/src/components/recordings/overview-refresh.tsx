'use client';

import { useEffect } from 'react';

import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';

import { Button } from '@/components/ui/button';

export const OverviewRefresh = () => {
  const router = useRouter();
  const t = useTranslations('overview');
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === 'visible') {
        router.refresh();
      }
    };
    const timer = setInterval(refresh, 30000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [router]);
  return (
    <Button tone="quiet" onClick={() => router.refresh()}>
      {t('refresh')}
    </Button>
  );
};
