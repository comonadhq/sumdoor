"use client";

import type { AppRouter } from "@sumdoor/api/trpc";
import { Button, buttonVariants } from "@sumdoor/ui/components/button";
import { Checkbox } from "@sumdoor/ui/components/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@sumdoor/ui/components/dialog";
import { Input } from "@sumdoor/ui/components/input";
import { Label } from "@sumdoor/ui/components/label";
import { Skeleton } from "@sumdoor/ui/components/skeleton";
import { StatusChip } from "@sumdoor/ui/components/status-chip";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { inferRouterInputs, inferRouterOutputs } from "@trpc/server";
import { useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState } from "react";

import { FIRST_LEDGER_DATE } from "../../lib/search-params/transactions";
import { useRouterRefresh, useTRPC } from "../../trpc/client";
import { Field } from "../accounts/field";
import { LoadFailed } from "../accounts/load-failed";
import { useMoneyFormat } from "../accounts/use-money-format";
import { DateText, SignedMoney } from "../transactions/cells";
import type { TransactionDetail } from "../transactions/door-types";
import { digits, useSkipReasons } from "./rule-summary";

type Request = inferRouterInputs<AppRouter>["rules"]["applyRule"];
type Draft = NonNullable<Request["draft"]>;
type Preview = inferRouterOutputs<AppRouter>["rules"]["preview"];
type Selection = { draft: Draft; ids: string[] };
type Review = { request: Request; preview: Preview };

function Candidate({
  id,
  checked,
  toggle,
}: {
  id: string;
  checked: boolean;
  toggle?: (value: boolean) => void;
}) {
  const trpc = useTRPC();
  const t = useTranslations("rules");
  const answer = useQuery(trpc.transactions.get.queryOptions({ id }));
  const { format } = useMoneyFormat();
  const row = answer.data;
  const controlId = useId();
  if (answer.isError)
    return (
      <LoadFailed queries={[answer]} message={t("failure")} onRetry={() => void answer.refetch()} />
    );
  if (!row || !format) return <Skeleton className="h-12" />;
  const details = (
    <span className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-2">
      <span className="min-w-0">
        <span className="block wrap-anywhere">{row.rawDescription}</span>
        <span className="flex flex-wrap gap-2 text-xs text-muted-foreground">
          {row.accountName}
          <span className="font-mono tabular-nums">
            <DateText date={row.effectiveDate} locale={format.locale} />
          </span>
        </span>
      </span>
      <SignedMoney figure={row.amountMinor} format={format} />
    </span>
  );
  return (
    <div className="flex items-center gap-3 py-3">
      {toggle ? (
        <>
          <Checkbox
            id={controlId}
            checked={checked}
            onCheckedChange={(value) => toggle(value === true)}
          />
          <Label htmlFor={controlId} className="min-w-0 flex-1 font-normal">
            {details}
          </Label>
        </>
      ) : (
        details
      )}
    </div>
  );
}

function Result({ id, done }: { id: string; done: () => void }) {
  const t = useTranslations("rules");
  const trpc = useTRPC();
  const answer = useQuery(
    trpc.rules.list.queryOptions(
      { runId: id },
      {
        refetchInterval: (query) => {
          const status = query.state.data?.run?.status;
          return status === "completed" || status === "failed" ? false : 1000;
        },
      },
    ),
  );
  const client = useQueryClient();
  const refresh = useRouterRefresh();
  const refreshed = useRef<string | null>(null);
  const run = answer.data?.run;
  useEffect(() => {
    if (run?.status !== "completed" || refreshed.current === id) return;
    refreshed.current = id;
    void client.invalidateQueries(trpc.transactions.pathFilter()).then(() => refresh.request());
  }, [client, id, refresh, run?.status, trpc]);
  if (answer.isError)
    return (
      <LoadFailed queries={[answer]} message={t("failure")} onRetry={() => void answer.refetch()} />
    );
  if (!run) return <Skeleton className="h-12" />;
  return (
    <div className="space-y-3" aria-live="polite">
      <StatusChip
        variant={
          run.status === "failed" ? "danger" : run.status === "completed" ? "positive" : "info"
        }
        word={t(run.status)}
      />
      {run.status === "completed" ? (
        <p>{t.rich("changed", { count: run.affectedCount, digits })}</p>
      ) : null}
      {run.status === "failed" ? (
        <p role="alert" className="text-destructive">
          {t("failure")}
        </p>
      ) : null}
      <Button onClick={done}>{t("done")}</Button>
    </div>
  );
}

function Picker({
  selection,
  onBack,
  done,
}: {
  selection: Selection;
  onBack: () => void;
  done: () => void;
}) {
  const t = useTranslations("rules");
  const trpc = useTRPC();
  const client = useQueryClient();
  const apply = useMutation(trpc.rules.applyRule.mutationOptions());
  const reasons = useSkipReasons();
  const [selected, setSelected] = useState<string[]>([]);
  const [review, setReview] = useState<Review | null>(null);
  const [state, setState] = useState<"idle" | "loading" | "error">("idle");
  const { draft, ids } = selection;
  const checkedIds = new Set(selected);
  async function preview() {
    setState("loading");
    const exact = { draft, transactionIds: selected };
    try {
      const result = await client.fetchQuery(
        trpc.rules.preview.queryOptions(exact, { retry: false, staleTime: 0, gcTime: 0 }),
      );
      setReview({
        preview: result,
        request: {
          ...exact,
          previewRevision: result.previewRevision,
          mutationId: crypto.randomUUID(),
        },
      });
      setState("idle");
    } catch {
      setState("error");
    }
  }
  if (apply.data) return <Result id={apply.data.runId} done={done} />;
  if (review) {
    const { preview, request } = review;
    return (
      <>
        <p className="font-medium">
          {preview.affectedCount
            ? t.rich("previewCount", { count: preview.affectedCount, digits })
            : t("nothing")}
        </p>
        <p className="wrap-anywhere">{t("setName", { value: draft.name })}</p>
        <div className="max-h-64 divide-y divide-border overflow-y-auto">
          {preview.changes.map(({ id }) => (
            <Candidate key={id} id={id} checked />
          ))}
          {preview.skipped.map(({ id, reason }) => (
            <div key={id}>
              <Candidate id={id} checked />
              <StatusChip variant="warning" word={reasons[reason]} />
            </div>
          ))}
        </div>
        {apply.isError ? (
          <p role="alert" className="text-destructive">
            {t("applyFailed")}
          </p>
        ) : null}
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            variant="outline"
            disabled={apply.isPending}
            onClick={() => {
              setReview(null);
              apply.reset();
            }}
          >
            {t("similarBack")}
          </Button>
          <Button
            disabled={!preview.affectedCount || apply.isPending}
            onClick={() => apply.mutate(request)}
          >
            {apply.isPending ? t("working") : t("similarConfirm")}
          </Button>
        </div>
      </>
    );
  }
  return (
    <>
      <p className="font-medium" aria-live="polite">
        {t.rich("found", { count: ids.length, digits })}
      </p>
      {ids.length ? (
        <div className="max-h-72 divide-y divide-border overflow-y-auto">
          {ids.map((id) => (
            <Candidate
              key={id}
              id={id}
              checked={checkedIds.has(id)}
              toggle={(checked) => {
                if (state !== "loading")
                  setSelected((old) =>
                    checked ? [...old, id] : old.filter((value) => value !== id),
                  );
              }}
            />
          ))}
        </div>
      ) : (
        <p>{t("similarEmpty")}</p>
      )}
      {state === "error" ? (
        <p role="alert" className="text-destructive">
          {t("selectionFailed")}
        </p>
      ) : null}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="outline" disabled={state === "loading"} onClick={onBack}>
          {t("edit")}
        </Button>
        <Button disabled={!selected.length || state === "loading"} onClick={() => void preview()}>
          {state === "loading" ? t("working") : t("similarReview")}
        </Button>
      </div>
    </>
  );
}

function SimilarForm({ source, close }: { source: TransactionDetail; close: () => void }) {
  const t = useTranslations("rules");
  const trpc = useTRPC();
  const client = useQueryClient();
  const list = useQuery(trpc.rules.list.queryOptions({}));
  const id = useId();
  const [name, setName] = useState(source.displayName ?? "");
  const [match, setMatch] = useState(() => source.rawDescription?.trim() ?? "");
  const [selection, setSelection] = useState<Selection | null>(null);
  const [state, setState] = useState<"idle" | "loading" | "error">("idle");
  async function find() {
    if (!list.data) return;
    const draft: Draft = {
      name: name.trim(),
      draftId: crypto.randomUUID(),
      priority: Math.max(0, ...list.data.rules.map((rule) => rule.priority)) + 1,
      effectiveFrom: FIRST_LEDGER_DATE,
      conditions: { all: [{ field: "description", op: "contains", value: match.trim() }] },
      actions: { displayName: name.trim() },
    };
    setState("loading");
    try {
      const answer = await client.fetchQuery(
        trpc.rules.preview.queryOptions(
          { draft, similarToTransactionId: source.id, transactionIds: [source.id] },
          { retry: false, staleTime: 0, gcTime: 0 },
        ),
      );
      if (!("draftId" in answer)) throw new Error("Missing draft");
      setSelection({ draft, ids: answer.similarTransactions?.map((row) => row.id) ?? [] });
      setState("idle");
    } catch {
      setState("error");
    }
  }
  if (list.isError)
    return (
      <LoadFailed queries={[list]} message={t("failure")} onRetry={() => void list.refetch()} />
    );
  if (selection)
    return <Picker selection={selection} onBack={() => setSelection(null)} done={close} />;
  const busy = state === "loading";
  return (
    <>
      <Field id={id + "-match"} label={t("match")}>
        <Input
          id={id + "-match"}
          disabled={busy}
          value={match}
          onChange={(e) => setMatch(e.target.value)}
        />
      </Field>
      <Field id={id} label={t("similarName")}>
        <Input id={id} disabled={busy} value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      {state === "error" ? (
        <p role="alert" className="text-destructive">
          {t("failure")}
        </p>
      ) : null}
      <Button
        disabled={busy || !name.trim() || !match.trim() || !list.data}
        onClick={() => void find()}
      >
        {busy ? t("working") : t("find")}
      </Button>
    </>
  );
}

export function SimilarAction({ transaction }: { transaction: TransactionDetail }) {
  const t = useTranslations("rules");
  const [open, setOpen] = useState(false);
  if (!transaction.rawDescription?.trim()) return null;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger className={buttonVariants({ variant: "outline", size: "sm" })}>
        {t("similar")}
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("similar")}</DialogTitle>
          <DialogDescription>{t("similarHint")}</DialogDescription>
        </DialogHeader>
        {open ? <SimilarForm source={transaction} close={() => setOpen(false)} /> : null}
      </DialogContent>
    </Dialog>
  );
}
