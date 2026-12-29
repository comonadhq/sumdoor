"use client";

import type { AppRouter } from "@sumdoor/api/trpc";
import { Button } from "@sumdoor/ui/components/button";
import type { inferRouterOutputs } from "@trpc/server";
import { useTranslations } from "next-intl";
import { type ReactNode, useState } from "react";

import { FLOW_TYPE_MESSAGE_KEYS } from "../categories/messages";
import { KIND_MESSAGE_KEYS } from "../transactions/search-filter";
import type { useChoices } from "./rule-fields";

type Preview = inferRouterOutputs<AppRouter>["rules"]["preview"];
type Skip = Preview["skipped"][number];
type Choices = ReturnType<typeof useChoices>;
type Entry = { id: string; notes: string[] };

export function digits(value: ReactNode) {
  return <span className="font-mono tabular-nums">{value}</span>;
}

const pageSize = 10;
function TransactionIds({ rows }: { rows: Entry[] }) {
  const t = useTranslations("rules");
  const [start, setStart] = useState<number | null>(null);
  if (!rows.length) return null;
  return (
    <div className="space-y-2">
      <Button
        variant="link"
        aria-expanded={start !== null}
        onClick={() => setStart(start === null ? 0 : null)}
      >
        {start === null ? t("showIds") : t("hideIds")}
      </Button>
      {start !== null && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={start === 0}
              onClick={() => setStart(start - pageSize)}
            >
              {t("previousIds")}
            </Button>
            <span aria-live="polite">
              {t.rich("range", {
                start: start + 1,
                end: Math.min(start + pageSize, rows.length),
                count: rows.length,
                digits,
              })}
            </span>
            <Button
              size="sm"
              variant="outline"
              disabled={start + pageSize >= rows.length}
              onClick={() => setStart(start + pageSize)}
            >
              {t("nextIds")}
            </Button>
          </div>
          <ul className="max-h-64 divide-y divide-border overflow-y-auto">
            {rows.slice(start, start + pageSize).map((row) => (
              <li key={row.id} className="space-y-1 py-2">
                <code className="break-all font-mono text-xs tabular-nums text-muted-foreground">
                  {row.id}
                </code>
                {row.notes.map((note) => (
                  <p key={note}>{note}</p>
                ))}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function counts(values: readonly string[]) {
  const total = new Map<string, number>();
  for (const value of values) total.set(value, (total.get(value) ?? 0) + 1);
  return [...total];
}

export function useSkipReasons() {
  const t = useTranslations("rules");
  return {
    earlier_rule: t("earlierRule"),
    held: t("held"),
    locked: t("locked"),
    no_match: t("noMatch"),
    unchanged: t("unchanged"),
  };
}

function Summary({ entries, skipped }: { entries: Entry[]; skipped: Skip[] }) {
  const t = useTranslations("rules");
  const reasons = useSkipReasons();
  const skips = skipped.map((row) => ({ id: row.id, notes: [reasons[row.reason]] }));
  return (
    <>
      {skips.length > 0 && (
        <section className="space-y-2 rounded-md border border-border p-3">
          <h3 className="font-medium">{t.rich("skips", { count: skips.length, digits })}</h3>
          <ul className="space-y-1 text-muted-foreground">
            {counts(skips.flatMap((row) => row.notes)).map(([reason, count]) => (
              <li key={reason}>{t.rich("reasonCount", { reason, count, digits })}</li>
            ))}
          </ul>
        </section>
      )}
      <TransactionIds rows={[...entries, ...skips]} />
    </>
  );
}

export function RunSummary({ ids, skipped }: { ids: string[]; skipped: Skip[] }) {
  const t = useTranslations("rules");
  return <Summary entries={ids.map((id) => ({ id, notes: [t("applied")] }))} skipped={skipped} />;
}

export function PreviewSummary({ preview, choices }: { preview: Preview; choices: Choices }) {
  const t = useTranslations("rules");
  const copy = useTranslations();
  const name = (items: Choices["merchantId"], value: string) =>
    items.find((item) => item.value === value)?.label ?? t("unavailable");
  const entries = preview.changes.map(({ id, actions, derived, splitFlows }) => {
    const notes = new Set<string>();
    if (actions.categoryId)
      notes.add(t("setCategory", { value: name(choices.categoryId, actions.categoryId) }));
    if (actions.displayName) notes.add(t("setName", { value: actions.displayName }));
    if (actions.merchantId)
      notes.add(t("setMerchant", { value: name(choices.merchantId, actions.merchantId) }));
    if (derived) notes.add(t("setKind", { value: copy(KIND_MESSAGE_KEYS[derived.kind]) }));
    if (actions.flowType)
      notes.add(t("setFlow", { value: copy(FLOW_TYPE_MESSAGE_KEYS[actions.flowType]) }));
    for (const part of splitFlows ?? [])
      notes.add(t("setSplit", { value: copy(FLOW_TYPE_MESSAGE_KEYS[part.flowType]) }));
    for (const tag of actions.addTagIds ?? [])
      notes.add(t("addTag", { value: name(choices.tagId, tag) }));
    for (const tag of actions.removeTagIds ?? [])
      notes.add(t("removeTag", { value: name(choices.tagId, tag) }));
    return { id, notes: [...notes] };
  });
  return (
    <>
      <p role="status">
        {preview.affectedCount
          ? t.rich("previewCount", { count: preview.affectedCount, digits })
          : t("nothing")}
      </p>
      <ul className="space-y-2 wrap-anywhere">
        {counts(entries.flatMap((entry) => entry.notes)).map(([note, count]) => (
          <li key={note}>{t.rich("actionCount", { note, count, digits })}</li>
        ))}
      </ul>
      <Summary entries={entries} skipped={preview.skipped} />
    </>
  );
}
