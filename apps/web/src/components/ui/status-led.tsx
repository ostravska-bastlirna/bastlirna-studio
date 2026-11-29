type StatusLedProps = {
  tone: 'azure' | 'amber' | 'off';
  blinking?: boolean;
  label: string;
};

const TONES = { azure: 'bg-azure', amber: 'bg-amber', off: 'bg-line' } as const;

/** A square LED; the label is always present for screen readers (meaning never by color). */
export const StatusLed = ({ tone, blinking = false, label }: StatusLedProps) => (
  <span className="inline-flex items-center">
    <span aria-hidden className={`size-2 ${TONES[tone]} ${blinking ? 'animate-led' : ''}`} />
    <span className="sr-only">{label}</span>
  </span>
);
