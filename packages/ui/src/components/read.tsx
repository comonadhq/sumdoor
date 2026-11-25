import type { ReactNode } from "react";
import { cn, focusRing } from "../lib/utils";
import type { Read, Reason } from "../read";
import { Button } from "./button";
import { Popover, PopoverContent, PopoverTrigger } from "./popover";
import { Skeleton } from "./skeleton";
import { StatusChip, type StatusChipProps } from "./status-chip";

export interface ReadValueProps<T> {
  read: Read<T>;
  renderValue: (value: T) => ReactNode;
  labels: {
    loading: string;
    updating: string;
    partial: string;
    notAvailable: string;
    notEnabled?: string;
    error: string;
    retry: string;
    reason: (reason: Reason) => string;
  };
  empty: ReactNode;
  onRetry: () => void;
}

type ReadDetailsProps = Readonly<
  Pick<StatusChipProps, "word" | "variant"> & { children: ReactNode }
>;

function ReadDetails({ word, variant, children }: ReadDetailsProps) {
  return (
    <Popover modal={false}>
      <PopoverTrigger asChild>
        <Button type="button" variant="ghost" size="chip" className="p-0">
          <StatusChip word={word} variant={variant} />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        aria-label={word}
        collisionPadding={16}
        className={cn(
          "max-h-(--radix-popover-content-available-height) max-w-(--radix-popover-content-available-width) overflow-y-auto wrap-anywhere focus-visible:outline-solid",
          focusRing,
        )}
      >
        {children}
      </PopoverContent>
    </Popover>
  );
}

export function ReadValue<T>({ read, renderValue, labels, empty, onRetry }: ReadValueProps<T>) {
  switch (read.state) {
    case "ready":
      return <>{renderValue(read.value)}</>;
    case "loading":
      return (
        <div role="status" aria-label={labels.loading}>
          <Skeleton className="h-row w-full" />
        </div>
      );
    case "updating":
      return (
        <div aria-busy="true" className="flex flex-wrap items-center gap-3">
          {renderValue(read.value)}
          <span role="status">
            <StatusChip word={labels.updating} variant="info" />
          </span>
        </div>
      );
    case "partial":
      return (
        <div className="space-y-3">
          <div role="status" className="flex flex-wrap items-center gap-2 text-sm text-warning-ink">
            <StatusChip word={labels.partial} variant="warning" />
            {read.detail ?? labels.reason(read.reason)}
          </div>
          {renderValue(read.value)}
        </div>
      );
    case "not_available":
      return (
        <ReadDetails word={labels.notAvailable} variant="neutral">
          {read.detail ?? labels.reason(read.reason)}
        </ReadDetails>
      );
    case "not_enabled":
      return (
        <ReadDetails word={labels.notEnabled ?? labels.notAvailable} variant="neutral">
          {read.detail ?? labels.reason(read.reason)}
        </ReadDetails>
      );
    case "empty":
      return <>{empty}</>;
    case "error":
      return (
        <div role="alert" className="flex flex-wrap items-center gap-3">
          <ReadDetails word={labels.error} variant="danger">
            <code>{read.requestId}</code>
          </ReadDetails>
          <Button type="button" variant="outline" onClick={onRetry}>
            {labels.retry}
          </Button>
        </div>
      );
    default: {
      const unreachable: never = read;
      return unreachable;
    }
  }
}
