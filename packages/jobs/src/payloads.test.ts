import { describe, expect, test } from "bun:test";

import { z } from "zod";

import { TASK_IDS } from "./ids";
import {
  inspectPayloadSchema,
  jobCurrencyCode,
  jobCursor,
  jobEnum,
  jobIsoDate,
  jobSmallInt,
  jobUuid,
  TASK_PAYLOADS,
} from "./payloads";
import { ROUTED_TASKS, TASK_DESCRIPTORS, validateTaskDescriptors } from "./tasks";
import {
  assertAllChildrenSucceeded,
  ChildWaitFailureError,
  parseRegisteredTaskPayload,
  triggerChildrenAndWaitOnTrigger,
  triggerTask,
} from "./trigger";

describe("[control:B04-JOBS-PAYLOADS] packages/jobs payload schema gate (ADR 0005 D2, T30)", () => {
  test("every registered task has a closed-primitive payload schema and valid descriptor", () => {
    expect(TASK_IDS.length).toBeGreaterThan(0);
    expect(validateTaskDescriptors(TASK_DESCRIPTORS)).toEqual([]);
    for (const id of TASK_IDS) {
      expect(TASK_DESCRIPTORS[id].id).toBe(id);
      expect(inspectPayloadSchema(TASK_PAYLOADS[id])).toEqual([]);
      if (TASK_DESCRIPTORS[id].routed) {
        expect(ROUTED_TASKS.has(id)).toBe(true);
      }
    }
  });

  test("analytics.rollup takes one source and paired, ordered month starts", () => {
    const spaceId = crypto.randomUUID();
    const schema = TASK_PAYLOADS["analytics.rollup"];
    const fromMonth = "2026-01-01",
      toMonth = "2026-02-01";
    for (const valid of [
      {},
      { syncRunId: spaceId },
      { transactionId: spaceId },
      { importBatchId: spaceId, fromMonth, toMonth },
    ])
      expect(schema.parse({ spaceId, ...valid })).toEqual({ spaceId, ...valid });
    for (const invalid of [
      { fromMonth },
      { toMonth },
      { fromMonth, toMonth: "2026-02-02" },
      { fromMonth: toMonth, toMonth: fromMonth },
      { fromMonth: "2026-00-01", toMonth },
      { syncRunId: spaceId, transactionId: spaceId },
      { importBatchId: "file" },
      { months: [fromMonth] },
    ])
      expect(schema.safeParse({ spaceId, ...invalid }).success).toBe(false);
    expect(
      inspectPayloadSchema(z.object({ ...schema.shape, months: z.array(jobIsoDate()) })),
    ).toEqual(["months: array is forbidden in job payloads (ADR 0005 D2)"]);
  });

  test("notifications.deliver accepts only a delivery ID", () => {
    const schema = TASK_PAYLOADS["notifications.deliver"];
    const deliveryId = crypto.randomUUID();
    expect(schema.parse({ deliveryId })).toEqual({ deliveryId });
    expect(schema.safeParse({ deliveryId: "bad" }).success).toBe(false);
    expect(schema.safeParse({ deliveryId, email: "test" }).success).toBe(false);
    expect(ROUTED_TASKS.has("notifications.deliver")).toBe(true);
  });

  test("ledger.export accepts only an export id", () => {
    const schema = TASK_PAYLOADS["ledger.export"];
    const exportId = crypto.randomUUID();
    expect(schema.parse({ exportId })).toEqual({ exportId });
    expect(schema.safeParse({ exportId: "bad" }).success).toBe(false);
    expect(schema.safeParse({ exportId, query: "test" }).success).toBe(false);
    expect(ROUTED_TASKS.has("ledger.export")).toBe(true);
  });

  test("the two snapshot retries take one date and one Space, and refuse another shape", () => {
    const date = TASK_PAYLOADS["ledger.retry_snapshots"];
    const space = TASK_PAYLOADS["ledger.retry_snapshots_space"];
    const spaceId = "11111111-1111-4111-8111-111111111111";
    expect([date.parse({ date: "2026-10-30" }), space.parse({ spaceId })]).toEqual([
      { date: "2026-10-30" },
      { spaceId },
    ]);
    expect(date.safeParse({}).success).toBe(false);
    expect(space.safeParse({ spaceId: "owner" }).success).toBe(false);
  });

  test("closed primitives accept valid IDs, cursors, ISO dates, currency codes, enums and small ints", () => {
    const schema = z.object({
      spaceId: jobUuid(),
      cursor: jobCursor().optional(),
      date: jobIsoDate(),
      currency: jobCurrencyCode(),
      kind: jobEnum(["ecb", "ecb-carry"]),
      attempt: jobSmallInt(0, 100),
    });
    expect(inspectPayloadSchema(schema)).toEqual([]);
    expect(
      schema.parse({
        spaceId: "11111111-1111-4111-8111-111111111111",
        date: "2026-10-08",
        currency: "GBP",
        kind: "ecb",
        attempt: 1,
      }),
    ).toEqual({
      spaceId: "11111111-1111-4111-8111-111111111111",
      date: "2026-10-08",
      currency: "GBP",
      kind: "ecb",
      attempt: 1,
    });
    expect(() => jobCurrencyCode().parse("gbp")).toThrow();
    expect(() => jobCurrencyCode().parse("US")).toThrow();
    expect(() => jobIsoDate().parse("2026-02-30")).toThrow();
  });

  test("planted: a free z.string(), unbounded number or row array fails the closed-primitive gate", () => {
    const withDescription = z.object({
      spaceId: jobUuid(),
      description: z.string(),
    });
    expect(inspectPayloadSchema(withDescription)).toEqual([
      "description: free string is forbidden in job payloads (ADR 0005 D2)",
    ]);

    const withBoundedFreeString = z.object({
      merchantName: z.string().min(1).max(80),
    });
    expect(inspectPayloadSchema(withBoundedFreeString)).toEqual([
      "merchantName: free string is forbidden in job payloads (ADR 0005 D2)",
    ]);

    const withUnboundedNumber = z.object({
      amountMinor: z.number(),
    });
    expect(inspectPayloadSchema(withUnboundedNumber)).toEqual([
      "amountMinor: unbounded or non-integer number is forbidden in job payloads (ADR 0005 D2)",
    ]);

    const withArray = z.object({
      rows: z.array(jobUuid()),
    });
    expect(inspectPayloadSchema(withArray)).toEqual([
      "rows: array is forbidden in job payloads (ADR 0005 D2)",
    ]);
  });

  test("triggerTask validates payloads before calling sender and triggerChildrenAndWaitOnTrigger collects every failed id", async () => {
    const sent: Array<{ id: string; payload: unknown; idempotencyKey?: string }> = [];
    const receipt = await triggerTask(
      "fx.daily",
      { date: "2026-10-08" },
      { idempotencyKey: "fx.daily:2026-10-08:manual" },
      async (id, payload, options) => {
        sent.push({ id, payload, idempotencyKey: options?.idempotencyKey });
        return { mode: "trigger", runId: "run_1", taskId: id };
      },
    );
    expect(receipt).toEqual({ mode: "trigger", runId: "run_1", taskId: "fx.daily" });
    expect(sent).toEqual([
      {
        id: "fx.daily",
        payload: { date: "2026-10-08" },
        idempotencyKey: "fx.daily:2026-10-08:manual",
      },
    ]);

    await expect(
      triggerTask("fx.daily", { date: "not-a-date" }, {}, async () => ({
        mode: "trigger",
        runId: "never",
        taskId: "fx.daily",
      })),
    ).rejects.toThrow();

    const summary = await triggerChildrenAndWaitOnTrigger(
      [
        { entityId: "entity-a", id: "fx.daily", payload: { date: "2026-10-08" } },
        { entityId: "entity-b", id: "fx.daily", payload: { date: "2026-10-09" } },
        { entityId: "entity-c", id: "fx.daily", payload: { date: "2026-10-10" } },
      ],
      async (id, items) => ({
        id: "batch_1",
        runs: items.map((_item, idx) =>
          idx === 1
            ? { ok: true as const, id: `run_${idx}`, taskIdentifier: id, output: { written: 3 } }
            : { ok: false as const, id: `run_${idx}`, taskIdentifier: id, error: `boom-${idx}` },
        ),
      }),
    );
    expect(summary.failedEntityIds).toEqual(["entity-a", "entity-c"]);
    expect(summary.outcomes[1]).toEqual({
      entityId: "entity-b",
      ok: true,
      output: { written: 3 },
      runId: "run_1",
    });

    let caught: unknown;
    try {
      assertAllChildrenSucceeded(summary);
    } catch (error) {
      caught = error;
    }
    if (!(caught instanceof ChildWaitFailureError)) {
      throw new Error("expected ChildWaitFailureError");
    }
    expect(caught.failedEntityIds).toEqual(["entity-a", "entity-c"]);
    expect(caught.message).toContain("entity-a");
    expect(caught.message).toContain("entity-c");
  });

  test("triggerChildrenAndWaitOnTrigger isolates batch transport errors across distinct task groups", async () => {
    const summary = await triggerChildrenAndWaitOnTrigger(
      [
        { entityId: "ent-1", id: "task.a", payload: {} },
        { entityId: "ent-2", id: "task.b", payload: {} },
      ],
      async (id, items) => {
        if (id === "task.a") throw new Error("network reset");
        return {
          id: "batch_b",
          runs: items.map(() => ({
            ok: true as const,
            id: "run_b",
            taskIdentifier: id,
            output: { ok: true },
          })),
        };
      },
      null,
    );
    expect(summary.failedEntityIds).toEqual(["ent-1"]);
    expect(summary.outcomes).toEqual([
      { entityId: "ent-1", ok: false, error: "network reset" },
      { entityId: "ent-2", ok: true, output: { ok: true }, runId: "run_b" },
    ]);
  });

  test("parseRegisteredTaskPayload rejects Object.prototype keys as unknown task ids", () => {
    expect(() => parseRegisteredTaskPayload("toString", {})).toThrow('Unknown task id: "toString"');
    expect(() => parseRegisteredTaskPayload("constructor", {})).toThrow(
      'Unknown task id: "constructor"',
    );
  });
});

test("[control:B18-SCALARS] enrichment has exactly one source and keeps the Space out of Trigger", async () => {
  const spaceId = crypto.randomUUID(),
    transactionId = crypto.randomUUID(),
    importBatchId = crypto.randomUUID(),
    syncRunId = crypto.randomUUID();
  const schema = TASK_PAYLOADS["ledger.enrich"];
  for (const source of [{ transactionId }, { importBatchId }, { syncRunId }]) {
    expect(schema.parse({ spaceId, ...source })).toEqual({ spaceId, ...source });
  }
  for (const invalid of [
    {},
    { transactionId, importBatchId },
    { transactionId, syncRunId },
    { importBatchId, syncRunId },
    { transactionId: [transactionId] },
    { transactionId, postedIds: [transactionId] },
    { importBatchId, rawDescription: "secret" },
  ]) {
    expect(schema.safeParse({ spaceId, ...invalid }).success).toBe(false);
  }
  const payload = { spaceId, transactionId };
  const idempotencyKey = `ledger.enrich:${spaceId}:test`;
  let sent: unknown;
  await triggerTask("ledger.enrich", payload, { idempotencyKey }, async (taskId, data, options) => {
    sent = { data, options };
    return { mode: "trigger", runId: "opaque", taskId };
  });
  expect(JSON.stringify(sent)).not.toContain(spaceId);
  expect(sent).toMatchObject({
    data: { transactionId, scope: expect.stringMatching(/^[a-f0-9]{64}$/) },
  });
  const result = await triggerChildrenAndWaitOnTrigger(
    [{ id: "ledger.enrich", entityId: spaceId, payload, idempotencyKey }],
    async (taskIdentifier, items) => {
      expect(JSON.stringify(items)).not.toContain(spaceId);
      expect(sent).toEqual({ data: items[0]?.payload, options: items[0]?.options });
      return { id: "batch", runs: [{ ok: true, id: "run", taskIdentifier, output: null }] };
    },
  );
  expect(result.failedEntityIds).toEqual([]);
});

test("ledger.detect_transfers accepts one posted source or a Base currency rebuild", () => {
  const schema = TASK_PAYLOADS["ledger.detect_transfers"];
  const spaceId = crypto.randomUUID();
  const id = crypto.randomUUID();
  for (const key of ["transactionId", "importBatchId", "syncRunId"]) {
    const input = { spaceId, [key]: id };
    expect(schema.parse(input)).toEqual(input);
    expect(schema.safeParse({ ...input, to: "EUR" }).success).toBe(false);
    expect(schema.safeParse({ ...input, [key]: [id] }).success).toBe(false);
  }
  expect(schema.parse({ spaceId, to: "EUR" })).toEqual({ spaceId, to: "EUR" });
  for (const extra of [
    {},
    { to: "gbp" },
    { transactionId: id, importBatchId: id },
    { postedIds: [id] },
    { to: "GBP", source: { transactionId: id } },
  ])
    expect(schema.safeParse({ spaceId, ...extra }).success).toBe(false);
});

test("rules.apply accepts only the Space and run IDs", () => {
  const payload = { spaceId: crypto.randomUUID(), ruleRunId: crypto.randomUUID() };
  expect(TASK_PAYLOADS["rules.apply"].parse(payload)).toEqual(payload);
  for (const key of ["targetIds", "description", "conditions", "actions", "previewRevision"]) {
    expect(TASK_PAYLOADS["rules.apply"].safeParse({ ...payload, [key]: "private" }).success).toBe(
      false,
    );
  }
  expect(ROUTED_TASKS.has("rules.apply")).toBe(true);
});

test("[control:INGEST-IDS] ingest accepts only an email ID or an owned Inbox item pair", () => {
  const task = TASK_PAYLOADS["inbox.ingest"];
  const emailId = crypto.randomUUID();
  const item = { spaceId: crypto.randomUUID(), inboxItemId: crypto.randomUUID() };
  expect(ROUTED_TASKS.has("inbox.ingest")).toBe(true);
  expect(task.parse({ emailId })).toEqual({ emailId });
  expect(task.parse(item)).toEqual(item);
  for (const input of [
    {},
    { emailId, ...item },
    { spaceId: item.spaceId },
    { inboxItemId: item.inboxItemId },
    { emailId, spaceId: item.spaceId },
    { emailId: "not-an-id" },
    { emailId, url: "https://example.test" },
    { ...item, mime: "application/pdf" },
    { emailId, sender: "test@example.test" },
  ]) {
    expect(task.safeParse(input).success).toBe(false);
  }
});

test("[control:MATCH-SOURCE] a match task carries exactly one scalar source in a Space", () => {
  const schema = TASK_PAYLOADS["inbox.match"];
  const spaceId = crypto.randomUUID();
  const id = crypto.randomUUID();
  expect(ROUTED_TASKS.has("inbox.match")).toBe(true);
  for (const key of ["transactionId", "inboxItemId", "importBatchId", "syncRunId"]) {
    const input = { spaceId, [key]: id };
    expect(schema.parse(input)).toEqual(input);
    for (const extra of [
      { postedIds: [id] },
      { restoredIds: [id] },
      { name: "private" },
      { [key]: [id] },
      { [key]: "bad" },
    ])
      expect(schema.safeParse({ ...input, ...extra }).success).toBe(false);
  }
  for (const payload of [
    { spaceId },
    { transactionId: id },
    { spaceId, inboxItemId: id, transactionId: id },
    { spaceId, syncRunId: id, importBatchId: id },
  ])
    expect(schema.safeParse(payload).success).toBe(false);
});

test("the daily Inbox sweep strips scheduler metadata before calling the handler", () => {
  expect(ROUTED_TASKS.has("inbox.no_match_sweep")).toBe(true);
  expect(
    TASK_PAYLOADS["inbox.no_match_sweep"].parse({
      timestamp: new Date("2026-10-20"),
      timezone: "UTC",
    }),
  ).toEqual({});
});

test("[control:B21-IDS] detection takes one posted source and no statement content", () => {
  const schema = TASK_PAYLOADS["ledger.detect_duplicates"];
  const spaceId = crypto.randomUUID();
  const id = crypto.randomUUID();
  for (const key of ["transactionId", "importBatchId", "syncRunId"]) {
    const payload = { spaceId, [key]: id };
    expect(schema.parse(payload)).toEqual(payload);
    expect(schema.safeParse({ ...payload, description: "AB" }).success).toBe(false);
  }
  for (const extra of [
    {},
    { transactionId: id, importBatchId: id },
    { transactionId: "AB" },
    { postedIds: [id] },
    { to: "EUR" },
  ]) {
    expect(schema.safeParse({ spaceId, ...extra }).success).toBe(false);
  }
});

test("[control:B20-IDS] detection accepts one source and reminder workers receive only a Space ID", () => {
  const spaceId = crypto.randomUUID();
  const transactionId = crypto.randomUUID();
  const run = TASK_PAYLOADS["recurring.detect"];
  for (const source of [
    { transactionId },
    { importBatchId: transactionId },
    { syncRunId: transactionId },
  ]) {
    const input = { spaceId, ...source };
    expect(run.parse(input)).toEqual(input);
    expect(run.safeParse({ ...input, amountMinor: 1 }).success).toBe(false);
  }
  expect(run.safeParse({ spaceId }).success).toBe(false);
  expect(run.safeParse({ spaceId, transactionId, syncRunId: transactionId }).success).toBe(false);
  const reminder = TASK_PAYLOADS["recurring.remind_space"];
  expect(reminder.parse({ spaceId })).toEqual({ spaceId });
  expect(reminder.safeParse({ spaceId, dueDate: "2026-10-28" }).success).toBe(false);
  expect(TASK_PAYLOADS["recurring.remind"].parse({ timestamp: new Date("2026-10-25") })).toEqual(
    {},
  );
});
