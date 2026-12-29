"use client";

import { createBrowserSupabase } from "@sumdoor/supabase/clients/browser";
import { Button } from "@sumdoor/ui/components/button";
import { ScrollArea } from "@sumdoor/ui/components/scroll-area";
import { SheetDescription, SheetHeader, SheetTitle } from "@sumdoor/ui/components/sheet";
import { Skeleton } from "@sumdoor/ui/components/skeleton";
import { skipToken, useMutation, useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useQueryStates } from "nuqs";
import { useEffect, useState } from "react";

import { INBOX_CREATE, type InboxDocument } from "../../lib/search-params/inbox";
import { shellSheetIdParser, shellSheetParser } from "../../lib/search-params/shell";
import { useTRPC } from "../../trpc/client";
import { calendarDate } from "../accounts/history-start";
import { MoneyOrNa } from "../accounts/money-or-na";
import { type MoneyFormat, useMoneyFormat } from "../accounts/use-money-format";
import type { SheetProps } from "../sheets/registry";
import { SheetLoading } from "../sheets/sheet-loading";
import { useDocumentWords } from "./inbox-view";

function PreviewError() {
  const t = useTranslations("inbox");
  return (
    <p role="alert" className="text-muted-foreground">
      {t("previewError")}
    </p>
  );
}

function TextOriginal({ url }: { readonly url: string }) {
  const t = useTranslations("inbox");
  const [text, setText] = useState<string | null>();
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      try {
        const response = await fetch(url, {
          signal,
          referrerPolicy: "no-referrer",
          cache: "no-store",
        });
        const type = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
        if (!response.ok || type !== "text/plain") {
          await response.body?.cancel();
          if (!signal.aborted) setText(null);
          return;
        }
        const body = await response.text();
        if (!signal.aborted) setText(body);
      } catch {
        if (!signal.aborted) setText(null);
      }
    }
    void load();
    return () => controller.abort();
  }, [url]);
  if (text === undefined) return <Skeleton className="h-48" />;
  if (text === null) return <PreviewError />;
  return (
    <ScrollArea
      role="region"
      aria-label={t("preview")}
      className="h-64 rounded-md border border-border"
    >
      <pre className="p-4 font-mono wrap-anywhere whitespace-pre-wrap">{text}</pre>
    </ScrollArea>
  );
}

export function Original({ path }: { readonly path: string }) {
  const t = useTranslations("inbox");
  const [failed, setFailed] = useState(false);
  const link = useQuery({
    queryKey: ["inbox-original", path],
    queryFn: async () => {
      const { data, error } = await createBrowserSupabase()
        .storage.from("vault")
        .createSignedUrl(path, 3600);
      if (error) throw error;
      return data.signedUrl;
    },
    retry: false,
    staleTime: 1800000,
    refetchInterval: 1800000,
  });
  if (link.isError || failed) return <PreviewError />;
  if (!link.data) return <Skeleton className="h-48" />;
  if (path.endsWith(".txt")) return <TextOriginal key={link.data} url={link.data} />;
  return path.endsWith(".pdf") ? (
    <iframe
      title={t("preview")}
      className="h-72 w-full rounded-md border border-border"
      src={link.data}
      referrerPolicy="no-referrer"
    />
  ) : (
    <img
      className="max-h-64 w-full rounded-md border border-border object-contain"
      src={link.data}
      alt={t("preview")}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
    />
  );
}

function Candidate({
  suggestion,
  format,
}: {
  readonly suggestion: InboxDocument["suggestions"][number];
  readonly format: MoneyFormat;
}) {
  const t = useTranslations("inbox");
  const trpc = useTRPC();
  const { data } = useQuery(trpc.transactions.get.queryOptions({ id: suggestion.transactionId }));
  return (
    <div className="space-y-2">
      <h3 className="font-medium">{t("suggestion", { score: suggestion.confidence / 10 })}</h3>
      {data ? (
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 wrap-anywhere">
            {data.displayName ?? data.rawDescription ?? data.accountName}
            <p className="text-xs text-muted-foreground">
              {t("summary", {
                type: data.accountName,
                date: calendarDate(data.effectiveDate, format.locale),
              })}
            </p>
          </div>
          <MoneyOrNa format={format} figure={data.amountMinor} reason={t("missingAmount")} />
        </div>
      ) : (
        <Button variant="link" render={<Link href={transactionUrl(suggestion.transactionId)} />}>
          {t("viewTransaction")}
        </Button>
      )}
      <p className="text-xs leading-relaxed text-muted-foreground">
        {t("evidence", {
          name: suggestion.nameScore / 10,
          amount: suggestion.amountScore / 10,
          currency: suggestion.currencyScore / 10,
          date: suggestion.dateScore / 10,
        })}
      </p>
    </div>
  );
}
function transactionUrl(id: string) {
  return "/transactions?sheet=transaction&id=" + id;
}

function Decisions({
  item,
  format,
}: {
  readonly item: InboxDocument;
  readonly format: MoneyFormat;
}) {
  const t = useTranslations("inbox");
  const trpc = useTRPC();
  const [, setSheet] = useQueryStates({ sheet: shellSheetParser, id: shellSheetIdParser });
  const confirm = useMutation(trpc.inbox.confirmMatch.mutationOptions());
  const decline = useMutation(trpc.inbox.declineMatch.mutationOptions());
  const unmatch = useMutation(trpc.inbox.unmatch.mutationOptions());
  const match = useMutation(trpc.inbox.match.mutationOptions());
  const writes = [confirm, decline, unmatch, match];
  const busy = writes.some((q) => q.isPending);
  const { id, link, suggestions, unavailableReason } = item;
  return (
    <div className="space-y-4">
      {link ? (
        <div className="flex flex-wrap gap-2">
          <Button render={<Link href={transactionUrl(link.transactionId)} />}>
            {t("viewTransaction")}
          </Button>
          <Button variant="outline" disabled={busy} onClick={() => unmatch.mutate({ id })}>
            {t("unmatch")}
          </Button>
        </div>
      ) : (
        <>
          {unavailableReason && (
            <p className="text-sm text-warning-ink">
              {unavailableReason === "missing_date"
                ? t("missingDate")
                : unavailableReason === "missing_rate"
                  ? t("missingRate")
                  : t("missingAmount")}
            </p>
          )}
          {suggestions.map((suggestion, index) => (
            <section key={suggestion.id} className="space-y-3 rounded-md border border-border p-4">
              <Candidate suggestion={suggestion} format={format} />
              <div className="flex gap-2">
                <Button
                  variant={index === 0 ? "default" : "outline"}
                  disabled={busy}
                  onClick={() => confirm.mutate({ id, suggestionId: suggestion.id })}
                >
                  {t("confirm")}
                </Button>
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() => decline.mutate({ id, suggestionId: suggestion.id })}
                >
                  {t("decline")}
                </Button>
              </div>
            </section>
          ))}
          <div className="flex flex-wrap gap-2">
            {!suggestions.length && !unavailableReason && item.status !== "no_match" && (
              <Button variant="outline" disabled={busy} onClick={() => match.mutate({ id })}>
                {t("find")}
              </Button>
            )}
            <Button
              variant={suggestions.length ? "outline" : "default"}
              disabled={busy}
              onClick={() => void setSheet({ sheet: INBOX_CREATE, id }, { history: "push" })}
            >
              {t("create")}
            </Button>
          </div>
        </>
      )}
      {writes.some((q) => q.isError) && (
        <p role="alert" className="text-danger-ink">
          {t("failed")}
        </p>
      )}
    </div>
  );
}

export default function Preview({ id }: SheetProps) {
  const t = useTranslations("inbox");
  const trpc = useTRPC();
  const { format, queries } = useMoneyFormat();
  const words = useDocumentWords();
  const detail = useQuery(trpc.inbox.get.queryOptions(id ? { id } : skipToken));
  const item = detail.data;
  if (!id || detail.isLoadingError || queries.some((q) => q.isLoadingError))
    return (
      <SheetHeader>
        <SheetTitle>{t("loadError")}</SheetTitle>
      </SheetHeader>
    );
  if (!item || !format) return <SheetLoading />;
  const path = item.filePaths[0];
  return (
    <div className="text-sm">
      <SheetHeader>
        <SheetTitle>{item.merchantGuess ?? item.subject ?? t("document")}</SheetTitle>
        <SheetDescription>
          {item.type ? words.type[item.type] : t("status.processing")}
        </SheetDescription>
      </SheetHeader>
      <div className="space-y-5 px-6 pb-6">
        <div className="flex justify-between gap-2">
          <span>{item.date ? calendarDate(item.date, format.locale) : t("dateUnknown")}</span>
          <MoneyOrNa
            format={format}
            reason={t("missingAmount")}
            figure={
              item.currency && item.amountMinor !== null
                ? {
                    state: "ready",
                    data: { currency: item.currency, amountMinor: item.amountMinor },
                  }
                : { state: "not_available" }
            }
          />
        </div>
        {item.dueDate && <p>{t("due", { date: calendarDate(item.dueDate, format.locale) })}</p>}
        {item.sender && (
          <p className="wrap-anywhere text-xs text-muted-foreground">
            {t("from", { sender: item.sender })}
          </p>
        )}
        {path && <Original key={path} path={path} />}
        {(item.type === "receipt" || item.type === "invoice") && item.status !== "archived" && (
          <Decisions key={item.id} item={item} format={format} />
        )}
      </div>
    </div>
  );
}
