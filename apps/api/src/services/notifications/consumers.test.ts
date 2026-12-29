import { afterEach, expect, test } from "bun:test";

import type { ChildSpec } from "@sumdoor/jobs";

import { type ActivityEnvelope, dispatchConsumers } from "../emission";
import { registerActivityConsumer } from "./events";
import { createActivityRegistry, defaultActivityRegistry } from "./registry";

const envelope: ActivityEnvelope = {
  spaceId: "space-1",
  correlationId: "run-1",
  door: "job",
  actorKind: "system",
};
const remove: (() => void)[] = [];
const noTransaction = async () => {
  throw new Error("unexpected transaction");
};
afterEach(() => {
  for (const unregister of remove.splice(0)) unregister();
});

test("the Activity registry has the two Enrichment consumers", () => {
  expect(
    defaultActivityRegistry
      .list()
      .flatMap(({ event }) => defaultActivityRegistry.consumersFor(event))
      .filter((c) => c.id === "ledger.enrich")
      .map((c) => c.event)
      .sort(),
  ).toEqual(["category.updated", "transaction.posted"]);
});

const steps = [
  "ledger.enrich",
  "ledger.detect_transfers",
  "ledger.detect_duplicates",
  "recurring.detect",
  "inbox.match",
  "analytics.rollup",
  "broadcast",
];

test.each([
  {
    source: "Import",
    field: "importBatchId",
    key: "batch-1",
    digest: "d9374a7297c473afb6339b915b927d49e55bfbf2df41aabd501412f517306517",
    expected: steps,
  },
  {
    source: "Sync",
    field: "syncRunId",
    key: "sync-1",
    digest: "58821f76733f638e5751a687baaa63eb439b9aa5fe90279bd32cf1ac90e41b8b",
    expected: [
      "ledger.enrich",
      "ledger.detect_transfers",
      "ledger.detect_duplicates",
      "inbox.match",
      "analytics.rollup",
      "broadcast",
    ],
  },
])(
  "$source waits for each registered transaction.posted task in D4 order",
  async ({ field, key, digest, expected }) => {
    const payload = { [field]: key };
    for (const id of [...expected].reverse()) {
      if (
        id === "ledger.enrich" ||
        id === "ledger.detect_transfers" ||
        id === "ledger.detect_duplicates" ||
        id === "inbox.match" ||
        id === "analytics.rollup"
      )
        continue;
      remove.push(
        registerActivityConsumer({
          event: "transaction.posted",
          id,
          kind: "task",
          payload: ({ event }) => event.payload,
        }),
      );
    }
    const calls: (readonly ChildSpec[])[] = [];
    let completed = 0;
    const failures = await dispatchConsumers(
      envelope,
      [{ event: "transaction.posted", keyParts: [key], payload }],
      {
        transact: noTransaction,
        log: { info: () => {}, error: () => {} },
        triggerChildrenAndWait: async (children) => {
          expect(completed).toBe(calls.length);
          calls.push(children);
          await Promise.resolve();
          completed += 1;
          return {
            outcomes: children.map(({ entityId }) => ({
              entityId,
              ok: true,
              output: null,
              runId: "child",
            })),
            failedEntityIds: [],
          };
        },
      },
    );
    expect(failures).toEqual([]);
    expect(calls).toEqual(
      expected.map((id) => [
        {
          id,
          payload:
            id === "ledger.enrich" ||
            id === "ledger.detect_transfers" ||
            id === "ledger.detect_duplicates" ||
            id === "inbox.match" ||
            id === "analytics.rollup"
              ? { spaceId: envelope.spaceId, ...payload }
              : payload,
          entityId: "space-1",
          idempotencyKey: `${id}:space-1:${digest}`,
        },
      ]),
    );
  },
);

test("a failed child stops its chain before broadcast and the next event still runs", async () => {
  const log: unknown[] = [];
  const called: string[] = [];
  for (const id of ["broadcast"]) {
    remove.push(
      registerActivityConsumer({
        event: "transaction.posted",
        id,
        kind: "task",
        payload: () => ({}),
      }),
    );
  }
  const failures = await dispatchConsumers(
    envelope,
    [
      { event: "transaction.posted", keyParts: ["a"], payload: { transactionId: "a" } },
      { event: "transaction.posted", keyParts: ["b"], payload: { transactionId: "b" } },
    ],
    {
      transact: noTransaction,
      log: { info: () => {}, error: (line) => log.push(line) },
      triggerChildrenAndWait: async ([child]) => {
        if (!child) throw new Error("missing child");
        called.push(child.id);
        const entityId = child.entityId;
        if (called.length === 1)
          return {
            outcomes: [{ entityId, ok: false, error: "private failure" }],
            failedEntityIds: [entityId],
          };
        return {
          outcomes: [{ entityId, ok: true, runId: "child", output: null }],
          failedEntityIds: [],
        };
      },
    },
  );
  expect(called).toEqual([
    "ledger.enrich",
    "ledger.enrich",
    "ledger.detect_transfers",
    "ledger.detect_duplicates",
    "inbox.match",
    "analytics.rollup",
    "broadcast",
  ]);
  expect(failures).toEqual([
    {
      eventName: "transaction.posted",
      consumerId: "ledger.enrich",
      spaceId: "space-1",
      correlationId: "run-1",
      idempotencyKey: expect.stringMatching(/^ledger\.enrich:space-1:[a-f0-9]{64}$/),
    },
  ]);
  expect(log).toEqual([{ event: "activity_consumer_failed", ids: failures[0] }]);
});

test("independent consumers run in registration order and replay by the event key", async () => {
  const calls: string[] = [];
  const errors: unknown[] = [];
  const event = "base_currency.recomputed";
  const dispatch = (correlationId: string) =>
    dispatchConsumers(
      { ...envelope, correlationId },
      [{ event, keyParts: ["space-1", "EUR"], payload: { to: "EUR", rowsRecomputed: 10 } }],
      {
        transact: noTransaction,
        log: { info: () => {}, error: (line) => errors.push(line) },
        triggerChildrenAndWait: async ([child]) => {
          if (!child?.idempotencyKey) throw new Error("missing child");
          calls.push(child.idempotencyKey);
          expect(child.payload).toEqual(
            child.id === "ledger.detect_transfers"
              ? { spaceId: envelope.spaceId, to: "EUR" }
              : { spaceId: envelope.spaceId },
          );
          if (calls.length === 1) throw new Error("private failure");
          return {
            outcomes: [{ entityId: child.entityId, ok: true, output: null, runId: "child" }],
            failedEntityIds: [],
          };
        },
      },
    );
  expect(await dispatch("first")).toHaveLength(1);
  expect(await dispatch("first")).toEqual([]);
  expect(await dispatch("switch-back")).toEqual([]);
  expect(calls.map((key) => key.split(":")[0])).toEqual([
    "ledger.detect_transfers",
    "analytics.rollup",
    "ledger.detect_transfers",
    "analytics.rollup",
    "ledger.detect_transfers",
    "analytics.rollup",
  ]);
  expect(calls.slice(2, 4)).toEqual(calls.slice(0, 2));
  expect(calls.slice(4)).not.toEqual(calls.slice(0, 2));
  expect(errors).toHaveLength(1);
  expect(JSON.stringify(errors)).not.toMatch(/private|EUR|rowsRecomputed/);
});

test("removing the last consumer leaves a fresh registration out of reach of the old remover", () => {
  const registry = createActivityRegistry();
  const consumer = {
    event: "transaction.posted",
    id: "broadcast",
    kind: "inline",
    run: async () => {},
  } as const;
  const removeFirst = registry.registerConsumer(consumer);
  removeFirst();
  expect(registry.consumersFor(consumer.event)).toEqual([]);
  const removeSecond = registry.registerConsumer(consumer);
  removeFirst();
  expect(registry.consumersFor(consumer.event)).toEqual([consumer]);
  removeSecond();
  expect(registry.consumersFor(consumer.event)).toEqual([]);
});

test("registration refuses duplicate ids and unknown steps before the producer loads", () => {
  const registry = createActivityRegistry();
  const consumer = {
    event: "transaction.posted",
    id: "inbox.match",
    kind: "task",
    payload: () => ({}),
  } as const;
  registry.registerConsumer(consumer);
  expect(() => registry.registerConsumer(consumer)).toThrow("already registered");
  expect(() => registry.registerConsumer({ ...consumer, id: "inbox.typo" })).toThrow(
    "unknown step",
  );
  expect(() => registry.registerConsumer({ ...consumer, event: "" })).toThrow("event");
  expect(() => registry.registerConsumer({ ...consumer, event: "import.undone", id: " " })).toThrow(
    "id",
  );
  expect(registry.consumersFor("transaction.posted")).toEqual([consumer]);
});

test.each(["importBatchId", "syncRunId"])(
  "ledger.enrich refuses %s alongside a scalar transactionId before dispatch",
  async (source) => {
    const calls: (readonly ChildSpec[])[] = [];
    const payload = { [source]: "batch", transactionId: "row" };
    const failures = await dispatchConsumers(
      envelope,
      [{ event: "transaction.posted", keyParts: ["row"], payload }],
      {
        transact: noTransaction,
        log: { info: () => {}, error: () => {} },
        triggerChildrenAndWait: async (children) => {
          calls.push(children);
          return { outcomes: [], failedEntityIds: [] };
        },
      },
    );
    expect(calls).toEqual([]);
    expect(failures).toMatchObject([
      { consumerId: "ledger.enrich", eventName: "transaction.posted" },
    ]);
  },
);

test("Inbox matching rejects ambiguous posted Transaction sources", () => {
  const event = "transaction.posted";
  const consumer = defaultActivityRegistry
    .consumersFor(event)
    .find((row) => row.id === "inbox.match");
  if (consumer?.kind !== "task") throw new Error("Missing match consumer");
  const transactionId = crypto.randomUUID();
  const importBatchId = crypto.randomUUID();
  const syncRunId = crypto.randomUUID();
  const sources: Record<string, string>[] = [
    { transactionId, importBatchId },
    { transactionId, syncRunId },
    { importBatchId, syncRunId },
    { transactionId, importBatchId, syncRunId },
  ];
  for (const payload of sources) {
    expect(() =>
      consumer.payload({
        event: { event, keyParts: [transactionId], payload },
        envelope,
        idempotencyKey: "test",
      }),
    ).toThrow("Ambiguous posted Transaction source");
  }
});
