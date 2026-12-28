import { StatusChip } from "@sumdoor/ui/components/status-chip";
import { useTranslations } from "next-intl";

import { refusalOf } from "../accounts/refusal";

const errors = {
  ambiguous_columns: "imports.error.ambiguous",
  currency_unknown: "imports.error.currency",
  duplicate_headers: "imports.error.headers",
  empty_file: "imports.error.empty",
  file: "imports.error.size",
  file_already_imported: "imports.error.already",
  file_removed: "imports.error.removed",
  import_not_pending: "imports.error.pending",
  invalid_mapping: "imports.error.mapping",
  jobs_unavailable: "imports.error.jobs",
  mapping_unavailable: "imports.error.model",
  onboarding_incomplete: "imports.error.onboarding",
  signage_required: "imports.error.sign",
  storage_unavailable: "imports.error.storage",
  targets: "imports.error.targets",
  unreadable_file: "imports.error.unreadable",
} as const;
function isReason(value: unknown): value is keyof typeof errors {
  return typeof value === "string" && Object.hasOwn(errors, value);
}
export function errorKey(error: unknown) {
  const refusal = refusalOf(error);
  if (refusal?.code === "FORBIDDEN") return "imports.error.access";
  const code = refusal?.reason?.split(":")[0] ?? error;
  return isReason(code) ? errors[code] : "imports.error.generic";
}

export function ImportError({ error }: { readonly error: unknown }) {
  const t = useTranslations();
  return (
    <div role="alert" className="flex flex-wrap items-center gap-2">
      <StatusChip variant="danger" word={t("status.error")} />
      <span>{t(errorKey(error))}</span>
    </div>
  );
}
