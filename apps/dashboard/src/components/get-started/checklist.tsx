"use client";

import { Button } from "@sumdoor/ui/components/button";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import Link from "next/link";

import { useTRPC } from "../../trpc/client";
import { LoadFailed } from "../accounts/load-failed";

export function Checklist() {
  const t = useTranslations("onboarding");
  const trpc = useTRPC();
  const progress = useQuery({
    ...trpc.onboarding.get.queryOptions(),
    refetchOnWindowFocus: "always",
  });
  const dismiss = useMutation(trpc.onboarding.dismissChecklist.mutationOptions());
  if (progress.isLoadingError)
    return (
      <LoadFailed
        message={t("error.loadFailed")}
        queries={[progress]}
        onRetry={() => void progress.refetch()}
      />
    );
  const data = progress.data?.data;
  if (!data || data.checklistDismissedAt !== null || dismiss.isSuccess) return null;
  const todo = [];
  for (const { id, required, state } of data.steps) {
    if (required || state !== "todo") continue;
    switch (id) {
      case "home_country":
      case "base_currency":
        break;
      case "first_data":
        todo.push({ id, title: t("firstData.title") });
        break;
      case "ai_client":
        todo.push({ id, title: t("aiClient.title") });
        break;
      case "inbox_address":
        todo.push({ id, title: t("inboxAddress.title") });
        break;
      default: {
        const unhandled: never = id;
        return unhandled;
      }
    }
  }
  if (todo.length === 0) return null;
  return (
    <article
      data-widget-id="get_started"
      className="space-y-3 rounded-md border border-border bg-card p-5 md:col-span-12"
    >
      <header className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-medium">{t("checklist.title")}</h2>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => dismiss.mutate()}
          disabled={dismiss.isPending}
        >
          {t("checklist.dismiss")}
        </Button>
      </header>
      <ul className="flex flex-wrap gap-3">
        {todo.map(({ id, title }) => (
          <li key={id}>
            <Button variant="outline" render={<Link href={`/onboarding?step=${id}`} />}>
              {title}
            </Button>
          </li>
        ))}
      </ul>
      {dismiss.isError ? (
        <p role="alert" className="text-sm text-destructive">
          {t("error.saveFailed")}
        </p>
      ) : null}
    </article>
  );
}
