"use client";

import { Button, buttonVariants } from "@sumdoor/ui/components/button";
import { SheetDescription, SheetHeader, SheetTitle } from "@sumdoor/ui/components/sheet";
import { StatusChip } from "@sumdoor/ui/components/status-chip";
import { skipToken, useQuery } from "@tanstack/react-query";
import { useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import type { ReactNode } from "react";
import { z } from "zod";

import { useSheet } from "../../hooks/use-sheet";
import { useTRPC } from "../../trpc/client";
import { refusalOf } from "../accounts/refusal";
import type { SheetProps } from "../sheets/registry";
import { SheetLoading } from "../sheets/sheet-loading";
import { RestartAction } from "./start-dialog";

const POLL_MS = 3000;
const RENEW_MS = 23 * 60 * 60 * 1000;

function ExportPanel({ children }: { readonly children: ReactNode }) {
  const t = useTranslations("export");
  return (
    <div data-slot="export-sheet" className="text-sm">
      <SheetHeader className="pr-14">
        <SheetTitle>{t("title")}</SheetTitle>
      </SheetHeader>
      <div aria-live="polite" className="flex flex-col items-start gap-4 px-6 pb-6">
        {children}
      </div>
    </div>
  );
}

export default function ExportSheet({ id }: SheetProps) {
  const trpc = useTRPC();
  const t = useTranslations("export");
  const copyLocale = useLocale();
  const profile = useQuery(trpc.profile.get.queryOptions()).data;
  const { sheet } = useSheet();
  const valid = sheet === "export" && z.guid().safeParse(id).success;
  const job = useQuery({
    ...trpc.job.status.queryOptions(valid && id ? { kind: "export", id } : skipToken),
    retry: false,
    gcTime: 0,
    staleTime: 0,
    refetchInterval: ({ state }) => {
      const data = state.data;
      if (state.error || data?.kind !== "export" || data.status === "failed") return false;
      if (data.status !== "completed") return POLL_MS;
      const remaining = Date.parse(data.expiresAt) - Date.now();
      return remaining > 0 ? Math.min(remaining, RENEW_MS) : false;
    },
  });
  const back = <Button render={<Link href="/transactions" />}>{t("transactions")}</Button>;
  const code = refusalOf(job.error)?.code;
  if (!valid || code === "FORBIDDEN" || code === "NOT_FOUND") {
    return (
      <ExportPanel>
        <StatusChip word={t("expired")} variant="neutral" />
        <SheetDescription>{t("expiredDetail")}</SheetDescription>
        {back}
      </ExportPanel>
    );
  }
  const data = job.data;
  const loadError = (
    <ExportPanel>
      <p role="alert">{t("loadError")}</p>
      <Button onClick={() => void job.refetch()}>{t("retry")}</Button>
    </ExportPanel>
  );
  if (job.isError || (data && data.kind !== "export")) return loadError;
  if (!data) return <SheetLoading />;
  switch (data.status) {
    case "pending":
    case "running":
      return (
        <ExportPanel>
          <StatusChip
            word={data.status === "pending" ? t("pending") : t("running")}
            variant="info"
          />
          <SheetDescription>
            {data.status === "pending" ? t("pendingDetail") : t("runningDetail")}
          </SheetDescription>
        </ExportPanel>
      );
    case "completed": {
      if (data.rowCount === null || !data.signedUrl) return loadError;
      const date = new Intl.DateTimeFormat(profile?.locale ?? copyLocale, {
        dateStyle: "long",
        timeStyle: "short",
        timeZone: profile?.timezone ?? "UTC",
      }).format(new Date(data.expiresAt));
      return (
        <ExportPanel>
          <StatusChip word={t("completed")} variant="positive" />
          <SheetDescription>{t("count", { count: data.rowCount })}</SheetDescription>
          <p>{t("expires", { date })}</p>
          <a href={data.signedUrl} className={buttonVariants()} download rel="noreferrer">
            {t("download")}
          </a>
        </ExportPanel>
      );
    }
    case "failed":
      return (
        <ExportPanel>
          <StatusChip word={t("failed")} variant="danger" />
          <SheetDescription>{t("failedDetail")}</SheetDescription>
          <div className="flex flex-wrap items-center gap-4">
            <RestartAction />
            <Link href="/transactions" className="underline underline-offset-4">
              {t("transactions")}
            </Link>
          </div>
        </ExportPanel>
      );
    default: {
      const exhaustive: never = data;
      return exhaustive;
    }
  }
}
