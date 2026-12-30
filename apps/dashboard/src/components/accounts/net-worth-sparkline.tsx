"use client";

import { focusRing } from "@sumdoor/ui/lib/utils";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useQueryState } from "nuqs";
import { createContext, useContext } from "react";

import { ACCOUNT_SHEET, NET_WORTH_PARAMS } from "../../lib/search-params/accounts";
import type { Account, NetWorth } from "./door-types";
import { calendarDate } from "./history-start";
import { NetWorthPlot } from "./net-worth-plot";
import { datedSeries, hatchedShare } from "./net-worth-series";

type History = { readonly data: NetWorth; readonly locale: string };
export const AccountHistory = createContext<History | undefined>(undefined);

export function AccountSparkline({ account }: { account: Account }) {
  const history = useContext(AccountHistory);
  if (!history || !account.enabled) return null;
  return <Trend account={account} {...history} />;
}

function Trend({ account, data, locale }: History & { account: Account }) {
  const t = useTranslations();
  const [range] = useQueryState("range", NET_WORTH_PARAMS.range);
  const points = datedSeries(data, account.id);
  if (!points.some((point) => point.net !== null))
    return <span className="text-xs text-muted-foreground">{t("status.notAvailable")}</span>;
  return (
    <Link
      className={focusRing}
      data-slot="account-sparkline"
      href={{ pathname: "/accounts", query: { sheet: ACCOUNT_SHEET, id: account.id, range } }}
      aria-label={t("reports.netWorth.spark", {
        name: account.name,
        currency: data.total.currency,
        from: calendarDate(data.from, locale),
        asOf: calendarDate(data.asOf, locale),
      })}
    >
      <NetWorthPlot
        points={points}
        from={data.from}
        asOf={data.asOf}
        height={28}
        hatch={hatchedShare({
          ...data,
          earliestCompleteFrom: account.historyCompleteFrom ?? undefined,
        })}
        compact
      />
    </Link>
  );
}
