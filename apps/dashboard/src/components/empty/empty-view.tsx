"use client";

import type { MessageKey } from "@sumdoor/i18n";
import { Button } from "@sumdoor/ui/components/button";
import { EmptyState } from "@sumdoor/ui/components/empty-state";
import { Skeleton } from "@sumdoor/ui/components/skeleton";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import Link from "next/link";
import type { ReactElement } from "react";

import { useSheet } from "../../hooks/use-sheet";
import { useTRPC } from "../../trpc/client";
import { LoadFailed } from "../accounts/load-failed";
import { CSV_IMPORT_AVAILABLE } from "../get-started/csv-availability";

type EmptyKeys = { readonly sentenceKey: MessageKey; readonly actionKey: MessageKey };
type EmptyChoice = EmptyKeys & { readonly action: (text: string) => ReactElement };

export function EmptyView({
  noData,
  noneYet,
  loadErrorKey,
}: {
  readonly noData: EmptyChoice;
  readonly noneYet: EmptyChoice;
  readonly loadErrorKey: MessageKey;
}) {
  const t = useTranslations();
  const trpc = useTRPC();
  const progress = useQuery(trpc.onboarding.get.queryOptions());
  const accounts = useQueryClient().getQueryData(trpc.accounts.list.queryOptions().queryKey);
  if (progress.isLoadingError) {
    return (
      <LoadFailed
        message={t(loadErrorKey)}
        queries={[progress]}
        onRetry={() => void progress.refetch()}
      />
    );
  }
  const first = progress.data?.data.steps.find((step) => step.id === "first_data");
  // The list page already knows when there are no Accounts, even during server rendering.
  if (!first && accounts?.data.length !== 0) return <Skeleton className="h-36" />;
  const hasData = first?.state === "done";
  const choice = hasData ? noneYet : noData;
  return (
    <EmptyState
      variant={hasData ? "none_yet" : "no_data"}
      headingLevel="h2"
      title={t(choice.sentenceKey)}
      action={choice.action(t(choice.actionKey))}
    />
  );
}

export function TransactionsEmptyView(keys: EmptyKeys) {
  const { openAddData } = useSheet();
  const addData = (text: string) => (
    <Button type="button" onClick={() => void openAddData()}>
      {text}
    </Button>
  );
  const importCsv = (text: string) => (
    <Button render={<Link href="/import?next=%2Ftransactions" />}>{text}</Button>
  );
  return (
    <EmptyView
      loadErrorKey="onboarding.error.loadFailed"
      noData={{
        sentenceKey: "common.empty.noData.sentence",
        actionKey: "common.empty.noData.action",
        action: addData,
      }}
      noneYet={{
        ...keys,
        action: CSV_IMPORT_AVAILABLE ? importCsv : addData,
      }}
    />
  );
}
