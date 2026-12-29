import { expect, test } from "bun:test";

import { assertAllocation, registerSankey, type Rows, type Smoke } from "./sankey.spec";
import { committedRows } from "./src/db";
import { login } from "./src/login";
import { withSpace } from "./src/space";

test("[control:S7-LOGIN] one request exchanges only fresh mail for this User", async () => {
  const email = "lane@sumdoor.localhost";
  const calls: string[] = [];
  await login(email, {
    request: async () => {
      calls.push("request");
      return 100;
    },
    messages: async () => [
      { id: "old", recipient: email, created: 99 },
      { id: "foreign", recipient: "other@sumdoor.localhost", created: 101 },
      { id: "mine", recipient: email, created: 101 },
    ],
    exchange: async (id) => {
      calls.push(id);
    },
  });
  expect(calls).toEqual(["request", "mine"]);
});

const batch = crypto.randomUUID();
const row = (day: string, amount: number): Rows[number] => ({
  id: crypto.randomUUID(),
  day: "2026-10-" + day,
  amount,
  currency: "EUR",
  batch,
});
const rows = [row("05", 4200), row("06", -360), row("08", -1825)];

function fake() {
  const calls: string[] = [];
  const smoke: Smoke = {
    createUser: async () => ({ id: "user", email: "lane@sumdoor.localhost" }),
    prepare: async () => "mine",
    clearVault: async (space) => {
      calls.push("vault " + space);
    },
    deleteUser: async ({ id }) => {
      calls.push("delete " + id);
    },
    request: async () => {
      calls.push("request");
      return Date.now();
    },
    messages: async (recipient) => [{ id: "mail", created: Date.now(), recipient }],
    exchange: async (id) => {
      calls.push(id);
    },
    importStatement: async () => batch,
    snapshot: async (space) => {
      calls.push("read " + space);
      return { status: "completed", rows };
    },
    replay: async () => {
      calls.push("replay");
    },
    reports: async ({ id }, committed) => {
      expect(committed).toEqual(rows);
      calls.push("reports " + id);
    },
  };
  return { smoke, calls };
}

test("[control:S7-READ] register once and read the same rows after replay", async () => {
  const { smoke, calls } = fake();
  const runs: Array<(smoke: Smoke) => Promise<void>> = [];
  registerSankey((_name, run) => runs.push(run));
  expect(runs).toHaveLength(1);
  await runs[0]?.(smoke);
  expect(calls).toEqual([
    "request",
    "mail",
    "read mine",
    "replay",
    "read mine",
    "reports user",
    "vault mine",
    "delete user",
  ]);
});

test("[control:S7-CLEAN] remove the file before the User after a failed assertion", async () => {
  const { smoke, calls } = fake();
  await expect(
    withSpace(smoke, async () => {
      throw new Error("assertion");
    }),
  ).rejects.toThrow("assertion");
  expect(calls).toEqual(["vault mine", "delete user"]);
});

test("[control:S7-REPLAY] wait for commit and refuse a second batch in the same Space", async () => {
  let reads = 0;
  const snapshot = async () =>
    ++reads === 1 ? { status: "running" } : { status: "completed", rows };
  expect(await committedRows(snapshot, "mine", batch)).toEqual(rows);
  expect(reads).toBe(2);
  await expect(
    committedRows(
      async () => ({ status: "completed", rows: [...rows, row("08", -1825)] }),
      "mine",
      batch,
    ),
  ).rejects.toThrow();
});

test("[control:S7-BALANCE] equal totals cannot hide a broken intermediate node", () => {
  const nodes = [
    { id: "income", column: "source", amountMinor: 4200 },
    { id: "spend", column: "band", amountMinor: 2185 },
    { id: "kept", column: "band", amountMinor: 2015 },
    { id: "other", column: "category", amountMinor: 2185 },
  ];
  const links = [
    { source: "income", target: "spend", amountMinor: 2185 },
    { source: "income", target: "kept", amountMinor: 2015 },
    { source: "spend", target: "other", amountMinor: 2185 },
  ];
  assertAllocation({ nodes, links });
  expect(() =>
    assertAllocation({
      nodes,
      links: links.map((link) => (link.target === "other" ? { ...link, amountMinor: 2184 } : link)),
    }),
  ).toThrow();
});
