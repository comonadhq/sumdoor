import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";

import { inboxItems } from "@sumdoor/db/schema";
import { eq } from "drizzle-orm";

import {
  type MintedUser,
  mintUser,
  openDatabase,
  spaceIdOf,
  userPrincipal,
} from "../../../__tests__/harness";
import { asService } from "../../../api/roles";
import type { Transaction } from "../../../trpc/context";
import { currentInboxAddress } from "../../access/read-contracts";
import { storeProviderCallback } from "../../connections/write-contracts";
import { createJobDispatcher } from "../../jobs/dispatch";
import { ingest } from "../ingest";
import { type Files, originalPath, saveOriginal, type Vault } from "../upload";

const db = openDatabase();
let user: MintedUser, spaceId: string;
beforeAll(async () => {
  user = await mintUser("save-" + crypto.randomUUID() + "@sumdoor.localhost");
  spaceId = await spaceIdOf(db, user.id);
});
afterAll(async () => {
  await user?.drop();
  await db.$client.end();
});
const transact = <R>(work: (db: Transaction) => Promise<R>) => asService(db, "read write", work);

async function withDelivery(run: (tx: Transaction, emailId: string) => Promise<void>) {
  const done = new Error("discard test delivery");
  await expect(
    transact(async (tx) => {
      const address = await currentInboxAddress(tx, spaceId);
      if (!address) throw new Error("missing address");
      const emailId = crypto.randomUUID();
      await storeProviderCallback(tx, {
        provider: "resend",
        subjectRef: address.inboxSlug,
        eventType: "email.received",
        senderKey: emailId,
        payload: {
          type: "email.received",
          data: {
            email_id: emailId,
            message_id: emailId,
            from: "mail@example.test",
            to: [address.inboxSlug + "@inbox.sumdoor.com"],
          },
        },
      });
      await run(tx, emailId);
      throw done;
    }),
  ).rejects.toBe(done);
}

test("ingest checks the plain text byte bound again before storage", async () => {
  await withDelivery(async (tx, emailId) => {
    const stored: string[] = [];
    const files: Files = {
      maxBytes: 1000,
      check: async () => null,
      vault: {
        read: async () => null,
        store: async (path) => {
          stored.push(path);
        },
        remove: async () => {},
      },
    };
    await expect(
      ingest(
        (work) => tx.transaction(work),
        { emailId },
        {
          key: "synthetic",
          request: async (url) => {
            if (url.endsWith(emailId)) return Response.json({ id: emailId, text: "££" });
            files.maxBytes = 3;
            return Response.json({ data: [] });
          },
        },
        files,
      ),
    ).rejects.toThrow("Invalid document");
    expect(stored).toEqual([]);
  });
});

test("a failed Vault cleanup preserves the original ingest error", async () => {
  await withDelivery(async (tx, emailId) => {
    const failure = new Error("commit failed");
    let failCommit = false;
    const log = spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(
        ingest(
          (work) =>
            tx.transaction(async (fresh) => {
              const result = await work(fresh);
              if (failCommit) {
                failCommit = false;
                throw failure;
              }
              return result;
            }),
          { emailId },
          {
            key: "synthetic",
            request: async (url) =>
              Response.json(
                url.endsWith(emailId) ? { id: emailId, text: "receipt" } : { data: [] },
              ),
          },
          {
            maxBytes: 1000,
            check: async () => null,
            vault: {
              read: async () => null,
              store: async () => {
                failCommit = true;
              },
              remove: async () => {
                throw new Error("private cleanup detail");
              },
            },
          },
        ),
      ).rejects.toBe(failure);
      expect(log.mock.calls).toEqual([
        [JSON.stringify({ level: "error", event: "inbox_ingest_rollback_failed", emailId })],
      ]);
    } finally {
      log.mockRestore();
    }
  });
});

test("[control:INGEST-ROLLBACK] compensate a failed write and preserve a concurrent winner", async () => {
  const stored = new Map<string, Buffer>();
  const file = { bytes: Buffer.from("safe text"), mediaType: "text/plain", ext: "txt" };
  const vault: Vault = {
    read: async (key) => stored.get(key) ?? null,
    store: async (key, file) => {
      if (stored.has(key)) throw new Error("overwrite");
      stored.set(key, file.bytes);
    },
    remove: async (key) => {
      stored.delete(key);
    },
  };
  const origin = { source: "upload", principal: userPrincipal(user.id, spaceId, "aal1") } as const;
  const count = async () =>
    transact(
      async (tx) =>
        (await tx.select().from(inboxItems).where(eq(inboxItems.spaceId, spaceId))).length,
    );
  await expect(
    transact((tx) =>
      saveOriginal(
        tx,
        spaceId,
        {
          ...vault,
          store: async () => {
            throw new Error("offline");
          },
        },
        file,
        origin,
        () => {},
      ),
    ),
  ).rejects.toThrow("offline");
  expect(await count()).toBe(0);
  for (const raced of [false, true]) {
    const undo: Array<(db: Transaction) => Promise<void>> = [];
    await expect(
      transact(async (tx) => {
        await saveOriginal(tx, spaceId, vault, file, origin, (work) => undo.push(work));
        throw new Error("rollback");
      }),
    ).rejects.toThrow("rollback");
    expect(await count()).toBe(0);
    expect(stored.size).toBe(1);
    if (raced) await transact((tx) => saveOriginal(tx, spaceId, vault, file, origin, () => {}));
    expect(undo).toHaveLength(1);
    for (const cleanup of undo) await transact(cleanup);
    expect(stored.size).toBe(raced ? 1 : 0);
    expect(await count()).toBe(stored.size);
  }
});

test("[control:INGEST-JOB] inline and routed runs use the same IDs and production requires a dispatcher", async () => {
  const calls: unknown[] = [];
  const inline = createJobDispatcher({
    database: db,
    env: {},
    callApi: async (procedure, payload) => {
      calls.push([procedure, payload]);
      return payload;
    },
  });
  const routed = createJobDispatcher({
    database: db,
    env: { NODE_ENV: "production", TRIGGER_SECRET_KEY: "synthetic" },
    triggerSender: async (id, payload) => {
      calls.push([id, payload]);
      return { mode: "trigger", runId: "synthetic-run", taskId: id };
    },
  });
  const unavailable = createJobDispatcher({ database: db, env: { NODE_ENV: "production" } });
  for (const input of [
    { emailId: crypto.randomUUID() },
    { spaceId, inboxItemId: crypto.randomUUID() },
  ]) {
    await inline.dispatchNow("inbox.ingest", input);
    await routed.dispatchNow("inbox.ingest", input);
    expect(calls.splice(0)).toEqual([
      ["inbox.ingestEmail", input],
      ["inbox.ingest", input],
    ]);
    await expect(unavailable.dispatchNow("inbox.ingest", input)).rejects.toThrow();
  }
});

test("[control:INGEST-PATH] the first path follows checked bytes within one lowercase Space", () => {
  const file = { bytes: Buffer.from("abc"), mediaType: "text/plain", ext: "txt" };
  const path = originalPath(spaceId.toUpperCase(), file);
  expect(path).toBe(
    spaceId + "/inbox/ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad.txt",
  );
  expect(originalPath(spaceId, { ...file, bytes: Buffer.from("abc") })).toBe(path);
  expect(originalPath(crypto.randomUUID(), file)).not.toBe(path);
  expect(originalPath(spaceId, { ...file, bytes: Buffer.from("abcd") })).not.toBe(path);
});
