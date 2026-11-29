import type { ReactNode } from 'react';

type TerminalWindowProps = {
  label: string;
  status?: ReactNode;
  children: ReactNode;
  className?: string;
};

/** Editor/terminal frame from the brand manual: title bar, file label, status line. */
export const TerminalWindow = ({
  label,
  status,
  children,
  className = '',
}: TerminalWindowProps) => (
  <section className={`border border-line bg-surface ${className}`} aria-label={label}>
    <header className="flex items-center gap-3 border-b border-line px-3 py-2">
      <span aria-hidden className="flex gap-1.5">
        <span className="size-2.5 border border-line" />
        <span className="size-2.5 border border-line" />
        <span className="size-2.5 border border-line" />
      </span>
      <span className="text-xs text-muted">{label}</span>
    </header>
    <div className="p-4">{children}</div>
    {status ? (
      <footer className="border-t border-line px-3 py-2 text-xs text-muted">{status}</footer>
    ) : null}
  </section>
);
