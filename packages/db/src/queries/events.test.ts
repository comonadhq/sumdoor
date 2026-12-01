import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import * as dbRoot from "../index";
import {
  buildTransactionUpdatedEvent,
  type DomainEvent,
  EventsJoinError,
  joinTransactionUpdatedEvents,
} from "./events";

const REPO_ROOT = resolve(import.meta.dir, "../../../..");
const API_SRC_DIR = join(REPO_ROOT, "apps/api/src");
const EVENTS_QUERY_FILE = join(import.meta.dir, "events.ts");

describe("packages/db/src/queries/events.ts", () => {
  test("joins column and tag updates for one Transaction into one event whose undo holds both", () => {
    const txnId = "11111111-1111-4111-8111-111111111111";
    const tagId = "22222222-2222-4222-8222-222222222222";

    const columnEvent = buildTransactionUpdatedEvent({
      transactionId: txnId,
      diff: [
        { field: "notes", old: "before", new: "after" },
        { field: "locked_fields", old: [], new: ["notes"] },
      ],
      lockedFields: ["notes"],
      undo: {
        transactionId: txnId,
        columns: {
          before: { notes: "before", locked_fields: [] },
          after: { notes: "after", locked_fields: ["notes"] },
        },
      },
    });

    const tagEvent = buildTransactionUpdatedEvent({
      transactionId: txnId,
      diff: [{ field: "tags", old: [], new: [tagId] }],
      lockedFields: ["notes"],
      undo: {
        transactionId: txnId,
        tags: { op: "detach", tagIds: [tagId] },
      },
    });

    const joined = joinTransactionUpdatedEvents([columnEvent, tagEvent]);
    expect(joined).toEqual([
      {
        event: "transaction.updated",
        keyParts: [txnId],
        payload: {
          transactionId: txnId,
          diff: [
            { field: "notes", old: "before", new: "after" },
            { field: "locked_fields", old: [], new: ["notes"] },
            { field: "tags", old: [], new: [tagId] },
          ],
          lockedFields: ["notes"],
        },
        undo: {
          op: "transaction.revert",
          transactionId: txnId,
          columns: {
            before: { notes: "before", locked_fields: [] },
            after: { notes: "after", locked_fields: ["notes"] },
          },
          tags: { op: "detach", tagIds: [tagId] },
        },
      },
    ]);
  });

  test("joins column, split, attachment, and tag updates while preserving first old and last new values", () => {
    const txnId = "11111111-1111-4111-8111-111111111111";
    const splitBefore = {
      id: "aaaa1111-1111-4111-8111-111111111111",
      amountMinor: -500,
      currency: "GBP",
      categoryId: null,
      flowType: "uncategorised",
      note: "old split",
    };
    const splitAfter = {
      id: "bbbb1111-1111-4111-8111-111111111111",
      amountMinor: -500,
      currency: "GBP",
      categoryId: null,
      flowType: "discretionary_irregular",
      note: "new split",
    };
    const attA = {
      id: "cccc1111-1111-4111-8111-111111111111",
      path: "space/attachments/a.pdf",
      kind: "receipt",
    };
    const attB = {
      id: "dddd1111-1111-4111-8111-111111111111",
      path: "space/attachments/b.pdf",
      kind: "invoice",
    };

    const events: readonly DomainEvent[] = [
      buildTransactionUpdatedEvent({
        transactionId: txnId,
        diff: [
          { field: "notes", old: "v1", new: "v2" },
          { field: "locked_fields", old: [], new: ["notes"] },
        ],
        lockedFields: ["notes"],
        undo: {
          transactionId: txnId,
          columns: {
            before: { notes: "v1", locked_fields: [] },
            after: { notes: "v2", locked_fields: ["notes"] },
          },
        },
        groupId: "cmd-group-1",
      }),
      buildTransactionUpdatedEvent({
        transactionId: txnId,
        diff: [
          { field: "notes", old: "v2", new: "v3" },
          { field: "display_name", old: null, new: "Cafe" },
          { field: "locked_fields", old: ["notes"], new: ["notes", "display_name"] },
        ],
        lockedFields: ["notes", "display_name"],
        undo: {
          transactionId: txnId,
          columns: {
            before: { notes: "v2", display_name: null, locked_fields: ["notes"] },
            after: {
              notes: "v3",
              display_name: "Cafe",
              locked_fields: ["notes", "display_name"],
            },
          },
        },
      }),
      buildTransactionUpdatedEvent({
        transactionId: txnId,
        diff: [{ field: "splits", old: [splitBefore], new: [splitAfter] }],
        lockedFields: ["notes", "display_name"],
        undo: {
          transactionId: txnId,
          splits: { before: [splitBefore], after: [splitAfter] },
        },
      }),
      buildTransactionUpdatedEvent({
        transactionId: txnId,
        diff: [{ field: "attachments", old: null, new: attA }],
        lockedFields: ["notes", "display_name"],
        undo: {
          transactionId: txnId,
          attachments: { remove: [attA] },
        },
      }),
      buildTransactionUpdatedEvent({
        transactionId: txnId,
        diff: [{ field: "attachments", old: null, new: attB }],
        lockedFields: ["notes", "display_name"],
        undo: {
          transactionId: txnId,
          attachments: { remove: [attB] },
        },
      }),
    ];

    const joined = joinTransactionUpdatedEvents(events);
    expect(joined).toEqual([
      {
        event: "transaction.updated",
        keyParts: [txnId],
        payload: {
          transactionId: txnId,
          diff: [
            { field: "notes", old: "v1", new: "v3" },
            { field: "locked_fields", old: [], new: ["notes", "display_name"] },
            { field: "display_name", old: null, new: "Cafe" },
            { field: "splits", old: [splitBefore], new: [splitAfter] },
            { field: "attachments", old: null, new: attA },
            { field: "attachments", old: null, new: attB },
          ],
          lockedFields: ["notes", "display_name"],
        },
        undo: {
          op: "transaction.revert",
          transactionId: txnId,
          columns: {
            before: { notes: "v1", display_name: null, locked_fields: [] },
            after: {
              notes: "v3",
              display_name: "Cafe",
              locked_fields: ["notes", "display_name"],
            },
          },
          splits: { before: [splitBefore], after: [splitAfter] },
          attachments: { remove: [attA, attB] },
        },
        groupId: "cmd-group-1",
      },
    ]);
  });

  test("unions disjoint tag ops, collapses mixed tag ops to set, and collapses undo to null when any part is irreversible", () => {
    const txnId = "11111111-1111-4111-8111-111111111111";

    const disjointDetach = joinTransactionUpdatedEvents([
      buildTransactionUpdatedEvent({
        transactionId: txnId,
        diff: [{ field: "tags", old: [], new: ["t-b"] }],
        lockedFields: [],
        undo: { transactionId: txnId, tags: { op: "detach", tagIds: ["t-b"] } },
      }),
      buildTransactionUpdatedEvent({
        transactionId: txnId,
        diff: [{ field: "tags", old: ["t-b"], new: ["t-a", "t-b"] }],
        lockedFields: [],
        undo: { transactionId: txnId, tags: { op: "detach", tagIds: ["t-a"] } },
      }),
    ]);
    expect(disjointDetach[0]?.undo).toEqual({
      op: "transaction.revert",
      transactionId: txnId,
      tags: { op: "detach", tagIds: ["t-a", "t-b"] },
    });

    const mixedTags = joinTransactionUpdatedEvents([
      buildTransactionUpdatedEvent({
        transactionId: txnId,
        diff: [{ field: "tags", old: ["t-1"], new: ["t-1", "t-2"] }],
        lockedFields: [],
        undo: { transactionId: txnId, tags: { op: "detach", tagIds: ["t-2"] } },
      }),
      buildTransactionUpdatedEvent({
        transactionId: txnId,
        diff: [{ field: "tags", old: ["t-1", "t-2"], new: ["t-2"] }],
        lockedFields: [],
        undo: { transactionId: txnId, tags: { op: "attach", tagIds: ["t-1"] } },
      }),
    ]);
    expect(mixedTags[0]?.undo).toEqual({
      op: "transaction.revert",
      transactionId: txnId,
      tags: { op: "set", before: ["t-1"], after: ["t-2"] },
    });

    const withIrreversible = joinTransactionUpdatedEvents([
      buildTransactionUpdatedEvent({
        transactionId: txnId,
        diff: [{ field: "notes", old: null, new: "kept" }],
        lockedFields: ["notes"],
        undo: {
          transactionId: txnId,
          columns: {
            before: { notes: null, locked_fields: [] },
            after: { notes: "kept", locked_fields: ["notes"] },
          },
        },
      }),
      buildTransactionUpdatedEvent({
        transactionId: txnId,
        diff: [
          {
            field: "attachments",
            old: { id: "att-1", path: "s/a.pdf", kind: "receipt" },
            new: null,
          },
        ],
        lockedFields: ["notes"],
        undo: null,
      }),
    ]);
    expect(withIrreversible).toHaveLength(1);
    expect(withIrreversible[0]?.undo).toBeNull();
    expect(withIrreversible[0]?.payload.diff).toEqual([
      { field: "notes", old: null, new: "kept" },
      {
        field: "attachments",
        old: { id: "att-1", path: "s/a.pdf", kind: "receipt" },
        new: null,
      },
    ]);
  });

  test("preserves non-transaction.updated events in order and keeps distinct Transactions separate", () => {
    const txnA = "11111111-1111-4111-8111-111111111111";
    const txnB = "22222222-2222-4222-8222-222222222222";
    const tagCreated: DomainEvent = {
      event: "tag.created",
      keyParts: ["tag-1"],
      payload: { tagId: "tag-1" },
      undo: null,
    };

    const result = joinTransactionUpdatedEvents([
      tagCreated,
      buildTransactionUpdatedEvent({
        transactionId: txnA,
        diff: [{ field: "notes", old: null, new: "A" }],
        lockedFields: ["notes"],
        undo: {
          transactionId: txnA,
          columns: {
            before: { notes: null, locked_fields: [] },
            after: { notes: "A", locked_fields: ["notes"] },
          },
        },
      }),
      buildTransactionUpdatedEvent({
        transactionId: txnB,
        diff: [{ field: "notes", old: null, new: "B" }],
        lockedFields: ["notes"],
        undo: {
          transactionId: txnB,
          columns: {
            before: { notes: null, locked_fields: [] },
            after: { notes: "B", locked_fields: ["notes"] },
          },
        },
      }),
      buildTransactionUpdatedEvent({
        transactionId: txnA,
        diff: [{ field: "tags", old: [], new: ["tag-1"] }],
        lockedFields: ["notes"],
        undo: { transactionId: txnA, tags: { op: "detach", tagIds: ["tag-1"] } },
      }),
    ]);

    expect(result.map((item) => [item.event, item.keyParts])).toEqual([
      ["tag.created", ["tag-1"]],
      ["transaction.updated", [txnA]],
      ["transaction.updated", [txnB]],
    ]);
    expect(result[1]?.undo).toEqual({
      op: "transaction.revert",
      transactionId: txnA,
      columns: {
        before: { notes: null, locked_fields: [] },
        after: { notes: "A", locked_fields: ["notes"] },
      },
      tags: { op: "detach", tagIds: ["tag-1"] },
    });
  });

  test("refuses conflicting groupIds and malformed transaction.updated events", () => {
    const txnId = "11111111-1111-4111-8111-111111111111";

    expect(() =>
      joinTransactionUpdatedEvents([
        buildTransactionUpdatedEvent({
          transactionId: txnId,
          diff: [{ field: "notes", old: null, new: "a" }],
          lockedFields: [],
          undo: null,
          groupId: "g-1",
        }),
        buildTransactionUpdatedEvent({
          transactionId: txnId,
          diff: [{ field: "notes", old: "a", new: "b" }],
          lockedFields: [],
          undo: null,
          groupId: "g-2",
        }),
      ]),
    ).toThrow(EventsJoinError);

    expect(() =>
      joinTransactionUpdatedEvents([
        {
          event: "transaction.updated",
          keyParts: ["other-id"],
          payload: { transactionId: txnId, diff: [], lockedFields: [] },
          undo: null,
        },
      ]),
    ).toThrow(EventsJoinError);

    expect(() =>
      joinTransactionUpdatedEvents([
        {
          event: "transaction.updated",
          keyParts: [txnId],
          payload: {
            transactionId: txnId,
            diff: [{ field: "notes", old: null }],
            lockedFields: [],
          },
          undo: null,
        },
      ]),
    ).toThrow(EventsJoinError);

    expect(() =>
      joinTransactionUpdatedEvents([
        {
          event: "transaction.updated",
          keyParts: [txnId],
          payload: { transactionId: txnId, diff: [], lockedFields: [] },
          undo: { op: "wrong.op", transactionId: txnId },
        },
      ]),
    ).toThrow(EventsJoinError);

    expect(() => Reflect.apply(joinTransactionUpdatedEvents, undefined, [null])).toThrow(
      EventsJoinError,
    );
  });

  test("resolves via @sumdoor/db/queries/events from apps/api with no root export, client import, or env read", () => {
    const resolved = Bun.resolveSync("@sumdoor/db/queries/events", API_SRC_DIR);
    expect(resolved).toBe(EVENTS_QUERY_FILE);
    expect("joinTransactionUpdatedEvents" in dbRoot).toBe(false);

    const source = readFileSync(EVENTS_QUERY_FILE, "utf8");
    expect(source).not.toContain("../client");
    expect(source).not.toContain("process.env");
  });
});
