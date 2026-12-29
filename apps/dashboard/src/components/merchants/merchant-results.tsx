"use client";

import { CommandGroup, CommandItem } from "@sumdoor/ui/components/command";
import { LogoImg } from "@sumdoor/ui/components/logo-img";
import { skipToken, useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useEffect } from "react";

import { useTRPC } from "../../trpc/client";
import { type ResultSourceProps, searchResultValue } from "../search/registry";

export default function MerchantResults({ query, onNavigate, onLoadingChange }: ResultSourceProps) {
  const trpc = useTRPC();
  const t = useTranslations();
  const text = query.trim();
  const { data, isLoading } = useQuery(
    trpc.search.global.queryOptions(text && text.length <= 200 ? { query: text } : skipToken),
  );
  useEffect(() => onLoadingChange(isLoading), [isLoading, onLoadingChange]);
  if (data?.state !== "ready" || !data.data.merchants.length) return null;
  return (
    <CommandGroup heading={t("shell.nav.merchants")}>
      {data.data.merchants.map(({ id, displayName, canonicalName, logo, domain }) => (
        <CommandItem
          key={id}
          value={searchResultValue("merchants", id)}
          label={displayName}
          onSelect={() => onNavigate(`/merchants?merchant=${id}`)}
        >
          <span aria-hidden="true" className="inline-flex">
            <LogoImg {...logo} size={24} />
          </span>
          <span className="truncate">{displayName}</span>
          <span className="ml-auto truncate text-xs text-muted-foreground">
            {displayName === canonicalName ? domain : canonicalName}
          </span>
        </CommandItem>
      ))}
    </CommandGroup>
  );
}
