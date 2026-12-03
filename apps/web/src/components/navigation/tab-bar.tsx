'use client';

import { BookOpen, Clapperboard, LayoutDashboard, type LucideIcon, SquarePlus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

import { isCurrentPath, NAV_LINKS } from './nav-links';

// Each icon says what the item is; the label below always says it in words too.
const ICONS: Record<(typeof NAV_LINKS)[number]['key'], LucideIcon> = {
  dashboard: LayoutDashboard,
  gallery: Clapperboard,
  new: SquarePlus,
  howItWorks: BookOpen,
};

/**
 * Phone navigation in thumb reach: four cells, each an icon over its label. The current
 * cell is marked by a bar along its top edge, not by colour alone. Hidden from `sm` up,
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
      <ul className="grid grid-cols-4 divide-x divide-line">
        {NAV_LINKS.map((link) => {
          const current = isCurrentPath(pathname, link.href);
          const Icon = ICONS[link.key];

          return (
            <li key={link.key}>
              <Link
                href={link.href}
                aria-current={current ? 'page' : undefined}
                className="relative flex h-16 flex-col items-center justify-center gap-1 px-1 text-center text-muted hover:text-azure aria-[current=page]:text-ink"
              >
                {current ? (
                  <span aria-hidden className="absolute inset-x-0 top-0 h-0.5 bg-azure" />
                ) : null}
                <Icon
                  aria-hidden
                  strokeWidth={1.5}
                  strokeLinecap="square"
                  strokeLinejoin="miter"
                  className={`size-5 ${current ? 'text-azure' : ''}`}
                />
                <span className="text-xs leading-tight lowercase">{t(`links.${link.key}`)}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
};
