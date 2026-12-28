import { describe, expect, test } from "bun:test";

import {
  expandScopes,
  GRANTABLE_GRANULAR_SCOPES,
  type Scope,
  type ScopeAlias,
  SCOPES,
} from "./scopes";

const readScopes = SCOPES.filter((scope) => scope.endsWith(".read"));
const contextScopes = SCOPES.filter((scope) => scope !== "merchants.admin");

describe("expandScopes", () => {
  test.each([
    ["an explicit Scope alone", ["profile.write"], ["profile.write"]],
    ["read: the read Scope of every context", ["read"], readScopes],
    ["all: every context Scope, never merchants.admin", ["all"], contextScopes],
    ["merchants.admin only when it is named", ["all", "merchants.admin"], [...SCOPES]],
  ] satisfies [string, (Scope | ScopeAlias)[], Scope[]][])("%s", (_case, grant, held) => {
    expect(expandScopes(grant)).toEqual(held);
  });
});

test("Merchant keys can grant reads and writes independently, never governance", () => {
  expect(GRANTABLE_GRANULAR_SCOPES.filter((scope) => scope.startsWith("merchants."))).toEqual([
    "merchants.read",
    "merchants.write",
  ]);
  expect(expandScopes(["merchants.write"])).toEqual(["merchants.write"]);
  expect(expandScopes(["read"]).filter((scope) => scope.startsWith("merchants."))).toEqual([
    "merchants.read",
  ]);
});
