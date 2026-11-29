import type { ButtonHTMLAttributes } from 'react';

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { tone?: 'primary' | 'quiet' };

const TONES = {
  primary:
    'bg-azure text-ground hover:bg-azure-bright disabled:bg-line disabled:text-muted px-5 py-3 text-sm font-medium',
  quiet:
    'border border-line text-ink hover:border-azure hover:text-azure disabled:text-muted disabled:hover:border-line px-3 py-1.5 text-xs',
} as const;

/** Square, flat buttons (brand: radius 0, no shadows); primary actions use azure. */
export const Button = ({
  tone = 'primary',
  className = '',
  type = 'button',
  ...props
}: ButtonProps) => (
  <button
    type={type}
    className={`inline-flex w-fit items-center gap-2 disabled:cursor-not-allowed ${TONES[tone]} ${className}`}
    {...props}
  />
);
