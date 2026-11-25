import { type ReactElement, useId } from "react";

export interface EmptyStateProps {
  variant: "no_data" | "none_yet" | "no_match";
  title: string;
  body?: string;
  action: ReactElement;
  headingLevel?: "h2" | "h3";
}

export function EmptyState({ variant, title, body, action, headingLevel = "h3" }: EmptyStateProps) {
  const id = useId();
  const Heading = headingLevel;
  return (
    <div
      data-slot="empty-state"
      data-variant={variant}
      className="relative isolate overflow-hidden rounded-md border border-border p-4 text-center"
    >
      <svg
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 -z-10 size-full text-border"
        width="100%"
        height="100%"
      >
        <defs>
          <pattern id={`empty-${id}`} width="16" height="16" patternUnits="userSpaceOnUse">
            <circle cx="1" cy="1" r="1" fill="currentColor" />
          </pattern>
        </defs>
        <rect width="100%" height="100%" fill={`url(#empty-${id})`} />
      </svg>
      <div className="mx-auto flex max-w-sm flex-col items-center gap-3 py-4">
        <Heading className="bg-background text-sm font-medium text-foreground">{title}</Heading>
        {body !== undefined && (
          <p className="bg-background text-sm text-muted-foreground">{body}</p>
        )}
        {action}
      </div>
    </div>
  );
}
