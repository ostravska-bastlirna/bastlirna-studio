'use client';

import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

import { isCurrentPath, NAV_LINKS } from './nav-links';

/**
 * Phone navigation in thumb reach: a terminal status line split into three cells.
 * The current cell is marked with `[*]`, not by colour alone. Hidden from `sm` up,
 * where the header menu takes over.
 */
export const TabBar = () => {
  const t = useTranslations('nav');
  const pathname = usePathname();

  return (
    <nav
      aria-label={t('label')}
      className="fixed inset-x-0 bottom-0 z-20 border-t border-line bg-surface pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] sm:hidden"
    >
      <ul className="grid grid-cols-3 divide-x divide-line">
        {NAV_LINKS.map((link) => {
          const current = isCurrentPath(pathname, link.href);

          return (
            <li key={link.key}>
              <Link
                href={link.href}
                aria-current={current ? 'page' : undefined}
                className="flex h-16 flex-col items-center justify-center gap-1 px-1 text-center text-muted hover:text-azure aria-[current=page]:text-ink"
              >
                <span aria-hidden className="text-xs text-azure">
                  {current ? t('current') : '>'}
                </span>
                <span className="text-xs leading-tight lowercase">{t(`links.${link.key}`)}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
};
