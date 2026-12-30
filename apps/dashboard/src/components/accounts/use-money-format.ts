"use client";

import { useQuery } from "@tanstack/react-query";
import { useLocale } from "next-intl";
import { useQueryState } from "nuqs";
import { useMemo } from "react";

import { NET_WORTH_PARAMS } from "../../lib/search-params/accounts";
import { useTRPC } from "../../trpc/client";

export interface MoneyFormat {
  readonly mask?: boolean;
  readonly locale: string;
  readonly currencyOf: (code: string) => { readonly code: string; readonly exponent: number };
}

export function useMoneyFormat() {
  const trpc = useTRPC();
  const copyLocale = useLocale();
  const profile = useQuery(trpc.profile.get.queryOptions());
  const options = useQuery(trpc.profile.options.queryOptions());
  const format = useMemo((): MoneyFormat | null => {
    if (profile.data === undefined || options.data === undefined) return null;
    const exponents = new Map(
      options.data.currencies.map(({ code, exponent }) => [code, exponent]),
    );
    return {
      locale: profile.data.locale ?? copyLocale,
      currencyOf: (code) => {
        const exponent = exponents.get(code);
        if (exponent === undefined) throw new Error(`no exponent for the currency ${code}`);
        return { code, exponent };
      },
    };
  }, [copyLocale, options.data, profile.data]);

  return { format, queries: [profile, options] as const };
}

export function useAccountFormat() {
  const [mask] = useQueryState("mask", NET_WORTH_PARAMS.mask);
  const { format, queries } = useMoneyFormat();
  return { format: useMemo(() => format && { ...format, mask }, [format, mask]), queries };
}
