import { expect, expectTypeOf, test } from "bun:test";

import type { Database } from "@sumdoor/db";

import type { ApiKeyPrincipal } from "../api/resolve-principal";
import { accountArgumentMap, composeAccountArgumentMaps, withResolvedAccount } from "./resolvers";

const principal: ApiKeyPrincipal = {
  kind: "api_key",
  userId: "owner",
  spaceId: "space",
  keyId: "key",
  scopes: ["accounts.read"],
  disabledTools: [],
};

const savings = { id: "12345678-abcd-4000-8000-000000000001", name: "Savings" };
const accounts = {
  byId: async (id: string) => (id === savings.id ? savings : null),
  list: async () => [savings],
};
const call = { principal, accounts, tool: "accounts_update" };
const writeOnly = {
  ...call,
  principal: { ...principal, scopes: ["accounts.write"] },
  accounts: {
    ...accounts,
    list: async () => {
      throw new Error("Unexpected Account list read");
    },
  },
};

for (const tool of [
  "accounts_get",
  "accounts_update",
  "accounts_valuations",
  "accounts_set_valuation",
  "accounts_history",
]) {
  test(`the default Lane A mapping accepts a name in ${tool}.id`, async () => {
    const result = await withResolvedAccount({ principal, accounts, tool }, { id: "Savings" });
    expect(result).toEqual({ id: savings.id });
  });
}

test("an undefined database uses the supplied Account reader", async () => {
  const result = await withResolvedAccount(
    { principal, tool: "accounts_get", database: undefined, accounts },
    { id: "Savings" },
  );
  expect(result).toEqual({ id: savings.id });
});

test("an Account call cannot supply both a database and a reader", () => {
  type AccountCall = Parameters<typeof withResolvedAccount>[0];
  expectTypeOf<typeof call & { database: Database }>().not.toExtend<AccountCall>();
});

const laneMaps = {
  spine: new Map([["spine_tool", "source"]]),
  laneA: new Map([["lane_a_tool", "id"]]),
  laneB: new Map([["lane_b_tool", "destination"]]),
  laneC: new Map([["lane_c_tool", "accountId"]]),
};
const argumentByTool = composeAccountArgumentMaps(laneMaps);

for (const [tool, argument] of Object.values(laneMaps).flatMap((lane) => [...lane])) {
  test(`withResolvedAccount accepts a name or UUID in ${tool}.${argument}`, async () => {
    const args = Object.freeze({ [argument]: "  savings ", note: "Savings" });
    const result = await withResolvedAccount({ ...call, tool }, args, argumentByTool);
    expect(result).toEqual({ [argument]: savings.id, note: "Savings" });
    expect(args[argument]).toBe("  savings ");

    const byId = await withResolvedAccount(
      { ...writeOnly, tool },
      { [argument]: ` ${savings.id} ` },
      argumentByTool,
    );
    expect(byId).toEqual({ [argument]: savings.id });
  });
}

for (const argument of ["id", "accountId"]) {
  test(`one lane cannot repeat inbox_create_transaction with ${argument}`, () => {
    expect(() =>
      accountArgumentMap([
        ["inbox_create_transaction", "accountId"],
        ["inbox_create_transaction", argument],
      ]),
    ).toThrow("Duplicate MCP Account argument for inbox_create_transaction");
  });
}

test("a second lane cannot register the same MCP tool", () => {
  expect(() =>
    composeAccountArgumentMaps({
      ...laneMaps,
      laneC: new Map([["lane_a_tool", "accountId"]]),
    }),
  ).toThrow("Duplicate MCP Account argument for lane_a_tool");
});

test("a lane cannot repeat a default registration even with the same argument", () => {
  expect(() => composeAccountArgumentMaps({ laneB: new Map([["accounts_get", "id"]]) })).toThrow(
    "Duplicate MCP Account argument for accounts_get",
  );
});

test("an unmapped tool keeps the original arguments", async () => {
  const args = { id: "Savings" };
  expect(await withResolvedAccount({ ...writeOnly, tool: "other_tool" }, args)).toBe(args);
});

test("a non-string Account argument passes through unchanged", async () => {
  const args = { id: 42 };
  expect(await withResolvedAccount(writeOnly, args)).toBe(args);
});

test("a name requires accounts.read before any Account lookup", async () => {
  await expect(withResolvedAccount(writeOnly, { id: "Savings" })).rejects.toMatchObject({
    code: "FORBIDDEN",
    cause: { doorError: { code: "SCOPE_REQUIRED", requiredScope: "accounts.read" } },
  });
});

test("a visible UUID works without accounts.read", async () => {
  expect(await withResolvedAccount(writeOnly, { id: ` ${savings.id} ` })).toEqual({
    id: savings.id,
  });
});

test("a missing UUID is forbidden even without accounts.read", async () => {
  const args = { id: "12345678-abcd-4000-8000-000000000099" };
  await expect(withResolvedAccount(writeOnly, args)).rejects.toMatchObject({
    code: "FORBIDDEN",
    cause: { doorError: { code: "FORBIDDEN" } },
  });
});

test("an ambiguous name returns the matching Account IDs", async () => {
  const other = { id: "12345678-abcd-4000-8000-000000000002", name: "SAVINGS" };
  const ambiguous = { ...call, accounts: { ...accounts, list: async () => [savings, other] } };
  await expect(withResolvedAccount(ambiguous, { id: "Savings" })).rejects.toMatchObject({
    code: "BAD_REQUEST",
    cause: {
      doorError: {
        reason: `Multiple Accounts match "Savings". Send one of these ids: Savings (${savings.id}), SAVINGS (${other.id})`,
      },
    },
  });
});

test("an unknown name returns the available Account names", async () => {
  await expect(withResolvedAccount(call, { id: "Travel" })).rejects.toMatchObject({
    code: "BAD_REQUEST",
    cause: { doorError: { reason: 'Unknown Account "Travel". Available: Savings' } },
  });
});
