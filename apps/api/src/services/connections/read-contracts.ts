import { providerWebhooksInPrivate as providerWebhooks } from "@sumdoor/db";
import type { Db } from "@sumdoor/db/queries/db";
import { and, asc, eq, sql } from "drizzle-orm";

export async function resendCallbackByEmailId(db: Db, emailId: string) {
  if (!emailId.trim() || emailId.includes("\0")) return null;
  const { idempotencyKey, eventType, subjectRef, payload, receivedAt } = providerWebhooks;
  const [callback] = await db
    .select({ idempotencyKey, eventType, subjectRef, payload, receivedAt })
    .from(providerWebhooks)
    .where(
      and(
        eq(providerWebhooks.provider, "resend"),
        sql`${payload}->'data'->'email_id' = to_jsonb(${emailId}::text)`,
      ),
    )
    .orderBy(asc(receivedAt), asc(idempotencyKey))
    .limit(1);
  return callback ?? null;
}
