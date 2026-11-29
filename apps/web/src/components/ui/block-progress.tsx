type BlockProgressProps = {
  label: string;
  /** Omit for work that cannot be measured: the bar scans without inventing a number. */
  value?: { completed: number; total: number; text: string } | undefined;
  blocks?: number;
};

/** Terminal-style block bar. Filled blocks are real progress; the head block blinks. */
export const BlockProgress = ({ label, value, blocks = 32 }: BlockProgressProps) => {
  if (!value) {
    return (
      <div
        role="progressbar"
        aria-label={label}
        aria-busy="true"
        className="relative flex h-4 gap-px overflow-hidden"
      >
        {Array.from({ length: blocks }, (_, index) => (
          <span key={index} aria-hidden className="h-full flex-1 bg-line/40" />
        ))}
        <span aria-hidden className="absolute inset-y-0 left-0 w-1/16 animate-scan bg-azure" />
      </div>
    );
  }

  const ratio = value.total > 0 ? Math.min(1, Math.max(0, value.completed / value.total)) : 0;
  const filled = Math.floor(ratio * blocks);
  const percent = Math.floor(ratio * 100);

  return (
    <div className="flex flex-col gap-2">
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-valuetext={value.text}
        className="flex h-4 gap-px"
      >
        {Array.from({ length: blocks }, (_, index) => (
          <span
            key={index}
            aria-hidden
            className={`h-full flex-1 ${index < filled ? 'bg-azure' : index === filled && ratio < 1 ? 'animate-blink bg-azure-bright' : 'bg-line/40'}`}
          />
        ))}
      </div>
      <p className="flex justify-between text-xs text-muted">
        <span>{value.text}</span>
        <span className="text-ink">{percent} %</span>
      </p>
    </div>
  );
};
