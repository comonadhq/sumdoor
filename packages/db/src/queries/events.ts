/** JSON value allowed in Activity payloads and undo objects (ADR 0006 D6). */
export type JsonPrimitive = string | number | boolean | null;
export type JsonValue =
  | JsonPrimitive
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };
export type JsonObject = { readonly [key: string]: JsonValue };

/** Domain event returned by a mutation query for post-commit Activity emission (ADR 0006 D6). */
export type DomainEvent = {
  readonly event: string;
  readonly keyParts: readonly [string, ...string[]];
  readonly payload: JsonObject;
  readonly undo?: JsonObject | null;
  readonly groupId?: string | null;
};
