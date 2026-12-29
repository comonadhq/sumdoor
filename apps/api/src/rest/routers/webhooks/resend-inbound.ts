import type { Database } from "@sumdoor/db";
import { Hono } from "hono";
import type { Logger } from "pino";

import { asService } from "../../../api/roles";
import { spaceForInboxSlug } from "../../../services/access/read-contracts";
import { storeProviderCallback } from "../../../services/connections/write-contracts";
import { inboundKeys } from "../../../services/inbox/env";
import { parseInbound, storeInbound, verifySvix } from "../../../services/inbox/inbound";

// Source: DS-370 bounds the signed metadata, independently of message and file sizes.
export const MAX_CALLBACK_BYTES = 256 * 1024;

const status = {
  configuration: 503,
  missing_key: 503,
  storage: 503,
  dispatch: 503,
  invalid_body: 200,
  signature: 200,
  media_type: 200,
  invalid: 200,
  unknown: 200,
  repeat: 200,
  blocked: 200,
  stored: 200,
} as const;

async function readCallback(request: Request) {
  if (Number(request.headers.get("content-length")) > MAX_CALLBACK_BYTES) return null;
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array();
  const bytes = new Uint8Array(MAX_CALLBACK_BYTES);
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return bytes.subarray(0, size);
      if (size + value.byteLength > MAX_CALLBACK_BYTES) {
        await reader.cancel();
        return null;
      }
      bytes.set(value, size);
      size += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
}

export function resendInbound(
  database: Database,
  secret: string | undefined,
  logger: Logger,
  dispatch: (emailId: string) => Promise<unknown>,
) {
  const keys = inboundKeys(secret);
  if (!keys.length) logger.error({ sender: "resend", reason: "configuration" });
  const bindings = { spaceForInboxSlug, storeProviderCallback };
  return new Hono().post("/webhook/resend-inbound", async (c) => {
    function reply(reason: keyof typeof status) {
      logger.info({ sender: "resend", reason });
      return c.body(null, status[reason]);
    }
    if (!keys.length) return reply("configuration");
    const request = c.req.raw;
    const raw = await readCallback(request).catch(() => null);
    if (!raw) return reply("invalid_body");
    if (!verifySvix(request.headers, raw, keys, Math.floor(Date.now() / 1000))) {
      return reply("signature");
    }
    const type = request.headers.get("content-type")?.split(";", 1)[0]?.trim();
    if (!type || !/^application\/(?:[\w.+-]+\+)?json$/i.test(type)) return reply("media_type");
    const event = parseInbound(raw);
    if (event.kind !== "received") return reply(event.kind);
    try {
      const result = await asService(database, "read write", (tx) =>
        storeInbound(tx, event, bindings),
      );
      if (result === "stored") {
        try {
          await dispatch(event.payload.data.email_id);
        } catch {
          return reply("dispatch");
        }
      }
      return reply(result);
    } catch {
      return reply("storage");
    }
  });
}
