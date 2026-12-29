import { createHmac, timingSafeEqual } from "node:crypto";

import type { Db } from "@sumdoor/db/queries/db";
import { hasSenderBlock } from "@sumdoor/db/queries/inbox";
import { z } from "zod";

// Source: DS-370 and docs/DEPLOYMENT.md §6.
const TOLERANCE_SECONDS = 300;

export function verifySvix(
  headers: Headers,
  body: Uint8Array,
  keys: readonly Buffer[],
  nowSeconds: number,
) {
  const id = headers.get("svix-id");
  const timestamp = headers.get("svix-timestamp");
  const signatures = headers.get("svix-signature");
  if (!id || !timestamp || !signatures || !/^\d+$/.test(timestamp)) return false;
  if (Math.abs(nowSeconds - Number(timestamp)) > TOLERANCE_SECONDS) return false;
  const candidates = signatures.split(" ").filter((value) => value.startsWith("v1,"));
  return keys.some((key) => {
    const mac = createHmac("sha256", key)
      .update(`${id}.${timestamp}.`)
      .update(body)
      .digest("base64");
    const expected = Buffer.from(`v1,${mac}`);
    return candidates.some((value) => {
      const actual = Buffer.from(value);
      return actual.length === expected.length && timingSafeEqual(actual, expected);
    });
  });
}

const email = z.email();
const senderKey = z
  .string()
  .regex(/\S/)
  .refine((value) => !value.includes("\0"));
const attachment = z.object({
  id: z.string(),
  filename: z.string().nullish(),
  content_type: z.string().nullish(),
  content_disposition: z.string().nullish(),
  content_id: z.string().nullish(),
});
const received = z.object({
  type: z.literal("email.received"),
  created_at: z.string().optional(),
  data: z.object({
    email_id: z.uuid(),
    created_at: z.string().optional(),
    message_id: z.unknown().optional(),
    from: z.string(),
    to: z.array(z.string()).nullish(),
    cc: z.array(z.string()).nullish(),
    bcc: z.array(z.string()).nullish(),
    received_for: z.array(z.string()).nullish(),
    subject: z.string().nullish(),
    attachments: z.array(attachment).nullish(),
  }),
});
type Metadata = z.infer<typeof received>;

const angleMailbox = /^(?:"(?:[^"\\\r\n]|\\[^\r\n])*"[ \t]*|[^"<>@\r\n]*)<([^<>\r\n]+)>$/;
const emptyGroup = /^[^<>\r\n@]+:\s*;$/;

function mailbox(value: string) {
  const trimmed = value.trim();
  const address = angleMailbox.exec(trimmed)?.[1]?.trim() ?? trimmed;
  return email.safeParse(address).data;
}

function recipient(data: Metadata["data"]) {
  const slugs = new Set<string>();
  for (const group of [data.to, data.cc, data.bcc, data.received_for]) {
    for (const value of group ?? []) {
      if (emptyGroup.test(value.trim())) continue;
      const address = mailbox(value);
      if (!address) return null;
      const [local, domain] = address.toLowerCase().split("@");
      if (local && domain === "inbox.sumdoor.com") slugs.add(local);
    }
    if (slugs.size > 1) return null;
  }
  if (slugs.size !== 1) return null;
  const [slug] = slugs;
  return slug;
}

export function parseInbound(raw: Uint8Array) {
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
  } catch {
    return { kind: "invalid" } as const;
  }
  return parseStoredDelivery(json);
}

export function parseStoredDelivery(json: unknown) {
  const parsed = received.safeParse(json);
  if (!parsed.success) return { kind: "invalid" } as const;
  const { data } = parsed.data;
  const sender = mailbox(data.from);
  const slug = recipient(data);
  if (!sender || !slug) return { kind: "invalid" } as const;
  const key = senderKey.safeParse(data.message_id);
  if (!key.success) return { kind: "missing_key" } as const;
  const payload = { ...parsed.data, data: { ...data, message_id: key.data } };
  return { kind: "received", payload, sender, slug } as const;
}

type Delivery = Extract<ReturnType<typeof parseInbound>, { kind: "received" }>;

interface Bindings {
  spaceForInboxSlug(db: Db, slug: string): Promise<{ spaceId: string; inboxSlug: string } | null>;
  storeProviderCallback(
    db: Db,
    input: {
      provider: "resend";
      eventType: "email.received";
      subjectRef: string;
      senderKey: string;
      payload: Delivery["payload"];
    },
  ): Promise<"stored" | "repeat">;
}

export async function storeInbound(db: Db, delivery: Delivery, bindings: Bindings) {
  const { sender, slug, payload } = delivery;
  const space = await bindings.spaceForInboxSlug(db, slug);
  if (!space) return "unknown";
  const result = await bindings.storeProviderCallback(db, {
    provider: "resend",
    eventType: payload.type,
    subjectRef: space.inboxSlug,
    senderKey: payload.data.message_id,
    payload,
  });
  if (result === "repeat") return "repeat";
  return (await senderBlocked(db, space.spaceId, sender)) ? "blocked" : "stored";
}

export async function senderBlocked(db: Db, spaceId: string, sender: string) {
  const domain = sender.slice(sender.lastIndexOf("@"));
  return (await hasSenderBlock(db, spaceId, sender)) || (await hasSenderBlock(db, spaceId, domain));
}
