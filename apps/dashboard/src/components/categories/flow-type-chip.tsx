import type { FlowType } from "@sumdoor/categories";
import { cn } from "@sumdoor/ui/lib/utils";
import { useTranslations } from "next-intl";

import { FLOW_TYPE_MESSAGE_KEYS } from "./messages";

const BAND_CHIP = "border-border bg-card text-foreground";

// Source: B10 Contracts › Picker and editor.
const TONES = {
  income: { chip: BAND_CHIP, dot: "bg-band-income" },
  essential_regular: { chip: BAND_CHIP, dot: "bg-band-essential" },
  discretionary_irregular: { chip: BAND_CHIP, dot: "bg-band-discretionary" },
  fees_interest: { chip: BAND_CHIP, dot: "bg-band-fees" },
  savings_investment: { chip: BAND_CHIP, dot: "bg-band-savings" },
  loan_principal: { chip: BAND_CHIP, dot: "bg-band-debt" },
  refund: { chip: BAND_CHIP, dot: "bg-band-refunds" },
  transfer: { chip: BAND_CHIP, dot: "bg-transfer" },
  uncategorised: {
    chip: "border-transparent bg-muted text-muted-foreground",
    dot: "bg-muted-foreground",
  },
} as const satisfies Record<FlowType, { readonly chip: string; readonly dot: string }>;

export function FlowTypeWord({ flowType }: { readonly flowType: FlowType }) {
  const t = useTranslations();
  return (
    <>
      <span aria-hidden="true" className={cn("size-2 rounded-full", TONES[flowType].dot)} />
      {t(FLOW_TYPE_MESSAGE_KEYS[flowType])}
    </>
  );
}

export function FlowTypeChip({ flowType }: { readonly flowType: FlowType }) {
  return (
    <span
      data-slot="flow-type-chip"
      className={cn(
        "inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border px-2 text-xs font-medium",
        TONES[flowType].chip,
      )}
    >
      <FlowTypeWord flowType={flowType} />
    </span>
  );
}
