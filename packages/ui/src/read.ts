import {
  NOT_ENABLED_REASONS,
  type NotEnabledReason,
  type Read as ServerRead,
  READ_REASONS,
  type Reason,
} from "@sumdoor/permissions/read";

export { NOT_ENABLED_REASONS, type NotEnabledReason, READ_REASONS, type Reason, type ServerRead };

type ServerReadState = ServerRead<never>["state"];

// Source: docs/product/design-system.md §4; docs/product/module-map.md §1; T28.
export type Read<T> =
  | { readonly state: "loading" }
  | { readonly state: "updating"; readonly value: T }
  | {
      readonly state: Extract<ServerReadState, "partial">;
      readonly value: T;
      readonly reason: Reason;
      readonly completeFrom?: string;
      readonly detail?: string;
    }
  | {
      readonly state: Extract<ServerReadState, "not_available">;
      readonly reason: Reason;
      readonly detail?: string;
    }
  | {
      readonly state: Extract<ServerReadState, "not_enabled">;
      readonly reason: NotEnabledReason;
      readonly detail?: string;
    }
  | { readonly state: Extract<ServerReadState, "empty"> }
  | { readonly state: "error"; readonly requestId: string }
  | { readonly state: Extract<ServerReadState, "ready">; readonly value: T };
