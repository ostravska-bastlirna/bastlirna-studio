type TypedPromptProps = { command: string };

/** `> command` typed out in steps, followed by a blinking block cursor. */
export const TypedPrompt = ({ command }: TypedPromptProps) => (
  <p className="flex items-center text-sm text-azure">
    <span aria-hidden className="mr-2">
      &gt;
    </span>
    <span
      className="inline-block animate-type overflow-hidden whitespace-nowrap"
      style={{ '--chars': command.length } as React.CSSProperties}
    >
      {command}
    </span>
    <span aria-hidden className="ml-1 inline-block h-4 w-2 animate-blink bg-azure" />
  </p>
);
