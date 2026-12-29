import { afterAll, describe, expect, expectTypeOf, test } from "bun:test";

import { type ProviderWebhookSender, providerWebhooksInPrivate as callbacks } from "@sumdoor/db";
import type { Db } from "@sumdoor/db/queries/db";
import { eq, inArray, sql } from "drizzle-orm";
import { ZodError } from "zod";

import {
  loginAs,
  openDatabase,
  OWNER_ID,
  spaceIdOf,
  userPrincipal,
} from "../../../__tests__/harness";
import { asService, rlsContextStatement } from "../../../api/roles";
import { resendCallbackByEmailId } from "../read-contracts";
import { providerCallbackKey, storeProviderCallback } from "../write-contracts";

const api = openDatabase();
const jobs = openDatabase(loginAs("sumdoor_jobs", "sumdoor_jobs"));
const maintenance = openDatabase(loginAs("postgres", "postgres"));
const keys = new Set<string>();

function delivery(
  emailId = crypto.randomUUID(),
  senderKey: string = crypto.randomUUID(),
  provider: ProviderWebhookSender = "resend",
) {
  keys.add(`${provider}:${senderKey}`);
  return {
    provider,
    eventType: "email.received",
    senderKey,
    subjectRef: "oldslug123",
    payload: { data: { email_id: emailId, message_id: senderKey } },
  };
}

afterAll(async () => {
  try {
    await maintenance.delete(callbacks).where(inArray(callbacks.idempotencyKey, [...keys]));
  } finally {
    await Promise.all([api.$client.end(), jobs.$client.end(), maintenance.$client.end()]);
  }
});

test("[control:CALLBACK-KEY] the prefix separates senders and preserves the full sender key", () => {
  expect(providerCallbackKey("resend", "one:two")).toBe("resend:one:two");
  expect(providerCallbackKey("plaid", "one:two")).toBe("plaid:one:two");
});

test("[control:CALLBACK-STORE] a repeat preserves the first verified body and writes nothing else", async () => {
  const input = delivery();
  const key = `resend:${input.senderKey}`;
  await asService(api, "read write", async (tx) => {
    expect(await storeProviderCallback(tx, input)).toBe("stored");
    expect(await storeProviderCallback(tx, { ...input, subjectRef: null, payload: {} })).toBe(
      "repeat",
    );
    const writes = await tx.execute(sql`
      select schemaname, relname, n_tup_ins::int as inserted, n_tup_upd::int as updated, n_tup_del::int as deleted
      from pg_stat_xact_user_tables where n_tup_ins + n_tup_upd + n_tup_del > 0`);
    expect([...writes]).toEqual([
      { schemaname: "private", relname: "provider_webhooks", inserted: 1, updated: 0, deleted: 0 },
    ]);
    const rows = await tx.select().from(callbacks).where(eq(callbacks.idempotencyKey, key));
    expect(rows).toEqual([
      {
        provider: "resend",
        idempotencyKey: key,
        subjectRef: input.subjectRef,
        eventType: "email.received",
        payload: input.payload,
        receivedAt: expect.any(String),
      },
    ]);
  });
});

test("[control:CALLBACK-RACE] two concurrent deliveries store exactly one row", async () => {
  const input = delivery();
  const send = () => asService(api, "read write", (tx) => storeProviderCallback(tx, input));
  const results = await Promise.all([send(), send()]);
  expect(results.sort()).toEqual(["repeat", "stored"]);
  const key = `resend:${input.senderKey}`;
  const rows = await maintenance.select().from(callbacks).where(eq(callbacks.idempotencyKey, key));
  expect(rows).toHaveLength(1);
});

test("[control:CALLBACK-ROLLBACK] the caller can roll back a successful insert", async () => {
  const input = delivery();
  const rollback = new Error("roll back");
  await expect(
    asService(api, "read write", async (tx) => {
      expect(await storeProviderCallback(tx, input)).toBe("stored");
      throw rollback;
    }),
  ).rejects.toBe(rollback);
  expect(
    await asService(api, "read only", (tx) =>
      resendCallbackByEmailId(tx, input.payload.data.email_id),
    ),
  ).toBeNull();
});

describe("[control:CALLBACK-VALIDATE] callback validation before SQL", () => {
  test("spaces in a sender key distinguish two deliveries", async () => {
    const input = delivery();
    const padded = delivery(input.payload.data.email_id, ` ${input.senderKey} `);
    await asService(api, "read write", async (tx) => {
      expect(await storeProviderCallback(tx, input)).toBe("stored");
      expect(await storeProviderCallback(tx, padded)).toBe("stored");
    });
  });

  test("only known senders are valid at compile time and runtime", async () => {
    expectTypeOf<
      Parameters<typeof storeProviderCallback>[1]["provider"]
    >().toEqualTypeOf<ProviderWebhookSender>();
    await expect(
      Reflect.apply(storeProviderCallback, undefined, [api, { ...delivery(), provider: "csv" }]),
    ).rejects.toBeInstanceOf(ZodError);
  });

  test.each([
    { senderKey: " \t" },
    { eventType: "\n" },
    { subjectRef: " \t" },
    { senderKey: "message\0id" },
    { eventType: "email\0received" },
    { subjectRef: "old\0slug" },
  ])("rejects blank text and NUL bytes in %p", async (invalid) => {
    await expect(storeProviderCallback(api, { ...delivery(), ...invalid })).rejects.toBeInstanceOf(
      ZodError,
    );
  });

  test.each([
    null,
    undefined,
    Number.NaN,
    Infinity,
    -Infinity,
    { a: Number.NaN },
    { data: [Infinity] },
  ])("rejects payload %p", async (payload) => {
    await expect(
      Reflect.apply(storeProviderCallback, undefined, [api, { ...delivery(), payload }]),
    ).rejects.toBeInstanceOf(ZodError);
  });
});

describe("[control:CALLBACK-READ] lookup by Resend email ID", () => {
  test("an email ID with a NUL byte returns null before SQL", async () => {
    expect(await resendCallbackByEmailId(api, "email\0id")).toBeNull();
  });

  const malformed = [
    { payload: "x", lookup: "x" },
    { payload: { data: ["x"] }, lookup: "x" },
    { payload: { data: { email_id: 12345 } }, lookup: "12345" },
    { payload: { data: { email_id: ["x"] } }, lookup: '["x"]' },
    { payload: { data: { email_id: { x: 1 } } }, lookup: '{"x": 1}' },
  ];

  test.each(malformed)("ignores a malformed callback %p", async ({ payload, lookup }) => {
    await asService(api, "read write", async (tx) => {
      expect(await storeProviderCallback(tx, { ...delivery(), payload })).toBe("stored");
      expect(await resendCallbackByEmailId(tx, lookup)).toBeNull();
    });
  });

  test("only Resend matches an email ID, even when senders share a key", async () => {
    const input = delivery();
    const emailId = input.payload.data.email_id;
    await asService(api, "read write", async (tx) => {
      for (const provider of ["plaid", "saltedge"] satisfies ProviderWebhookSender[]) {
        const other = delivery(emailId, input.senderKey, provider);
        expect(await storeProviderCallback(tx, { ...other, subjectRef: null })).toBe("stored");
      }
      expect(await resendCallbackByEmailId(tx, emailId)).toBeNull();
      expect(await storeProviderCallback(tx, input)).toBe("stored");
    });
    await asService(api, "read only", async (tx) => {
      expect(await resendCallbackByEmailId(tx, emailId)).toEqual({
        idempotencyKey: `resend:${input.senderKey}`,
        eventType: "email.received",
        subjectRef: input.subjectRef,
        payload: input.payload,
        receivedAt: expect.any(String),
      });
      expect(await resendCallbackByEmailId(tx, input.senderKey)).toBeNull();
      expect(await resendCallbackByEmailId(tx, " ")).toBeNull();
    });
  });
});

test("[control:CALLBACK-ORDER] distinct keys survive and the earliest receipt wins, then the lowest key", async () => {
  const emailId = crypto.randomUUID();
  const first = delivery(emailId, `b-${emailId}`);
  const second = delivery(emailId, `c-${emailId}`);
  const later = delivery(emailId, `a-${emailId}`);
  await asService(api, "read write", async (tx) => {
    expect(await storeProviderCallback(tx, second)).toBe("stored");
    expect(await storeProviderCallback(tx, first)).toBe("stored");
    const rows = await tx
      .select()
      .from(callbacks)
      .where(
        inArray(callbacks.idempotencyKey, [
          `resend:${first.senderKey}`,
          `resend:${second.senderKey}`,
        ]),
      );
    expect(rows).toHaveLength(2);
  });
  await asService(api, "read write", async (tx) => {
    expect(await storeProviderCallback(tx, later)).toBe("stored");
    const found = await resendCallbackByEmailId(tx, emailId);
    expect(found?.idempotencyKey).toBe(`resend:${first.senderKey}`);
  });
});

test("[control:CALLBACK-DENY] users and jobs cannot read or store a callback", async () => {
  const input = delivery();
  const principal = userPrincipal(OWNER_ID, await spaceIdOf(api, OWNER_ID));
  const denied = { cause: { code: "42501" } };
  for (const call of [
    (db: Db) => storeProviderCallback(db, input),
    (db: Db) => resendCallbackByEmailId(db, input.payload.data.email_id),
  ]) {
    await expect(
      api.transaction(async (tx) => {
        await tx.execute(rlsContextStatement(principal));
        return call(tx);
      }),
    ).rejects.toMatchObject(denied);
    await expect(jobs.transaction(async (tx) => call(tx))).rejects.toMatchObject(denied);
  }
});
