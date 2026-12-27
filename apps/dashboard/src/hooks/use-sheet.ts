"use client";

import { useQueryStates } from "nuqs";
import { useCallback } from "react";

import {
  ACCOUNT_CREATE_SHEET,
  ACCOUNT_SHEET,
  createdAccountParser,
} from "../lib/search-params/accounts";
import { removeSheetParams } from "../lib/search-params/sheet-url";
import { shellSheetIdParser, shellSheetParser } from "../lib/search-params/shell";
import { useRouterRefresh } from "../trpc/client";

const SHEET_STATE = {
  sheet: shellSheetParser,
  id: shellSheetIdParser,
  createdAccount: createdAccountParser,
};

const OPEN = { history: "push" } as const;
const CLOSE = { history: "replace" } as const;

function pageBehindSheets(href: string): string {
  const url = new URL(href);
  removeSheetParams(url.searchParams);
  return url.href;
}

function entryThatOpenedSheets(): NavigationHistoryEntry | null {
  if (!("navigation" in window)) return null;
  const entries = window.navigation.entries();
  const page = pageBehindSheets(window.location.href);
  let opener = window.navigation.currentEntry;
  while (opener?.url && new URL(opener.url).searchParams.has("sheet")) {
    const previous = entries[opener.index - 1];
    if (!previous?.sameDocument || !previous.url || pageBehindSheets(previous.url) !== page) break;
    opener = previous;
  }
  return opener;
}

async function leaveSheetEntries(): Promise<void> {
  const opener = entryThatOpenedSheets();
  if (opener === null || opener.key === window.navigation.currentEntry?.key) return;
  // Chrome fires popstate after `finished` resolves, and nuqs drops each update queued before it.
  const popped = new Promise((resolve) => {
    window.addEventListener("popstate", resolve, { once: true });
  });
  const { committed, finished } = window.navigation.traverseTo(opener.key);
  await Promise.all([committed, finished, popped]);
}

export function useSheet() {
  const [{ sheet, id, createdAccount }, setState] = useQueryStates(SHEET_STATE);
  const refresh = useRouterRefresh();
  const openAccount = useCallback(
    (accountId: string) => setState({ sheet: ACCOUNT_SHEET, id: accountId }, OPEN),
    [setState],
  );
  const leaveWith = async (created: string | null) => {
    const from = window.location.href;
    await refresh.wait();
    if (window.location.href !== from) return;
    await Promise.allSettled([leaveSheetEntries()]);
    await setState({ sheet: null, id: null, createdAccount: created }, CLOSE);
  };

  return {
    sheet,
    id,
    close: () => leaveWith(createdAccount),
    openAddData: () => setState({ sheet: "add-data", id: null }, OPEN),
    openAccount,
    openCreateAccount: () =>
      setState({ sheet: ACCOUNT_CREATE_SHEET, id: null, createdAccount: null }, OPEN),
    closeWithCreated: (accountId: string) => leaveWith(accountId),
  };
}
