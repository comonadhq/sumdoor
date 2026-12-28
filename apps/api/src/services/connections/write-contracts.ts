import {
  PROVIDER_WEBHOOK_SENDERS,
  type ProviderWebhookSender,
  providerWebhooksInPrivate as providerWebhooks,
} from "@sumdoor/db";
import type { Db } from "@sumdoor/db/queries/db";
import { z } from "zod";

const callbackText = z
  .string()
  .regex(/\S/)
  .refine((value) => !value.includes("\0"));

const callback = z.object({
  provider: z.enum(PROVIDER_WEBHOOK_SENDERS),
  eventType: callbackText,
  subjectRef: callbackText.nullable(),
  payload: z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.array(z.json()),
    z.record(z.string(), z.json()),
  ]),
  senderKey: callbackText,
});

export function providerCallbackKey(provider: ProviderWebhookSender, senderKey: string): string {
  return `${provider}:${senderKey}`;
}

export async function storeProviderCallback(
  db: Db,
  input: z.input<typeof callback>,
): Promise<"stored" | "repeat"> {
  const { provider, senderKey, ...body } = callback.parse(input);
  const [inserted] = await db
    .insert(providerWebhooks)
    .values({ provider, ...body, idempotencyKey: providerCallbackKey(provider, senderKey) })
    .onConflictDoNothing({ target: providerWebhooks.idempotencyKey })
    .returning({ idempotencyKey: providerWebhooks.idempotencyKey });
  return inserted ? "stored" : "repeat";
}
