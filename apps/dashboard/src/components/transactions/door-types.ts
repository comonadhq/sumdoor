import type { AppRouter } from "@sumdoor/api/trpc";
import type { inferRouterOutputs } from "@trpc/server";

export type TransactionsRead = inferRouterOutputs<AppRouter>["transactions"]["list"];
export type Transaction = Extract<TransactionsRead, { state: "ready" }>["data"]["items"][number];
export type TransactionFigure = Transaction["amountMinor"];
export type TransactionDetail = inferRouterOutputs<AppRouter>["transactions"]["get"];

export type Review = inferRouterOutputs<AppRouter>["duplicates"]["find"];
export type ReviewCard = Review["items"][number];
