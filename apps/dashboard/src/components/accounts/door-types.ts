import type { AppRouter } from "@sumdoor/api/trpc";
import type { inferRouterOutputs } from "@trpc/server";

type Outputs = inferRouterOutputs<AppRouter>;

export type Account = Outputs["accounts"]["list"]["data"][number];
export type AccountKind = Outputs["accounts"]["kinds"]["data"][number];
export type Wallet = Extract<Outputs["wallets"]["list"], { state: "ready" }>["data"][number];
export type Valuation = Outputs["accounts"]["valuations"]["data"]["valuations"][number];
export type Figure = Account["current"];
export type NetWorthRead = Outputs["reports"]["netWorth"];
export type NetWorth = Extract<NetWorthRead, { state: "ready" }>["data"];
