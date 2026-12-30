"use client";

import { Separator } from "@sumdoor/ui/components/separator";
import { SheetDescription, SheetHeader, SheetTitle } from "@sumdoor/ui/components/sheet";
import { skipToken, useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import { useTRPC } from "../../trpc/client";
import type { SheetProps } from "../sheets/registry";
import { SheetLoading } from "../sheets/sheet-loading";
import { AccountDetails } from "./account-details";
import { LoadFailed } from "./load-failed";
import { PlaceSlot } from "./place-slot";
import { isNoSuchAccount } from "./refusal";
import { ACCOUNT_PLACES } from "./registry";
import { useAccountFormat } from "./use-money-format";
import { ValuationSection } from "./valuation-section";

const MAX_RETRIES = 2;

export function AccountSheet({ id }: SheetProps) {
  const t = useTranslations("ledger.sheet");
  const trpc = useTRPC();
  const account = useQuery({
    ...trpc.accounts.get.queryOptions(id === null ? skipToken : { id }),
    retry: (failures, error) => !isNoSuchAccount(error) && failures < MAX_RETRIES,
  });
  const wallets = useQuery(trpc.wallets.list.queryOptions());
  const kinds = useQuery(trpc.accounts.kinds.queryOptions());
  const { format, queries: formatQueries } = useAccountFormat();
  const queries = [account, wallets, kinds, ...formatQueries];

  if (id === null || isNoSuchAccount(account.error)) {
    return (
      <SheetHeader>
        <SheetTitle>{t("title")}</SheetTitle>
        <SheetDescription>{t("notFound")}</SheetDescription>
      </SheetHeader>
    );
  }
  if (queries.some(({ isLoadingError }) => isLoadingError)) {
    return (
      <SheetHeader>
        <SheetTitle>{t("title")}</SheetTitle>
        <LoadFailed
          message={t("loadError")}
          queries={queries}
          onRetry={() => void Promise.all(queries.map(({ refetch }) => refetch()))}
        />
      </SheetHeader>
    );
  }
  if (
    account.data === undefined ||
    wallets.data === undefined ||
    kinds.data === undefined ||
    format === null
  ) {
    return <SheetLoading />;
  }

  const stored = account.data.data;
  return (
    <div data-slot="account-sheet">
      <SheetHeader>
        <SheetTitle className="pr-8 wrap-anywhere">{stored.name}</SheetTitle>
        <SheetDescription>{t("body")}</SheetDescription>
      </SheetHeader>
      <div className="space-y-6 px-6 pb-6">
        <AccountDetails
          key={stored.id}
          account={stored}
          wallets={wallets.data.state === "ready" ? wallets.data.data : []}
          kinds={kinds.data.data}
          format={format}
        />
        <Separator />
        <ValuationSection key={`${stored.id}-valuations`} account={stored} format={format} />
        <PlaceSlot place="sheet_section" places={ACCOUNT_PLACES} account={stored} />
      </div>
    </div>
  );
}
