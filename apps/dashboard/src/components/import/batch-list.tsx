import type { MessageKey } from "@sumdoor/i18n";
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
import { cn, focusRing } from "@sumdoor/ui/lib/utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { useTRPC } from "../../trpc/client";
import { LoadFailed } from "../accounts/load-failed";
import { BatchStatus } from "./batch-status";
import type { Batch, Kept } from "./contract";
import { ImportError } from "./refusal";
import { useImportRealtime } from "./use-realtime";

const reasons = {
  locked_fields: "imports.undo.reason.locked",
  flow_type_override: "imports.undo.reason.override",
  notes: "imports.undo.reason.notes",
  tags: "imports.undo.reason.tags",
  attachments: "imports.undo.reason.attachments",
  splits: "imports.undo.reason.splits",
  transfer_id: "imports.undo.reason.transfer",
  merged_into_id: "imports.undo.reason.merged",
  canonical: "imports.undo.reason.canonical",
} as const satisfies Record<Kept[number]["reason"], MessageKey>;
const link = cn(
  "underline decoration-input underline-offset-3 hover:decoration-foreground",
  focusRing,
);

function Review({ rows }: { readonly rows: Kept }) {
  const t = useTranslations();
  return (
    <div className="space-y-2 border-t border-border pt-3">
      <p role="status" className="font-medium">
        {t("imports.undo.kept", { count: rows.length })}
      </p>
      <ul className="space-y-2">
        {rows.map(({ id, reason }, index) => (
          <li key={id} className="flex flex-wrap justify-between gap-2">
            <Link
              prefetch={false}
              className={link}
              href={"/transactions?sheet=transaction&id=" + id}
            >
              {t("imports.undo.transaction", { number: index + 1 })}
            </Link>
            <span>{t(reasons[reason])}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function BatchRow({
  batch,
  locale,
  timeZone,
}: {
  readonly batch: Batch;
  readonly locale: string;
  readonly timeZone: string;
}) {
  const t = useTranslations("imports");
  const trpc = useTRPC();
  const client = useQueryClient();
  const [confirmation, setConfirmation] = useState<{ token: string; effect: string } | null>(null);
  const submitting = useRef(false);
  const undo = useMutation(
    trpc.imports.undo.mutationOptions({
      meta: { deferRouterRefresh: true },
      onSuccess: () => setConfirmation(null),
      onError: ({ data }) => {
        if (data?.code === "CONFIRM_REQUIRED" && data.confirmToken && data.reason) {
          setConfirmation({ token: data.confirmToken, effect: data.reason });
          return;
        }
        setConfirmation(null);
        void client.invalidateQueries({ queryKey: trpc.imports.list.pathKey() });
      },
    }),
  );
  const { id, account, status, undone_at, created_at } = batch;
  const state = undone_at === null ? status : "undone";
  const { isError, reset } = undo;
  if (undone_at !== null && isError && confirmation) setConfirmation(null);
  useEffect(() => {
    if (undone_at !== null && isError) reset();
  }, [undone_at, isError, reset]);
  const kept = undo.data?.undone_at === undone_at ? undo.data.keptForReview : undefined;
  const submit = (confirmToken?: string) => {
    if (submitting.current || undo.isPending) return;
    submitting.current = true;
    const input = { id, confirmToken };
    undo.mutate(input, {
      onSettled: () => {
        submitting.current = false;
      },
    });
  };
  const cancel = () => {
    if (submitting.current || undo.isPending) return;
    setConfirmation(null);
    reset();
  };
  return (
    <li className="space-y-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-medium wrap-anywhere">{account.name}</h3>
            <BatchStatus state={state} />
          </div>
          <div className="flex flex-wrap gap-x-3 gap-y-1 font-mono text-xs text-muted-foreground tabular-nums">
            <time dateTime={created_at}>
              {new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone }).format(
                new Date(created_at),
              )}
            </time>
            <span>{account.currency}</span>
            <span>{t("history.count", { count: batch.row_count })}</span>
            {batch.invalid_row_count > 0 && (
              <span>{t("preview.invalid", { count: batch.invalid_row_count })}</span>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-4">
          <Link prefetch={false} className={link} href={"/transactions?importBatch=" + id}>
            {t("preview.transactions")}
          </Link>
          {state === "pending" && (
            <Link className={link} href={"/import?step=preview&batch=" + id}>
              {t("history.preview")}
            </Link>
          )}
          {state === "completed" && (
            <Button variant="outline" disabled={undo.isPending} onClick={() => submit()}>
              {t("undo.open")}
            </Button>
          )}
        </div>
      </div>
      {undone_at === null && isError && !confirmation && <ImportError error={undo.error} />}
      {kept && kept.length > 0 && <Review rows={kept} />}
      {confirmation && (state === "completed" || undo.isPending) && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) cancel();
          }}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle className="pr-6 wrap-anywhere">
                {t("undo.title", { account: account.name })}
              </DialogTitle>
              <DialogDescription>{confirmation.effect}</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" disabled={undo.isPending} onClick={cancel}>
                {t("cancel")}
              </Button>
              <Button
                variant="destructive"
                disabled={undo.isPending}
                onClick={() => submit(confirmation.token)}
              >
                {t("undo.submit")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </li>
  );
}

export function BatchList({ spaceId }: { readonly spaceId: string }) {
  const t = useTranslations("imports");
  const trpc = useTRPC();
  const locale = useLocale();
  const profile = useQuery(trpc.profile.get.queryOptions());
  const history = useQuery(trpc.imports.list.queryOptions({}));
  useImportRealtime(spaceId, history.isSuccess);
  if (history.isError)
    return (
      <LoadFailed
        message={t("error.generic")}
        queries={[history]}
        onRetry={() => void history.refetch()}
      />
    );
  if (!history.data) return <Skeleton className="h-24 w-full" />;
  return (
    <section className="space-y-3 pt-4">
      <h2 className="text-base font-medium">{t("history.title")}</h2>
      {history.data.state === "empty" ? (
        <p className="text-muted-foreground">{t("history.empty")}</p>
      ) : (
        <ul className="divide-y divide-border rounded-md border border-border bg-card">
          {history.data.data.map((batch) => (
            <BatchRow
              key={batch.id}
              batch={batch}
              locale={profile.data?.locale ?? locale}
              timeZone={profile.data?.timezone ?? "UTC"}
            />
          ))}
        </ul>
      )}
    </section>
  );
}
