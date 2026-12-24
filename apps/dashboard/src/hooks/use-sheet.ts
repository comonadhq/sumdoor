"use client";

import { useQueryStates } from "nuqs";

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

export function useSheet() {
  const [{ sheet, id }, setState] = useQueryStates(SHEET_STATE);

  return {
    sheet,
    id,
    close: () => setState({ sheet: null, id: null }),
    openAddData: () => setState({ sheet: "add-data", id: null }),
    openAccount: (accountId: string) => setState({ sheet: ACCOUNT_SHEET, id: accountId }),
    openCreateAccount: () =>
      setState({ sheet: ACCOUNT_CREATE_SHEET, id: null, createdAccount: null }),
    closeWithCreated: (accountId: string) =>
      setState({ sheet: null, id: null, createdAccount: accountId }),
  };
}
