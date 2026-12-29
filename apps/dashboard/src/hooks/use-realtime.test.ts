import { describe, expect, test } from "bun:test";

import { parseSpaceBroadcastEvent, spaceChannelTopic } from "@sumdoor/supabase/realtime";

describe("realtime broadcast event parsing [control:realtime-broadcast]", () => {
  test("an Activity needs only the operation and row key", () => {
    expect(
      parseSpaceBroadcastEvent({
        payload: { table: "activities", operation: "INSERT", id: "row" },
      }),
    ).toEqual({ table: "activities", op: "INSERT", id: "row" });
  });
  test("formats the private per-Space channel topic", () => {
    expect(spaceChannelTopic("00000000-0000-4000-8000-000000000001")).toBe(
      "space:00000000-0000-4000-8000-000000000001",
    );
  });

  test("parses Supabase realtime.broadcast_changes envelope for spaces UPDATE and prefers record.id over envelope message id", () => {
    const parsed = parseSpaceBroadcastEvent({
      event: "UPDATE",
      payload: {
        id: "envelope-msg-uuid",
        table: "spaces",
        schema: "public",
        operation: "UPDATE",
        record: { id: "space-1", base_currency: "EUR" },
        old_record: { id: "space-1", base_currency: "GBP" },
      },
    });
    expect(parsed).toEqual({
      table: "spaces",
      op: "UPDATE",
      id: "space-1",
      record: { id: "space-1", base_currency: "EUR" },
    });
  });

  test("parses compact broadcast payloads and DELETE old_record fallback", () => {
    expect(
      parseSpaceBroadcastEvent({
        table: "sync_runs",
        op: "INSERT",
        id: "run-42",
      }),
    ).toEqual({
      table: "sync_runs",
      op: "INSERT",
      id: "run-42",
    });

    expect(
      parseSpaceBroadcastEvent({
        payload: {
          table: "spaces",
          operation: "DELETE",
          record: null,
          old_record: { id: "space-9" },
        },
      }),
    ).toEqual({
      table: "spaces",
      op: "DELETE",
      id: "space-9",
      record: { id: "space-9" },
    });
  });

  test("rejects unknown tables, unknown ops, and payloads without a row id", () => {
    expect(parseSpaceBroadcastEvent({ table: "unknown_table", op: "UPDATE", id: "1" })).toBeNull();
    expect(parseSpaceBroadcastEvent({ table: "spaces", op: "UPSERT", id: "1" })).toBeNull();
    expect(
      parseSpaceBroadcastEvent({
        table: "spaces",
        operation: "UPDATE",
        record: {},
      }),
    ).toBeNull();
    expect(parseSpaceBroadcastEvent(null)).toBeNull();
  });
});

test("[control:B18-REFRESH] accept only a Merchant ID and a boolean lift on the takedown event", () => {
  const merchantId = crypto.randomUUID();
  const event = "merchant.taken_down";
  for (const lifted of [false, true]) {
    const payload = { merchantId, lifted };
    expect(parseSpaceBroadcastEvent({ event, payload: { ...payload, id: "message" } })).toEqual({
      table: "merchants",
      op: "UPDATE",
      id: merchantId,
      record: payload,
    });
  }
  expect(parseSpaceBroadcastEvent({ event, payload: { merchantId, lifted: "false" } })).toBeNull();
  expect(
    parseSpaceBroadcastEvent({ event: "other", payload: { merchantId, lifted: true } }),
  ).toBeNull();
});
