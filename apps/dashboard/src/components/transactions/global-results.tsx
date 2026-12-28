"use client";

import { CommandGroup, CommandItem } from "@sumdoor/ui/components/command";
import { skipToken, useQuery } from "@tanstack/react-query";
import { useLocale, useTranslations } from "next-intl";
import { useQueryStates } from "nuqs";
import { useEffect } from "react";

import { ACCOUNT_SHEET } from "../../lib/search-params/accounts";
import { TRANSACTION_SHEET, TRANSACTION_SHEET_PARAMS } from "../../lib/search-params/transactions";
import { useTRPC } from "../../trpc/client";
import { calendarDate } from "../accounts/history-start";
import { type ResultSourceProps, searchResultValue } from "../search/registry";

export default function GlobalResults({ query, onClose, onLoadingChange }: ResultSourceProps) {
  const trpc = useTRPC();
  const t = useTranslations();
  const copyLocale = useLocale();
  const formattingLocale = useQuery(trpc.profile.get.queryOptions()).data?.locale ?? copyLocale;
  const [, setSheet] = useQueryStates(TRANSACTION_SHEET_PARAMS);
  const text = query.trim();
  const { data, isLoading, isError } = useQuery(
    trpc.search.global.queryOptions(text && text.length <= 200 ? { query: text } : skipToken),
  );
  useEffect(() => onLoadingChange(isLoading), [isLoading, onLoadingChange]);
  const open = (sheet: typeof ACCOUNT_SHEET | typeof TRANSACTION_SHEET, id: string) => {
    onClose();
    void setSheet({ sheet, id }, { history: "push" });
  };
  if (isError)
    return (
      <p role="alert" className="px-3 py-2 text-sm text-destructive">
        {t("ledger.transactions.searchError")}
      </p>
    );
  if (data?.state !== "ready") return null;
  const { accounts, transactions } = data.data;
  return (
    <>
      {accounts.length > 0 && (
        <CommandGroup heading={t("shell.nav.accounts")}>
          {accounts.map(({ id, name, currency }) => (
            <CommandItem
              key={id}
              value={searchResultValue("global", `account:${id}`)}
              label={name}
              onSelect={() => open(ACCOUNT_SHEET, id)}
            >
              <span className="truncate">{name}</span>
              <span className="ml-auto font-mono text-xs text-muted-foreground">{currency}</span>
            </CommandItem>
          ))}
        </CommandGroup>
      )}
      {transactions.length > 0 && (
        <CommandGroup heading={t("shell.nav.transactions")}>
          {transactions.map(({ id, displayName, rawDescription, effectiveDate }) => {
            const name = displayName ?? rawDescription ?? t("ledger.transactions.unnamed");
            const date = calendarDate(effectiveDate, formattingLocale);
            return (
              <CommandItem
                key={id}
                value={searchResultValue("global", `transaction:${id}`)}
                label={name}
                onSelect={() => open(TRANSACTION_SHEET, id)}
              >
                <span className="truncate">{name}</span>
                <time
                  dateTime={effectiveDate}
                  className="ml-auto shrink-0 text-xs text-muted-foreground tabular-nums"
                >
                  {date}
                </time>
              </CommandItem>
            );
          })}
        </CommandGroup>
      )}
    </>
  );
}
