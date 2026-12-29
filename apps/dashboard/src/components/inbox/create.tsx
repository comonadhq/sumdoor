"use client";

import { SheetHeader, SheetTitle } from "@sumdoor/ui/components/sheet";
import { skipToken, useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import { useTRPC } from "../../trpc/client";
import type { SheetProps } from "../sheets/registry";
import { SheetLoading } from "../sheets/sheet-loading";
import { TransactionForm } from "../transactions/create-transaction-sheet";

export default function CreateFromInbox({ id }: SheetProps) {
  const trpc = useTRPC();
  const t = useTranslations("inbox");
  const detail = useQuery(trpc.inbox.get.queryOptions(id ? { id } : skipToken));
  if (!id || detail.isLoadingError)
    return (
      <SheetHeader>
        <SheetTitle>{t("loadError")}</SheetTitle>
      </SheetHeader>
    );
  if (!detail.data) return <SheetLoading />;
  return <TransactionForm key={id} document={detail.data} />;
}
