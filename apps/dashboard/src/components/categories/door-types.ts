import type { AppRouter } from "@sumdoor/api/trpc";
import type { TRPCClientErrorLike } from "@trpc/client";
import type { inferRouterOutputs } from "@trpc/server";

type CategoriesRead = inferRouterOutputs<AppRouter>["categories"]["list"];

export type Category = Extract<CategoriesRead, { readonly state: "ready" }>["data"][number];
export type CategoryColour = Category["colour"];
export type FlowTypeDefault = NonNullable<Category["flowTypeDefault"]>;

/** The Category that a surface already holds. The picker shows it even when the list has no such row. */
export type CurrentCategory = Pick<Category, "id" | "name" | "icon" | "colour">;

type DoorErrorData = NonNullable<TRPCClientErrorLike<AppRouter>["data"]>;

export type DoorCode = DoorErrorData["code"];
export type DoorFailure = {
  readonly data?: Pick<DoorErrorData, "code" | "reason" | "requestId"> | null;
};
