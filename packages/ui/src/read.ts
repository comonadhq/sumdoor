export type Read<T> =
  | { readonly state: "loading" }
  | { readonly state: "updating"; readonly value: T }
  | { readonly state: "partial"; readonly value: T; readonly reason: string }
  | { readonly state: "not_available"; readonly reason: string }
  | { readonly state: "empty" }
  | { readonly state: "error"; readonly requestId: string }
  | { readonly state: "ready"; readonly value: T };
