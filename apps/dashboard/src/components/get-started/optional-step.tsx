"use client";

import { Lockup } from "@sumdoor/ui/brand";
import { Button } from "@sumdoor/ui/components/button";
import { Skeleton } from "@sumdoor/ui/components/skeleton";
import { StatusChip } from "@sumdoor/ui/components/status-chip";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useEffect, useState } from "react";

import { useTRPC } from "../../trpc/client";
import { API_URL } from "../../trpc/links";
import { LoadFailed } from "../accounts/load-failed";
import { ADD_DATA_OPTIONS } from "../add-data/registry";
import { OnboardingAddress } from "../inbox/address";
import type { AI_CLIENT_LINKS } from "../onboarding/registry";

const MCP_URL = new URL("/mcp", API_URL).href;

type AiClientProps = { readonly links: typeof AI_CLIENT_LINKS };

function AiClient({ links }: AiClientProps) {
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
        <div className="flex flex-col items-start gap-2">
          {[
            { href: links.claude, title: t("help") },
            { href: links.chatgpt, title: t("chatgpt") },
          ].map(({ href, title }) => (
            <Button
              key={href}
              variant="link"
              className="h-auto whitespace-normal p-0 text-left"
              render={<a aria-label={title} href={href} target="_blank" rel="noreferrer" />}
            >
              {title}
            </Button>
          ))}
        </div>
        <p className="text-muted-foreground">{t("chatgptSetup")}</p>
        <p className="text-muted-foreground">{t("returnAfterConsent")}</p>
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

function FirstData({ detail }: { readonly detail: string | undefined }) {
  return (
    <div className="-mx-6 space-y-3">
      {ADD_DATA_OPTIONS.map((option) => (
        <div key={option.id}>{option.render()}</div>
      ))}
      {detail ? <p className="mx-6 text-sm text-muted-foreground">{detail}</p> : null}
    </div>
  );
}

export type StepProps =
  { readonly id: "first_data" | "inbox_address" } | ({ readonly id: "ai_client" } & AiClientProps);

function NextStep({ id, done }: { readonly id: StepProps["id"]; readonly done: boolean }) {
  const t = useTranslations("onboarding");
  const next = {
    first_data: "/onboarding?step=ai_client",
    ai_client: "/onboarding?step=inbox_address",
    inbox_address: "/",
  }[id];
  return (
    <Button variant={done ? "default" : "outline"} render={<Link replace href={next} />}>
      {done ? (id === "inbox_address" ? t("finish") : t("continue")) : t("skip")}
    </Button>
  );
}

export function OptionalStep(step: StepProps) {
  const { id } = step;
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
            {first
              ? t("firstData.title")
              : id === "ai_client"
                ? t("aiClient.title")
                : t("inboxAddress.title")}
          </h1>
          <p className="text-sm text-muted-foreground">
            {first
              ? t("firstData.description")
              : id === "ai_client"
                ? t("aiClient.description")
                : t("inboxAddress.description")}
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
        ) : step.id === "ai_client" ? (
          <AiClient links={step.links} />
        ) : (
          <OnboardingAddress />
        )}
        <div className="flex justify-end">
          <NextStep id={id} done={done} />
        </div>
      </div>
    </main>
  );
}
