import dynamic from "next/dynamic";
import type { ComponentType } from "react";

import { ACCOUNT_CREATE_SHEET, ACCOUNT_SHEET } from "../../lib/search-params/accounts";
import { FLOW_SHEET } from "../../lib/search-params/flow";
import { INBOX_CREATE, INBOX_PREVIEW } from "../../lib/search-params/inbox";
import { RULE_SHEET } from "../../lib/search-params/rules";
import { AddDataSheetContent } from "../add-data/sheet";
import { SheetLoading } from "./sheet-loading";

export interface SheetProps {
  readonly id: string | null;
}

export interface SheetRegistration {
  readonly id: string;
  readonly block: string;
  readonly component: ComponentType<SheetProps>;
}

// Source: DS-163 (append-only, one section per lane, one row per ?sheet= value).
export const SHEETS: readonly SheetRegistration[] = [
  /* lane: spine */
  { id: "add-data", block: "B06", component: AddDataSheetContent },
  /* lane: A */
  {
    id: FLOW_SHEET,
    block: "B15",
    component: dynamic(() => import("../reports/flow-sheet"), {
      ssr: false,
      loading: SheetLoading,
    }),
  },
  {
    id: RULE_SHEET,
    block: "B14",
    component: dynamic(() => import("../rules/rule-sheet"), { ssr: false, loading: SheetLoading }),
  },
  {
    id: ACCOUNT_SHEET,
    block: "B08",
    component: dynamic(
      () => import("../accounts/account-sheet").then(({ AccountSheet }) => AccountSheet),
      { ssr: false, loading: SheetLoading },
    ),
  },
  {
    id: ACCOUNT_CREATE_SHEET,
    block: "B08",
    component: dynamic(
      () =>
        import("../accounts/create-account-sheet").then(
          ({ CreateAccountSheet }) => CreateAccountSheet,
        ),
      { ssr: false, loading: SheetLoading },
    ),
  },
  {
    id: "transaction",
    block: "B09",
    component: dynamic(() => import("../transactions/transaction-sheet"), {
      ssr: false,
      loading: SheetLoading,
    }),
  },
  {
    id: "transaction-create",
    block: "B09",
    component: dynamic(() => import("../transactions/create-transaction-sheet"), {
      ssr: false,
      loading: SheetLoading,
    }),
  },
  /* lane: B */
  /* lane: C */
  {
    id: INBOX_PREVIEW,
    block: "B19",
    component: dynamic(() => import("../inbox/preview"), { ssr: false, loading: SheetLoading }),
  },
  {
    id: INBOX_CREATE,
    block: "B19",
    component: dynamic(() => import("../inbox/create"), { ssr: false, loading: SheetLoading }),
  },
  {
    id: "export",
    block: "B09",
    component: dynamic(() => import("../export/export-sheet"), {
      ssr: false,
      loading: SheetLoading,
    }),
  },
];
