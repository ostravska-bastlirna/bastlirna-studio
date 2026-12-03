export const NAV_LINKS = [
  { key: 'dashboard', href: '/' },
  { key: 'gallery', href: '/gallery' },
  { key: 'new', href: '/recordings/new' },
  { key: 'howItWorks', href: '/how-it-works' },
] as const;

export const isCurrentPath = (pathname: string, href: string) =>
  href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(`${href}/`);
