"use client";

import { Lockup } from "@sumdoor/ui/brand";
import { Button } from "@sumdoor/ui/components/button";
import { Skeleton } from "@sumdoor/ui/components/skeleton";
import { StatusChip } from "@sumdoor/ui/components/status-chip";
import { useQuery } from "@tanstack/react-query";
import { useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";

import { useTRPC } from "../../trpc/client";
import { API_URL } from "../../trpc/links";
import { LoadFailed } from "../accounts/load-failed";
import { ADD_DATA_OPTIONS, CSV_IMPORT_AVAILABLE } from "../add-data/registry";

const MCP_URL = new URL("/mcp", API_URL).href;
const CONNECTOR_HELP =
  "https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp";

function AiClient() {
  const t = useTranslations("onboarding.aiClient");
  const [copy, setCopy] = useState<"idle" | "copied" | "failed">("idle");
  async function copyUrl() {
    try {
      await navigator.clipboard.writeText(MCP_URL);
      setCopy("copied");
    } catch {
      setCopy("failed");
    }
  }
  return (
    <div className="space-y-5 text-sm">
      <div className="space-y-2">
        <h2 className="font-medium">{t("address")}</h2>
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-muted p-3">
          <code className="select-all font-mono text-xs wrap-anywhere">{MCP_URL}</code>
          <Button type="button" variant="outline" size="sm" onClick={copyUrl}>
            {copy === "copied" ? t("copied") : t("copy")}
          </Button>
        </div>
        {copy === "failed" ? <p role="alert">{t("copyFailed")}</p> : null}
        <Button
          variant="link"
          className="h-auto whitespace-normal p-0 text-left underline"
          render={
            <a aria-label={t("help")} href={CONNECTOR_HELP} target="_blank" rel="noreferrer" />
          }
        >
          {t("help")}
        </Button>
      </div>
      <div className="space-y-2">
        <h2 className="font-medium">{t("claudeCode")}</h2>
        <code className="block select-all rounded-md bg-muted p-3 font-mono text-xs wrap-anywhere">
          {t("mcpCommand", { url: MCP_URL })}
        </code>
      </div>
      <div className="space-y-2">
        <h2 className="font-medium">{t("cli")}</h2>
        <code className="block select-all rounded-md bg-muted p-3 font-mono text-xs wrap-anywhere">
          {t("loginCommand")}
        </code>
      </div>
    </div>
  );
}

function ManualBankNotice() {
  const trpc = useTRPC();
  const { data } = useQuery(trpc.profile.get.queryOptions());
  const locale = useLocale();
  const t = useTranslations("onboarding.firstData");
  const country = data?.space.homeCountry;
  const names = useMemo(() => new Intl.DisplayNames(locale, { type: "region" }), [locale]);
  if (!country) return null;
  return t("bankManual", {
    country: names.of(country) ?? country,
  });
}

function FirstData({ detail }: { readonly detail: string | undefined }) {
  return (
    <div className="-mx-6 space-y-3">
      {ADD_DATA_OPTIONS.map((option) => (
        <div key={option.id}>{option.render()}</div>
      ))}
      {detail ? (
        <p className="mx-6 text-sm text-muted-foreground">
          {CSV_IMPORT_AVAILABLE ? detail : <ManualBankNotice />}
        </p>
      ) : null}
    </div>
  );
}

type StepProps = { readonly id: "first_data" | "ai_client" };

function NextStep({ id, done }: StepProps & { readonly done: boolean }) {
  const t = useTranslations("onboarding");
  const first = id === "first_data";
  return (
    <Button
      variant={done ? "default" : "outline"}
      render={<Link replace href={first ? "/onboarding?step=ai_client" : "/"} />}
    >
      {done ? (first ? t("continue") : t("finish")) : t("skip")}
    </Button>
  );
}

export function OptionalStep({ id }: StepProps) {
  const t = useTranslations("onboarding");
  const trpc = useTRPC();
  const first = id === "first_data";
  const { data, refetch, error, isLoadingError } = useQuery({
    ...trpc.onboarding.get.queryOptions(),
    refetchOnWindowFocus: "always",
  });
  useEffect(() => {
    if (first) return;
    const onFocus = () => void refetch({ cancelRefetch: false });
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [first, refetch]);
  const done = data?.data.steps.find((step) => step.id === id)?.state === "done";
  const bank = data?.data.bankConnect;
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-lg flex-col justify-center px-4 py-10">
      <div className="space-y-6 rounded-md border border-border bg-card p-6 sm:p-8" data-step={id}>
        <div className="flex items-center justify-between gap-4">
          <Lockup />
          <StatusChip
            word={done ? t("done") : t("optional")}
            variant={done ? "positive" : "neutral"}
          />
        </div>
        <div className="space-y-1">
          <h1 className="text-xl font-semibold tracking-tight">
            {first ? t("firstData.title") : t("aiClient.title")}
          </h1>
          <p className="text-sm text-muted-foreground">
            {first ? t("firstData.description") : t("aiClient.description")}
          </p>
        </div>
        {isLoadingError ? (
          <LoadFailed
            message={t("error.loadFailed")}
            queries={[{ error }]}
            onRetry={() => void refetch()}
          />
        ) : !data ? (
          <Skeleton className="h-36" />
        ) : first ? (
          <FirstData detail={bank?.state === "not_enabled" ? bank.detail : undefined} />
        ) : (
          <AiClient />
        )}
        <div className="flex justify-end">
          <NextStep id={id} done={done} />
        </div>
      </div>
    </main>
  );
}
