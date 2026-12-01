'use client';

import { useEffect, useId, useRef, useState } from 'react';

import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

import { UploadIndicator } from '@/components/recordings/upload-indicator';

import { isCurrentPath, NAV_LINKS } from './nav-links';

/** Wordmark and, from `sm` up, a menu that opens like a terminal listing of commands. */
export const SiteHeader = () => {
  const t = useTranslations('nav');
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);

  // Close on navigation.
  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!open) {
      return undefined;
    }

    panel.current?.querySelector('a')?.focus();

    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        button.current?.focus();
      }
    };
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node;

      if (!panel.current?.contains(target) && !button.current?.contains(target)) {
        setOpen(false);
      }
    };

    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointer);

    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointer);
    };
  }, [open]);

  return (
    <header className="relative z-20 border-b border-line pt-[env(safe-area-inset-top)]">
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-3 sm:px-8">
        <Link href="/" className="text-sm font-medium text-ink hover:text-azure">
          {t('home')}
        </Link>
        <div className="flex items-center gap-4">
          <UploadIndicator />
          <button
            ref={button}
            type="button"
            aria-expanded={open}
            aria-controls={panelId}
            onClick={() => setOpen((value) => !value)}
            className="hidden items-center gap-3 border border-line sm:flex px-3 py-1.5 text-xs text-ink hover:border-azure hover:text-azure aria-expanded:border-azure aria-expanded:text-azure"
          >
            <span aria-hidden className="flex w-4 flex-col gap-[3px]">
              <span
                className={`h-px w-full bg-current ${open ? 'translate-y-[4px] rotate-45' : ''}`}
              />
              <span className={`h-px w-full bg-current ${open ? 'opacity-0' : ''}`} />
              <span
                className={`h-px w-full bg-current ${open ? '-translate-y-[4px] -rotate-45' : ''}`}
              />
            </span>
            {open ? t('close') : t('open')}
          </button>
        </div>
      </div>

      <nav
        ref={panel}
        id={panelId}
        aria-label={t('label')}
        hidden={!open}
        className="absolute inset-x-0 top-full hidden border-b border-line bg-surface sm:block"
      >
        <ul className="mx-auto flex max-w-6xl flex-col px-4 py-3 sm:px-8">
          {NAV_LINKS.map((link, index) => {
            const current = isCurrentPath(pathname, link.href);

            return (
              <li
                key={link.key}
                className="animate-reveal"
                style={{ animationDelay: `${index * 60}ms` }}
              >
                <Link
                  href={link.href}
                  aria-current={current ? 'page' : undefined}
                  className="group flex flex-wrap items-baseline gap-x-4 gap-y-1 py-3 hover:text-azure"
                >
                  <span className="w-6 shrink-0 text-xs text-azure">
                    {current ? t('current') : '>'}
                  </span>
                  <span className="text-lg tracking-[-0.03em] lowercase">
                    {t(`links.${link.key}`)}
                  </span>
                  <span className="text-xs text-muted group-hover:text-azure">
                    {t(`commands.${link.key}`)}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
    </header>
  );
};
