"use client";

import { useQueryStates } from "nuqs";
import { useCallback } from "react";

import {
  ACCOUNT_CREATE_SHEET,
  ACCOUNT_SHEET,
  createdAccountParser,
} from "../lib/search-params/accounts";
import { shellSheetIdParser, shellSheetParser } from "../lib/search-params/shell";

const SHEET_STATE = {
  sheet: shellSheetParser,
  id: shellSheetIdParser,
  createdAccount: createdAccountParser,
};

const OPEN = { history: "push" } as const;
const CLOSE = { history: "replace" } as const;

export function useSheet() {
  const [{ sheet, id }, setState] = useQueryStates(SHEET_STATE);
  const openAccount = useCallback(
    (accountId: string) => setState({ sheet: ACCOUNT_SHEET, id: accountId }, OPEN),
    [setState],
  );

  return {
    sheet,
    id,
    close: () => setState({ sheet: null, id: null }, CLOSE),
    openAddData: () => setState({ sheet: "add-data", id: null }, OPEN),
    openAccount,
    openCreateAccount: () =>
      setState({ sheet: ACCOUNT_CREATE_SHEET, id: null, createdAccount: null }, OPEN),
    closeWithCreated: (accountId: string) =>
      setState({ sheet: null, id: null, createdAccount: accountId }, CLOSE),
  };
}
