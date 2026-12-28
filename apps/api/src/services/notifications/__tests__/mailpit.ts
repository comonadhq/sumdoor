import { createDatabase } from "@sumdoor/db";
import { notificationDeliveries } from "@sumdoor/db/schema";
import { eq } from "drizzle-orm";
import { z } from "zod";

import { asService } from "../../../api/roles";
import { emit } from "../../emission";
import { createInlineExplicitContext, defaultConsoleJobLogger } from "../../jobs/context";
import { jobDispatcherOf } from "../../jobs/dispatcher-of";
import { dispatch } from "../jobs";

const [spaceId, jobId, keyId, clientId] = z
  .union([z.tuple([z.uuid(), z.uuid()]), z.tuple([z.uuid(), z.uuid(), z.uuid(), z.uuid()])])
  .parse(process.argv.slice(2));
const dbUrl = new URL(process.env.DATABASE_URL ?? "");
const smtp = new URL(process.env.SMTP_URL ?? "");
if (
  process.env.RESEND_API_KEY ||
  dbUrl.hostname !== "127.0.0.1" ||
  smtp.hostname !== dbUrl.hostname ||
  Number(smtp.port) !== Number(dbUrl.port) + 3
)
  throw new Error("Expected lane Mailpit");
const db = createDatabase(dbUrl.href);
const jobs = jobDispatcherOf(db);
try {
  const ids = await asService(db, "read write", async (tx) => {
    const envelope = { actorKind: "system", spaceId, door: "job", correlationId: jobId } as const;
    await emit(tx, envelope, [
      { event: "export.completed", keyParts: [jobId], payload: { jobId, kind: "transactions" } },
    ]);
    if (keyId && clientId)
      await emit(tx, envelope, [
        {
          event: "api_key.created",
          keyParts: [keyId, "api_key.created"],
          payload: { keyId, scopes: [], disabledTools: [] },
        },
        {
          event: "oauth.client_authorised",
          keyParts: [clientId, "oauth.client_authorised"],
          payload: { clientId, scopes: [] },
        },
      ]);
    const rows = await tx
      .select({ id: notificationDeliveries.id })
      .from(notificationDeliveries)
      .where(eq(notificationDeliveries.spaceId, spaceId));
    return new Set(rows.map((row) => row.id));
  });
  const ctx = createInlineExplicitContext({
    database: db,
    correlationId: crypto.randomUUID(),
    signal: new AbortController().signal,
    log: defaultConsoleJobLogger(),
    triggerTask: jobs.dispatchNow,
    callApi: async () => {
      throw new Error("The parent must dispatch children");
    },
    triggerChildrenAndWait: (children) =>
      jobs.triggerChildrenAndWait(children.filter((child) => ids.has(child.entityId))),
  });
  await dispatch({}, ctx);
} finally {
  await db.$client.end();
}
