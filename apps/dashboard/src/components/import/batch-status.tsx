import type { MessageKey } from "@sumdoor/i18n";
import { StatusChip, type StatusChipProps } from "@sumdoor/ui/components/status-chip";
import { useTranslations } from "next-intl";

import type { Batch } from "./contract";

const status = {
  pending: ["imports.status.pending", "warning"],
  running: ["imports.status.running", "info"],
  completed: ["imports.status.completed", "positive"],
  failed: ["imports.status.failed", "danger"],
  undone: ["imports.status.undone", "neutral"],
} as const satisfies Record<
  Batch["status"] | "undone",
  readonly [MessageKey, StatusChipProps["variant"]]
>;

export function BatchStatus({ state }: { readonly state: keyof typeof status }) {
  const t = useTranslations();
  const [key, variant] = status[state];
  return <StatusChip variant={variant} word={t(key)} />;
}
