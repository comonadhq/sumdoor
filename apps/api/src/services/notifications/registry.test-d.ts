import type { registerActivityEvents } from "./events";
import type { ActivitySpec } from "./registry";

type IsAssignable<From, To> = [From] extends [To] ? true : false;
type AssertTrue<T extends true> = T;
type AssertFalse<T extends false> = T;

const TUPLE = ["alpha_done", "beta_warned"] as const;
type TupleType = (typeof TUPLE)[number];
type TupleRegistrations = Parameters<typeof registerActivityEvents<typeof TUPLE>>[1];

export type RegistryTypeChecks = [
  AssertTrue<
    IsAssignable<
      readonly [
        {
          readonly event: "alpha.done";
          readonly activities: readonly [
            { readonly type: "alpha_done"; readonly band: "audit"; readonly priority: 4 },
            { readonly type: "beta_warned"; readonly band: "notify"; readonly priority: 2 },
          ];
        },
      ],
      TupleRegistrations
    >
  >,
  AssertFalse<
    IsAssignable<
      readonly [
        {
          readonly event: "alpha.bad_type";
          readonly activities: readonly [
            { readonly type: "unlisted_type"; readonly band: "audit"; readonly priority: 4 },
          ];
        },
      ],
      TupleRegistrations
    >
  >,
  AssertFalse<
    IsAssignable<
      { readonly type: "beta_warned"; readonly band: "notify"; readonly priority: 4 },
      ActivitySpec<TupleType>
    >
  >,
  AssertFalse<
    IsAssignable<
      { readonly type: "alpha_done"; readonly band: "audit"; readonly priority: 3 },
      ActivitySpec<TupleType>
    >
  >,
];
