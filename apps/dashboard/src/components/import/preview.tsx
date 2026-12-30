import { Button } from "@sumdoor/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@sumdoor/ui/components/dialog";
import { Skeleton } from "@sumdoor/ui/components/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@sumdoor/ui/components/tabs";
import { cn, focusRing } from "@sumdoor/ui/lib/utils";
import { useMutation, useQueries } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useQueryState } from "nuqs";
import { type ReactNode, useState } from "react";

import { previewTabParser } from "../../lib/search-params/import";
import { useTRPC } from "../../trpc/client";
import { LoadFailed } from "../accounts/load-failed";
import { type MoneyFormat, useMoneyFormat } from "../accounts/use-money-format";
import { OverlapEvidence } from "../transactions/overlap-evidence";
import { type PreviewRow, TransactionsTable } from "../transactions/transactions-table";
import { BatchStatus } from "./batch-status";
import { Choices, needsChoice, signs } from "./choices";
import type { BatchInput, Preview } from "./contract";
import { errorKey, ImportError } from "./refusal";
import { useImportRealtime } from "./use-realtime";

const invalid = {
  date_missing: "imports.invalid.dateMissing",
  date_unreadable: "imports.invalid.dateUnreadable",
  date_after_load: "imports.invalid.dateFuture",
  amount_missing: "imports.invalid.amountMissing",
  amount_unreadable: "imports.invalid.amountUnreadable",
  amount_excess_precision: "imports.invalid.precision",
  amount_out_of_range: "imports.invalid.range",
  amount_ambiguous: "imports.invalid.ambiguous",
} as const satisfies Record<Preview["invalid"][number]["reason"], string>;
const omitted = {
  currency_missing: "imports.omitted.missing",
  currency_unreadable: "imports.omitted.unreadable",
  currency_unknown: "imports.omitted.unknown",
  currency_left_out: "imports.omitted.leftOut",
} as const satisfies Record<Preview["omitted"][number]["reason"], string>;

function toPreviewRow({
  originalCurrency,
  originalAmountMinor,
  ...row
}: Preview["rows"][number]): PreviewRow {
  return originalCurrency !== undefined && originalAmountMinor !== undefined
    ? { ...row, originalAmountMinor, originalCurrency }
    : row;
}

function Rows({ data, format }: { readonly data: Preview; readonly format: MoneyFormat }) {
  const t = useTranslations();
  const descriptions = new Map(data.rows.map((row) => [row.line, row.description]));
  return (
    <div className="space-y-4">
      <p>{t(signs[data.signage])}</p>
      <div className="flex flex-wrap gap-x-6 gap-y-2 font-mono text-xs tabular-nums">
        <span>{t("imports.preview.rows", { count: data.rows.length })}</span>
        <span>
          {data.overlaps?.length
            ? t("ledger.review.sameDay", { count: data.duplicateCount })
            : t("imports.preview.duplicates", { count: data.duplicateCount })}
        </span>
        <span>{t("imports.preview.invalid", { count: data.invalid.length })}</span>
      </div>
      {data.overlaps?.length ? (
        <section className="space-y-2 rounded-md border border-border bg-card p-4">
          <h3 className="font-medium">{t("ledger.review.overlaps")}</h3>
          <p className="text-sm text-muted-foreground">{t("ledger.review.explain")}</p>
          <ul className="divide-y divide-border">
            {data.overlaps.map(({ line, transactionId, tier, evidence }) => (
              <li
                key={line + transactionId}
                className="flex flex-wrap items-center gap-x-4 gap-y-2 py-2"
              >
                <span className="font-mono text-xs tabular-nums">
                  {t("ledger.review.line", { line })}
                </span>
                <span className="font-medium wrap-anywhere">{descriptions.get(line)}</span>
                <OverlapEvidence tier={tier} evidence={evidence} />
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {data.omitted.map(({ reason, count }) => (
        <p key={reason}>{t(omitted[reason], { count })}</p>
      ))}
      {data.invalid.length > 0 && (
        <ul className="max-h-40 space-y-1 overflow-auto rounded-md border border-border p-4">
          {data.invalid.map(({ line, reason }) => (
            <li key={line} className="flex gap-3">
              <span className="font-mono tabular-nums">{t("imports.preview.line", { line })}</span>
              {t(invalid[reason])}
            </li>
          ))}
        </ul>
      )}
      {data.rows.length > 0 && (
        <TransactionsTable mode="preview" rows={data.rows.map(toPreviewRow)} format={format} />
      )}
    </div>
  );
}

function Batch({
  data,
  input,
  format,
  apply,
  index,
}: {
  readonly data: Preview;
  readonly input: BatchInput;
  readonly format: MoneyFormat;
  readonly apply: (value: BatchInput) => void;
  readonly index: number;
}) {
  const t = useTranslations();
  const currency = data.rows[0]?.currency;
  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-base font-medium">
          {currency
            ? t("imports.preview.currency", { currency })
            : t("imports.preview.batch", { index })}
        </h2>
        <span role="status">
          <BatchStatus state={data.status} />
        </span>
      </div>
      {data.status === "completed" && (
        <div className="space-y-3">
          <p>
            {t("imports.preview.loaded", {
              count: data.row_count,
              invalid: data.invalid_row_count,
            })}
          </p>
          <Link
            className={cn(
              "underline decoration-1 decoration-input underline-offset-3 hover:decoration-foreground",
              focusRing,
            )}
            href={"/transactions?importBatch=" + input.id}
          >
            {t("imports.preview.transactions")}
          </Link>
          <Link
            className={cn("block w-fit underline underline-offset-3", focusRing)}
            href="/transactions?view=review"
          >
            {t("ledger.review.reviewLink")}
          </Link>
        </div>
      )}
      {data.status === "failed" && <p role="alert">{t("imports.preview.failed")}</p>}
      {data.status === "pending" &&
        (needsChoice(data) ? (
          <Choices data={data} input={input} apply={apply} />
        ) : (
          <Rows data={data} format={format} />
        ))}
    </section>
  );
}

interface PreviewProps {
  readonly ids: readonly string[];
  readonly spaceId: string;
  readonly next: string | null;
}

export function createPreviewInterval() {
  const startingUpdates = new Map<string, number>();
  return (
    id: string,
    status: Preview["status"] | undefined,
    accepted: boolean,
    updates: number,
  ) => {
    if (status !== "running" && !(status === "pending" && accepted)) {
      startingUpdates.delete(id);
      return false;
    }
    const start = startingUpdates.get(id) ?? updates;
    startingUpdates.set(id, start);
    const reads = updates - start;
    return reads < 26 ? Math.min(1000 * 2 ** reads, 15000) : false;
  };
}

export function PreviewStep({ ids, spaceId, next }: PreviewProps) {
  const t = useTranslations();
  const trpc = useTRPC();
  const { format, queries } = useMoneyFormat();
  const [inputs, setInputs] = useState<BatchInput[]>(() => ids.map((id) => ({ id })));
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [accepted, setAccepted] = useState(() => new Set<string>());
  const [failures, setFailures] = useState<Record<string, unknown>>({});
  const confirm = useMutation(
    trpc.imports.confirm.mutationOptions({ meta: { deferRouterRefresh: true } }),
  );
  const [interval] = useState(createPreviewInterval);
  const results = useQueries({
    queries: inputs.map((input) =>
      trpc.imports.preview.queryOptions(input, {
        retry: false,
        staleTime: 0,
        refetchInterval: ({ state }) =>
          interval(
            input.id,
            state.data?.data.status,
            accepted.has(input.id),
            state.dataUpdateCount,
          ),
      }),
    ),
  });
  const complete = results.every((result) => result.data?.data.status === "completed");
  useImportRealtime(
    spaceId,
    results.some(
      (result) => result.data?.data.status === "pending" || result.data?.data.status === "running",
    ),
  );
  const pending = inputs.filter(
    ({ id }, i) => results[i]?.data?.data.status === "pending" && !accepted.has(id),
  );
  const ready = results.every((result) => result.isSuccess && !needsChoice(result.data.data));

  async function submit() {
    setSending(true);
    setOpen(false);
    setFailures({});
    try {
      await Promise.all(
        pending.map(async (input) => {
          try {
            await confirm.mutateAsync(input);
            setAccepted((current) => new Set(current).add(input.id));
          } catch (error) {
            setFailures((current) => ({ ...current, [input.id]: error }));
          }
        }),
      );
    } finally {
      setSending(false);
    }
  }

  if (queries.some((query) => query.isError))
    return (
      <LoadFailed
        message={t("imports.error.generic")}
        queries={queries}
        onRetry={() => void Promise.all(queries.map((query) => query.refetch()))}
      />
    );
  const panels = inputs.map((input, i) => {
    const result = results[i];
    if (result?.isError)
      return (
        <LoadFailed
          key={input.id}
          message={t(errorKey(result.error))}
          queries={[result]}
          onRetry={() => void result.refetch()}
        />
      );
    if (!format || !result?.data) return <Skeleton key={input.id} className="h-48 w-full" />;
    const data = result.data.data;
    return (
      <div key={input.id} className="space-y-3">
        <Batch
          input={input}
          index={i + 1}
          data={data}
          format={format}
          apply={(value) =>
            setInputs((current) => current.map((item) => (item.id === value.id ? value : item)))
          }
        />
        {failures[input.id] && data.status === "pending" ? (
          <ImportError error={failures[input.id]} />
        ) : null}
      </div>
    );
  });
  const tabs = results.flatMap((result, index) => {
    const id = inputs[index]?.id;
    if (!id || result.data?.data.status !== "pending") return [];
    const currency = result.data.data.rows[0]?.currency;
    return [
      {
        id,
        label: currency ?? t("imports.preview.batch", { index: index + 1 }),
        content: panels[index],
      },
    ];
  });
  return (
    <div className="space-y-8">
      {tabs.length > 1 ? (
        <>
          {panels.filter((_, i) => results[i]?.data?.data.status !== "pending")}
          <BatchTabs tabs={tabs} />
        </>
      ) : (
        panels
      )}
      {ready && pending.length > 0 && format && (
        <div className="flex justify-end">
          <Button disabled={sending} onClick={() => setOpen(true)}>
            {t("imports.confirm.open")}
          </Button>
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>{t("imports.confirm.title")}</DialogTitle>
                <DialogDescription>
                  {t("imports.confirm.effect", { count: pending.length })}
                </DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <Button variant="outline" onClick={() => setOpen(false)}>
                  {t("imports.cancel")}
                </Button>
                <Button disabled={sending} onClick={() => void submit()}>
                  {t("imports.confirm.submit")}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </div>
      )}
      {complete && next && (
        <Button variant="outline" render={<Link href={next} />}>
          {t("imports.preview.return")}
        </Button>
      )}
    </div>
  );
}

function BatchTabs({
  tabs,
}: {
  readonly tabs: readonly { id: string; label: string; content: ReactNode }[];
}) {
  const t = useTranslations();
  const [view, choose] = useQueryState("view", previewTabParser);
  const active = tabs.find((tab) => tab.id === view) ?? tabs[0];
  if (!active) return null;
  return (
    <Tabs value={active.id} onValueChange={(id) => void choose(id)} className="gap-5">
      <TabsList scroll aria-label={t("imports.preview.batches")}>
        {tabs.map((tab) => (
          <TabsTrigger key={tab.id} value={tab.id}>
            {tab.label}
          </TabsTrigger>
        ))}
      </TabsList>
      {tabs.map((tab) => (
        <TabsContent key={tab.id} value={tab.id}>
          {tab.id === active.id ? tab.content : null}
        </TabsContent>
      ))}
    </Tabs>
  );
}
