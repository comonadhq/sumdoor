import { createHmac, timingSafeEqual } from "node:crypto";

import { notificationSettings as cells } from "@sumdoor/db/schema";
import { NOTIFICATION_DEFINITIONS, requireDefinition } from "@sumdoor/notifications/registry";
import { and, eq } from "drizzle-orm";
import { z } from "zod";

import type { Transaction } from "../../trpc/context";
import { lockSpaceForNotificationChange } from "../access/read-contracts";
import { emit } from "./events";

const payloadSchema = z.strictObject({
  v: z.int().positive(),
  spaceId: z.uuid(),
  types: z.array(z.string()).nonempty(),
});
type Subscription = z.infer<typeof payloadSchema>;

function keys(secret: string) {
  return secret.split(",").map((entry) => {
    const part = entry.trim();
    const versioned = /^(-?\d+):(.*)$/.exec(part);
    return { v: Number(versioned?.[1] ?? 1), key: versioned?.[2] ?? part };
  });
}

function signature(key: string, encoded: string) {
  return createHmac("sha256", key).update(encoded).digest("base64url");
}

export function signSubscription(secret: string, spaceId: string, types: readonly string[]) {
  const current = keys(secret)[0];
  if (!current?.key.trim()) throw new Error("Missing email link key");
  const payload = payloadSchema.parse({ v: current.v, spaceId, types: [...new Set(types)].sort() });
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${encoded}.${signature(current.key, encoded)}`;
}

export function canUnsubscribe(type: string) {
  const row = NOTIFICATION_DEFINITIONS.get(type);
  return row?.class === "service" && row.email !== "never";
}

export function verifySubscription(secret: string | undefined, token: string) {
  if (!secret?.trim()) return null;
  const [, encoded, mac] = /^([\w-]+)\.([\w-]{43})$/.exec(token) ?? [];
  if (!encoded || !mac) return null;
  const verified = keys(secret).find(
    ({ v, key }) =>
      v >= 1 &&
      key.trim() &&
      timingSafeEqual(Buffer.from(mac), Buffer.from(signature(key, encoded))),
  );
  if (!verified) return null;
  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  const result = payloadSchema.safeParse(payload);
  if (!result.success || result.data.v !== verified.v) return null;
  if (!result.data.types.every(canUnsubscribe)) return null;
  return result.data;
}

export type EmailAction = "unsubscribe" | "undo";

export async function applyEmailAction(
  db: Transaction,
  { spaceId, types }: Subscription,
  action: EmailAction,
) {
  if (!(await lockSpaceForNotificationChange(db, spaceId))) return;
  const correlationId = crypto.randomUUID();
  const channel = "email";
  for (const type of types) {
    const changed =
      action === "undo"
        ? await db
            .delete(cells)
            .where(
              and(
                eq(cells.spaceId, spaceId),
                eq(cells.type, type),
                eq(cells.channel, channel),
                eq(cells.enabled, false),
              ),
            )
            .returning({ type: cells.type })
        : await db
            .insert(cells)
            .values({ spaceId, type, channel, enabled: false })
            .onConflictDoUpdate({
              target: [cells.spaceId, cells.type, cells.channel],
              set: { enabled: false },
              setWhere: eq(cells.enabled, true),
            })
            .returning({ type: cells.type });
    if (!changed.length) continue;
    const enabled = action === "undo" && requireDefinition(type).email === "on";
    await emit(db, { actorKind: "system", spaceId, door: "email", correlationId }, [
      {
        event: "notification.settings_changed",
        keyParts: [type, channel],
        payload: { type, channel, enabled },
        undo: null,
      },
    ]);
  }
}
