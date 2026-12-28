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
    } as const;
    const splitAfter = {
      id: "bbbb1111-1111-4111-8111-111111111111",
      amountMinor: -500,
      currency: "GBP",
      categoryId: null,
      flowType: "discretionary_irregular",
      note: "new split",
    } as const;
    const attA = {
      id: "cccc1111-1111-4111-8111-111111111111",
      path: "space/attachments/a.pdf",
      kind: "receipt",
    } as const;
    const attB = {
      id: "dddd1111-1111-4111-8111-111111111111",
      path: "space/attachments/b.pdf",
      kind: "invoice",
    } as const;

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
          attachments: { door: "transactions_detach", remove: [attA, attB] },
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
    expect(result[2]).toEqual({
      event: "transaction.updated",
      keyParts: [txnB],
      payload: {
        transactionId: txnB,
        diff: [{ field: "notes", old: null, new: "B" }],
        lockedFields: ["notes"],
      },
      undo: {
        op: "transaction.revert",
        transactionId: txnB,
        columns: {
          before: { notes: null, locked_fields: [] },
          after: { notes: "B", locked_fields: ["notes"] },
        },
      },
    });
  });

  test("joins chained splits, chained set tags, disjoint attach tags, duplicate attachments, and irreversible-first order", () => {
    const txnId = "11111111-1111-4111-8111-111111111111";
    const splitV1 = {
      id: "aaaa1111-1111-4111-8111-111111111111",
      amountMinor: -500,
      currency: "GBP",
      categoryId: null,
      flowType: "uncategorised",
      note: "v1",
    } as const;
    const splitV2 = {
      id: "bbbb1111-1111-4111-8111-111111111111",
      amountMinor: -500,
      currency: "GBP",
      categoryId: null,
      flowType: "essential_regular",
      note: "v2",
    } as const;
    const splitV3 = {
      id: "cccc1111-1111-4111-8111-111111111111",
      amountMinor: -500,
      currency: "GBP",
      categoryId: null,
      flowType: "discretionary_irregular",
      note: "v3",
    } as const;
    const attSame = {
      id: "dddd1111-1111-4111-8111-111111111111",
      path: "space/attachments/same.pdf",
      kind: "receipt",
    } as const;

    const chainedSplits = joinTransactionUpdatedEvents([
      buildTransactionUpdatedEvent({
        transactionId: txnId,
        diff: [{ field: "splits", old: [splitV1], new: [splitV2] }],
        lockedFields: [],
        undo: { transactionId: txnId, splits: { before: [splitV1], after: [splitV2] } },
      }),
      buildTransactionUpdatedEvent({
        transactionId: txnId,
        diff: [{ field: "splits", old: [splitV2], new: [splitV3] }],
        lockedFields: [],
        undo: { transactionId: txnId, splits: { before: [splitV2], after: [splitV3] } },
      }),
    ]);
    expect(chainedSplits[0]?.undo).toEqual({
      op: "transaction.revert",
      transactionId: txnId,
      splits: { before: [splitV1], after: [splitV3] },
    });

    const chainedSetTags = joinTransactionUpdatedEvents([
      buildTransactionUpdatedEvent({
        transactionId: txnId,
        diff: [{ field: "tags", old: ["t-1"], new: ["t-2"] }],
        lockedFields: [],
        undo: { transactionId: txnId, tags: { op: "set", before: ["t-1"], after: ["t-2"] } },
      }),
      buildTransactionUpdatedEvent({
        transactionId: txnId,
        diff: [{ field: "tags", old: ["t-2"], new: ["t-3"] }],
        lockedFields: [],
        undo: { transactionId: txnId, tags: { op: "set", before: ["t-2"], after: ["t-3"] } },
      }),
    ]);
    expect(chainedSetTags[0]?.undo).toEqual({
      op: "transaction.revert",
      transactionId: txnId,
      tags: { op: "set", before: ["t-1"], after: ["t-3"] },
    });

    const disjointAttach = joinTransactionUpdatedEvents([
      buildTransactionUpdatedEvent({
        transactionId: txnId,
        diff: [{ field: "tags", old: ["t-a", "t-b"], new: ["t-a"] }],
        lockedFields: [],
        undo: { transactionId: txnId, tags: { op: "attach", tagIds: ["t-b"] } },
      }),
      buildTransactionUpdatedEvent({
        transactionId: txnId,
        diff: [{ field: "tags", old: ["t-a"], new: [] }],
        lockedFields: [],
        undo: { transactionId: txnId, tags: { op: "attach", tagIds: ["t-a"] } },
      }),
    ]);
    expect(disjointAttach[0]?.undo).toEqual({
      op: "transaction.revert",
      transactionId: txnId,
      tags: { op: "attach", tagIds: ["t-a", "t-b"] },
    });

    const dupAtt = joinTransactionUpdatedEvents([
      buildTransactionUpdatedEvent({
        transactionId: txnId,
        diff: [{ field: "attachments", old: null, new: attSame }],
        lockedFields: [],
        undo: { transactionId: txnId, attachments: { remove: [attSame] } },
      }),
      buildTransactionUpdatedEvent({
        transactionId: txnId,
        diff: [{ field: "attachments", old: null, new: attSame }],
        lockedFields: [],
        undo: { transactionId: txnId, attachments: { remove: [attSame] } },
      }),
    ]);
    expect(dupAtt[0]?.undo).toEqual({
      op: "transaction.revert",
      transactionId: txnId,
      attachments: { door: "transactions_detach", remove: [attSame] },
    });

    const irreversibleFirst = joinTransactionUpdatedEvents([
      buildTransactionUpdatedEvent({
        transactionId: txnId,
        diff: [{ field: "attachments", old: attSame, new: null }],
        lockedFields: [],
        undo: null,
      }),
      buildTransactionUpdatedEvent({
        transactionId: txnId,
        diff: [{ field: "notes", old: null, new: "after" }],
        lockedFields: ["notes"],
        undo: {
          transactionId: txnId,
          columns: {
            before: { notes: null, locked_fields: [] },
            after: { notes: "after", locked_fields: ["notes"] },
          },
        },
      }),
    ]);
    expect(irreversibleFirst[0]?.undo).toBeNull();
    expect(irreversibleFirst[0]?.payload.lockedFields).toEqual(["notes"]);
  });

  test("handles matching groupId, Object.prototype extra payload keys, mixed set+delta tag chains, and lock removal", () => {
    const txnId = "11111111-1111-4111-8111-111111111111";

    const sameGroup = joinTransactionUpdatedEvents([
      buildTransactionUpdatedEvent({
        transactionId: txnId,
        diff: [{ field: "notes", old: "a", new: "b" }],
        lockedFields: [],
        undo: {
          transactionId: txnId,
          columns: { before: { notes: "a" }, after: { notes: "b" } },
        },
        groupId: "g-same",
      }),
      buildTransactionUpdatedEvent({
        transactionId: txnId,
        diff: [{ field: "notes", old: "b", new: "c" }],
        lockedFields: [],
        undo: {
          transactionId: txnId,
          columns: { before: { notes: "b" }, after: { notes: "c" } },
        },
        groupId: "g-same",
      }),
    ]);
    expect(sameGroup[0]?.groupId).toBe("g-same");

    const nullThenGroup = joinTransactionUpdatedEvents([
      buildTransactionUpdatedEvent({
        transactionId: txnId,
        diff: [{ field: "notes", old: "a", new: "b" }],
        lockedFields: [],
        undo: null,
        groupId: null,
      }),
      buildTransactionUpdatedEvent({
        transactionId: txnId,
        diff: [{ field: "notes", old: "b", new: "c" }],
        lockedFields: [],
        undo: null,
        groupId: "g-after-null",
      }),
    ]);
    expect(nullThenGroup[0]?.groupId).toBe("g-after-null");

    const groupThenNull = joinTransactionUpdatedEvents([
      buildTransactionUpdatedEvent({
        transactionId: txnId,
        diff: [{ field: "notes", old: "a", new: "b" }],
        lockedFields: [],
        undo: null,
        groupId: "g-before-null",
      }),
      buildTransactionUpdatedEvent({
        transactionId: txnId,
        diff: [{ field: "notes", old: "b", new: "c" }],
        lockedFields: [],
        undo: null,
        groupId: null,
      }),
    ]);
    expect(groupThenNull[0]?.groupId).toBe("g-before-null");

    const protoExtraJoined = joinTransactionUpdatedEvents([
      {
        event: "transaction.updated",
        keyParts: [txnId],
        payload: {
          transactionId: txnId,
          diff: [{ field: "notes", old: "a", new: "b" }],
          lockedFields: [],
          chatId: "chat-shared",
          toString: "safe-value",
          constructor: "v1",
        },
        undo: null,
      },
      {
        event: "transaction.updated",
        keyParts: [txnId],
        payload: {
          transactionId: txnId,
          diff: [{ field: "notes", old: "b", new: "c" }],
          lockedFields: [],
          chatId: "chat-shared",
          toString: "safe-value",
          constructor: "v1",
        },
        undo: null,
      },
    ]);
    expect(protoExtraJoined[0]?.payload.chatId).toBe("chat-shared");
    expect(
      Object.getOwnPropertyDescriptor(protoExtraJoined[0]?.payload ?? {}, "toString")?.value,
    ).toBe("safe-value");
    expect(
      Object.getOwnPropertyDescriptor(protoExtraJoined[0]?.payload ?? {}, "constructor")?.value,
    ).toBe("v1");

    const setThenDetach = joinTransactionUpdatedEvents([
      buildTransactionUpdatedEvent({
        transactionId: txnId,
        diff: [{ field: "tags", old: ["t-1"], new: ["t-2"] }],
        lockedFields: [],
        undo: { transactionId: txnId, tags: { op: "set", before: ["t-1"], after: ["t-2"] } },
      }),
      buildTransactionUpdatedEvent({
        transactionId: txnId,
        diff: [{ field: "tags", old: ["t-2"], new: ["t-2", "t-3"] }],
        lockedFields: [],
        undo: { transactionId: txnId, tags: { op: "detach", tagIds: ["t-3"] } },
      }),
    ]);
    expect(setThenDetach[0]?.undo).toEqual({
      op: "transaction.revert",
      transactionId: txnId,
      tags: { op: "set", before: ["t-1"], after: ["t-2", "t-3"] },
    });

    const lockRemoved = joinTransactionUpdatedEvents([
      buildTransactionUpdatedEvent({
        transactionId: txnId,
        diff: [{ field: "tags", old: [], new: ["t-1"] }],
        lockedFields: ["notes"],
        undo: { transactionId: txnId, tags: { op: "detach", tagIds: ["t-1"] } },
      }),
      buildTransactionUpdatedEvent({
        transactionId: txnId,
        diff: [{ field: "locked_fields", old: ["notes"], new: [] }],
        lockedFields: [],
        undo: {
          transactionId: txnId,
          columns: { before: { locked_fields: ["notes"] }, after: { locked_fields: [] } },
        },
      }),
    ]);
    expect(lockRemoved[0]?.payload.lockedFields).toEqual([]);
  });

  test("refuses conflicting groupIds and malformed transaction.updated events with exact error codes", () => {
    const txnId = "11111111-1111-4111-8111-111111111111";

    const expectJoinErrorCode = (fn: () => unknown, code: EventsJoinError["code"]) => {
      try {
        fn();
        throw new Error(`expected EventsJoinError(${code}) but succeeded`);
      } catch (err) {
        if (!(err instanceof EventsJoinError)) {
          throw err;
        }
        expect(err.code).toBe(code);
      }
    };

    expectJoinErrorCode(
      () =>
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
      "conflicting_group_id",
    );

    expectJoinErrorCode(
      () =>
        joinTransactionUpdatedEvents([
          {
            event: "transaction.updated",
            keyParts: ["other-id"],
            payload: {
              transactionId: txnId,
              diff: [{ field: "notes", old: null, new: "a" }],
              lockedFields: [],
            },
            undo: null,
          },
        ]),
      "invalid_transaction_event",
    );

    expectJoinErrorCode(
      () =>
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
      "invalid_transaction_event",
    );

    expectJoinErrorCode(
      () =>
        joinTransactionUpdatedEvents([
          {
            event: "transaction.updated",
            keyParts: [txnId],
            payload: {
              transactionId: txnId,
              diff: [{ field: "notes", old: null, new: "a" }],
              lockedFields: [],
            },
            undo: { op: "wrong.op", transactionId: txnId },
          },
        ]),
      "invalid_transaction_event",
    );

    expectJoinErrorCode(
      () => Reflect.apply(joinTransactionUpdatedEvents, undefined, [null]),
      "invalid_input",
    );

    expectJoinErrorCode(
      () => Reflect.apply(joinTransactionUpdatedEvents, undefined, [[null]]),
      "invalid_input",
    );

    expectJoinErrorCode(
      () =>
        joinTransactionUpdatedEvents([
          {
            event: "transaction.updated",
            keyParts: [txnId],
            payload: { transactionId: txnId, diff: [], lockedFields: [] },
            undo: null,
          },
        ]),
      "invalid_transaction_event",
    );

    expectJoinErrorCode(
      () =>
        joinTransactionUpdatedEvents([
          {
            event: "transaction.updated",
            keyParts: [txnId],
            payload: {
              transactionId: txnId,
              diff: [{ field: "notes", old: null, new: "a" }],
              lockedFields: [],
            },
            undo: { op: "transaction.revert", transactionId: txnId },
          },
        ]),
      "invalid_transaction_event",
    );

    expectJoinErrorCode(
      () =>
        joinTransactionUpdatedEvents([
          {
            event: "transaction.updated",
            keyParts: [txnId],
            payload: {
              transactionId: txnId,
              diff: [{ field: "notes", old: null, new: "a" }],
              lockedFields: [],
            },
            undo: {
              op: "transaction.revert",
              transactionId: txnId,
              columns: { before: { notes: null }, after: { notes: "a" } },
              extraFacet: { foo: 1 },
            },
          },
        ]),
      "invalid_transaction_event",
    );

    expectJoinErrorCode(
      () =>
        joinTransactionUpdatedEvents([
          {
            event: "transaction.updated",
            keyParts: [txnId],
            payload: {
              transactionId: txnId,
              diff: [{ field: "notes", old: null, new: "a" }],
              lockedFields: [],
            },
            undo: {
              op: "transaction.revert",
              transactionId: txnId,
              columns: { before: { notes: null }, after: { notes: "a", display_name: "x" } },
            },
          },
        ]),
      "invalid_transaction_event",
    );

    expectJoinErrorCode(
      () =>
        joinTransactionUpdatedEvents([
          {
            event: "transaction.updated",
            keyParts: [txnId],
            payload: {
              transactionId: txnId,
              diff: [{ field: "tags", old: [], new: ["t-1"] }],
              lockedFields: [],
            },
            undo: {
              op: "transaction.revert",
              transactionId: txnId,
              tags: { op: "detach", tagIds: [] },
            },
          },
        ]),
      "invalid_transaction_event",
    );

    expectJoinErrorCode(
      () =>
        joinTransactionUpdatedEvents([
          {
            event: "transaction.updated",
            keyParts: [txnId],
            payload: {
              transactionId: txnId,
              diff: [
                { field: "attachments", old: null, new: { id: "a", path: "p", kind: "receipt" } },
              ],
              lockedFields: [],
            },
            undo: {
              op: "transaction.revert",
              transactionId: txnId,
              attachments: { remove: [] },
            },
          },
        ]),
      "invalid_transaction_event",
    );

    expectJoinErrorCode(
      () =>
        joinTransactionUpdatedEvents([
          {
            event: "transaction.updated",
            keyParts: [txnId],
            payload: {
              transactionId: txnId,
              diff: [{ field: "notes", old: null, new: "a" }],
              lockedFields: [],
            },
            undo: null,
            groupId: "   ",
          },
        ]),
      "invalid_transaction_event",
    );

    expectJoinErrorCode(
      () =>
        buildTransactionUpdatedEvent({
          transactionId: txnId,
          diff: [{ field: "notes", old: null, new: "a" }],
          lockedFields: [],
          undo: {
            transactionId: "99999999-9999-4999-8999-999999999999",
            columns: { before: { notes: null }, after: { notes: "a" } },
          },
        }),
      "invalid_transaction_event",
    );

    expectJoinErrorCode(
      () =>
        joinTransactionUpdatedEvents([
          {
            event: "transaction.updated",
            keyParts: [txnId],
            payload: {
              transactionId: txnId,
              diff: [{ field: "amount", old: 0, new: Number.NaN }],
              lockedFields: [],
            },
            undo: null,
          },
        ]),
      "invalid_transaction_event",
    );

    expectJoinErrorCode(
      () =>
        Reflect.apply(joinTransactionUpdatedEvents, undefined, [
          [
            {
              event: "transaction.updated",
              keyParts: [txnId],
              payload: {
                transactionId: txnId,
                diff: [{ field: "ts", old: null, new: new Date() }],
                lockedFields: [],
              },
              undo: null,
            },
          ],
        ]),
      "invalid_transaction_event",
    );

    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expectJoinErrorCode(
      () =>
        Reflect.apply(joinTransactionUpdatedEvents, undefined, [
          [
            {
              event: "transaction.updated",
              keyParts: [txnId],
              payload: {
                transactionId: txnId,
                diff: [{ field: "meta", old: null, new: cyclic }],
                lockedFields: [],
              },
              undo: null,
            },
          ],
        ]),
      "invalid_transaction_event",
    );

    const protoObj: unknown = JSON.parse('{"__proto__":{"polluted":true}}');
    expectJoinErrorCode(
      () =>
        Reflect.apply(joinTransactionUpdatedEvents, undefined, [
          [
            {
              event: "transaction.updated",
              keyParts: [txnId],
              payload: {
                transactionId: txnId,
                diff: [{ field: "meta", old: null, new: protoObj }],
                lockedFields: [],
              },
              undo: null,
            },
          ],
        ]),
      "invalid_transaction_event",
    );

    expectJoinErrorCode(
      () =>
        joinTransactionUpdatedEvents([
          {
            event: "transaction.updated",
            keyParts: [txnId],
            payload: {
              transactionId: txnId,
              diff: [{ field: "splits", old: [], new: [] }],
              lockedFields: [],
            },
            undo: {
              op: "transaction.revert",
              transactionId: txnId,
              splits: {
                before: [],
                after: [
                  {
                    id: "s-1",
                    amountMinor: -100,
                    currency: "GBP",
                    categoryId: null,
                    flowType: "bogus_flow",
                    note: null,
                  },
                ],
              },
            },
          },
        ]),
      "invalid_transaction_event",
    );

    expectJoinErrorCode(
      () =>
        joinTransactionUpdatedEvents([
          {
            event: "transaction.updated",
            keyParts: [txnId],
            payload: {
              transactionId: txnId,
              diff: [
                { field: "attachments", old: null, new: { id: "a", path: "p", kind: "bogus" } },
              ],
              lockedFields: [],
            },
            undo: {
              op: "transaction.revert",
              transactionId: txnId,
              attachments: { remove: [{ id: "a", path: "p", kind: "bogus" }] },
            },
          },
        ]),
      "invalid_transaction_event",
    );

    expectJoinErrorCode(
      () =>
        joinTransactionUpdatedEvents([
          buildTransactionUpdatedEvent({
            transactionId: txnId,
            diff: [{ field: "notes", old: "v1", new: "v2" }],
            lockedFields: [],
            undo: {
              transactionId: txnId,
              columns: { before: { notes: "v1" }, after: { notes: "v2" } },
            },
          }),
          buildTransactionUpdatedEvent({
            transactionId: txnId,
            diff: [{ field: "notes", old: "v99", new: "v3" }],
            lockedFields: [],
            undo: {
              transactionId: txnId,
              columns: { before: { notes: "v99" }, after: { notes: "v3" } },
            },
          }),
        ]),
      "invalid_transaction_event",
    );

    expectJoinErrorCode(
      () =>
        joinTransactionUpdatedEvents([
          buildTransactionUpdatedEvent({
            transactionId: txnId,
            diff: [{ field: "tags", old: [], new: ["t-1"] }],
            lockedFields: [],
            undo: { transactionId: txnId, tags: { op: "detach", tagIds: ["t-1"] } },
          }),
          buildTransactionUpdatedEvent({
            transactionId: txnId,
            diff: [{ field: "tags", old: ["t-1"], new: ["t-1", "t-2"] }],
            lockedFields: [],
            undo: { transactionId: txnId, tags: { op: "detach", tagIds: ["t-1", "t-2"] } },
          }),
        ]),
      "invalid_transaction_event",
    );

    expectJoinErrorCode(
      () =>
        joinTransactionUpdatedEvents([
          {
            event: "transaction.updated",
            keyParts: [txnId],
            payload: {
              transactionId: txnId,
              diff: [{ field: "notes", old: null, new: "a" }],
              lockedFields: [],
              chatId: "chat-1",
            },
            undo: null,
          },
          {
            event: "transaction.updated",
            keyParts: [txnId],
            payload: {
              transactionId: txnId,
              diff: [{ field: "notes", old: "a", new: "b" }],
              lockedFields: [],
              chatId: "chat-2",
            },
            undo: null,
          },
        ]),
      "invalid_transaction_event",
    );

    expectJoinErrorCode(
      () => Reflect.apply(buildTransactionUpdatedEvent, undefined, [null]),
      "invalid_input",
    );

    expectJoinErrorCode(
      () =>
        Reflect.apply(buildTransactionUpdatedEvent, undefined, [
          {
            transactionId: txnId,
            diff: [{ field: "notes", old: null, new: "a" }],
            lockedFields: [],
            undo: {
              transactionId: txnId,
              columns: { before: { notes: null }, after: { notes: "a" } },
              extraFacet: { foo: 1 },
            },
          },
        ]),
      "invalid_transaction_event",
    );

    expectJoinErrorCode(
      () =>
        joinTransactionUpdatedEvents([
          {
            event: "transaction.updated",
            keyParts: [txnId],
            payload: {
              transactionId: txnId,
              diff: [
                { field: "notes", old: "v1", new: "v2" },
                { field: "notes", old: "v99", new: "v3" },
              ],
              lockedFields: [],
            },
            undo: null,
          },
        ]),
      "invalid_transaction_event",
    );

    expectJoinErrorCode(
      () =>
        joinTransactionUpdatedEvents([
          buildTransactionUpdatedEvent({
            transactionId: txnId,
            diff: [{ field: "notes", old: "v1", new: "v2" }],
            lockedFields: [],
            undo: {
              transactionId: txnId,
              columns: { before: { notes: "v1" }, after: { notes: "v2" } },
            },
          }),
          buildTransactionUpdatedEvent({
            transactionId: txnId,
            diff: [{ field: "notes", old: "v2", new: "v3" }],
            lockedFields: [],
            undo: {
              transactionId: txnId,
              columns: { before: { notes: "v99" }, after: { notes: "v3" } },
            },
          }),
        ]),
      "invalid_transaction_event",
    );

    const splitA = {
      id: "aaaa1111-1111-4111-8111-111111111111",
      amountMinor: -500,
      currency: "GBP",
      categoryId: null,
      flowType: "uncategorised",
      note: "a",
    } as const;
    const splitB = {
      id: "bbbb1111-1111-4111-8111-111111111111",
      amountMinor: -500,
      currency: "GBP",
      categoryId: null,
      flowType: "essential_regular",
      note: "b",
    } as const;
    expectJoinErrorCode(
      () =>
        joinTransactionUpdatedEvents([
          buildTransactionUpdatedEvent({
            transactionId: txnId,
            diff: [{ field: "splits", old: [], new: [splitA] }],
            lockedFields: [],
            undo: { transactionId: txnId, splits: { before: [], after: [splitA] } },
          }),
          buildTransactionUpdatedEvent({
            transactionId: txnId,
            diff: [{ field: "splits", old: [splitA], new: [splitB] }],
            lockedFields: [],
            undo: { transactionId: txnId, splits: { before: [splitB], after: [] } },
          }),
        ]),
      "invalid_transaction_event",
    );

    expectJoinErrorCode(
      () =>
        joinTransactionUpdatedEvents([
          buildTransactionUpdatedEvent({
            transactionId: txnId,
            diff: [{ field: "tags", old: [], new: ["t-1"] }],
            lockedFields: [],
            undo: { transactionId: txnId, tags: { op: "set", before: [], after: ["t-1"] } },
          }),
          buildTransactionUpdatedEvent({
            transactionId: txnId,
            diff: [{ field: "tags", old: ["t-1"], new: ["t-1"] }],
            lockedFields: [],
            undo: { transactionId: txnId, tags: { op: "detach", tagIds: ["t-1"] } },
          }),
        ]),
      "invalid_transaction_event",
    );

    expectJoinErrorCode(
      () =>
        joinTransactionUpdatedEvents([
          buildTransactionUpdatedEvent({
            transactionId: txnId,
            diff: [{ field: "tags", old: [], new: ["t-1"] }],
            lockedFields: [],
            undo: { transactionId: txnId, tags: { op: "detach", tagIds: ["t-1"] } },
          }),
          buildTransactionUpdatedEvent({
            transactionId: txnId,
            diff: [{ field: "tags", old: ["t-1"], new: ["t-1"] }],
            lockedFields: [],
            undo: { transactionId: txnId, tags: { op: "detach", tagIds: ["t-1"] } },
          }),
          buildTransactionUpdatedEvent({
            transactionId: txnId,
            diff: [{ field: "tags", old: ["t-1"], new: [] }],
            lockedFields: [],
            undo: { transactionId: txnId, tags: { op: "attach", tagIds: ["t-1"] } },
          }),
        ]),
      "invalid_transaction_event",
    );

    expectJoinErrorCode(
      () =>
        joinTransactionUpdatedEvents([
          buildTransactionUpdatedEvent({
            transactionId: txnId,
            diff: [{ field: "notes", old: "a", new: "b" }],
            lockedFields: [],
            undo: { transactionId: txnId, tags: { op: "detach", tagIds: ["t-1"] } },
          }),
          buildTransactionUpdatedEvent({
            transactionId: txnId,
            diff: [{ field: "notes", old: "b", new: "c" }],
            lockedFields: [],
            undo: { transactionId: txnId, tags: { op: "attach", tagIds: ["t-1"] } },
          }),
        ]),
      "invalid_transaction_event",
    );

    expectJoinErrorCode(
      () =>
        joinTransactionUpdatedEvents([
          buildTransactionUpdatedEvent({
            transactionId: txnId,
            diff: [
              {
                field: "attachments",
                old: null,
                new: { id: "att-1", path: "s/a.pdf", kind: "receipt" },
              },
            ],
            lockedFields: [],
            undo: {
              transactionId: txnId,
              attachments: { remove: [{ id: "att-1", path: "s/a.pdf", kind: "receipt" }] },
            },
          }),
          buildTransactionUpdatedEvent({
            transactionId: txnId,
            diff: [
              {
                field: "attachments",
                old: null,
                new: { id: "att-1", path: "s/b.pdf", kind: "invoice" },
              },
            ],
            lockedFields: [],
            undo: {
              transactionId: txnId,
              attachments: { remove: [{ id: "att-1", path: "s/b.pdf", kind: "invoice" }] },
            },
          }),
        ]),
      "invalid_transaction_event",
    );
  });

  test("preserves extra payload keys, merges lockedFields monotonically, and deep-clones without aliasing", () => {
    const txnId = "11111111-1111-4111-8111-111111111111";

    const singleWithMeta: DomainEvent = {
      event: "transaction.updated",
      keyParts: [txnId],
      payload: {
        transactionId: txnId,
        diff: [{ field: "notes", old: null, new: "hello" }],
        lockedFields: ["notes"],
        chatId: "chat-1",
        toolCallId: "tool-1",
      },
      undo: {
        op: "transaction.revert",
        transactionId: txnId,
        columns: { before: { notes: null }, after: { notes: "hello" } },
      },
    };
    const [singleOut] = joinTransactionUpdatedEvents([singleWithMeta]);
    expect(singleOut?.payload.chatId).toBe("chat-1");
    expect(singleOut?.payload.toolCallId).toBe("tool-1");

    const lockedColEvent: DomainEvent = {
      event: "transaction.updated",
      keyParts: [txnId],
      payload: {
        transactionId: txnId,
        diff: [
          { field: "notes", old: null, new: "locked note" },
          { field: "locked_fields", old: [], new: ["notes"] },
        ],
        lockedFields: ["notes"],
        chatId: "chat-2",
      },
      undo: {
        op: "transaction.revert",
        transactionId: txnId,
        columns: {
          before: { notes: null, locked_fields: [] },
          after: { notes: "locked note", locked_fields: ["notes"] },
        },
      },
    };
    const staleTagEvent: DomainEvent = {
      event: "transaction.updated",
      keyParts: [txnId],
      payload: {
        transactionId: txnId,
        diff: [{ field: "tags", old: [], new: ["t-1"] }],
        lockedFields: [],
        toolCallId: "tool-2",
      },
      undo: {
        op: "transaction.revert",
        transactionId: txnId,
        tags: { op: "detach", tagIds: ["t-1"] },
      },
    };
    const [joined] = joinTransactionUpdatedEvents([lockedColEvent, staleTagEvent]);
    expect(joined?.payload.lockedFields).toEqual(["notes"]);
    expect(joined?.payload.chatId).toBe("chat-2");
    expect(joined?.payload.toolCallId).toBe("tool-2");

    const mutableBefore = { nested: ["a"] };
    const mutableAfter = { nested: ["b"] };
    const built = buildTransactionUpdatedEvent({
      transactionId: txnId,
      diff: [{ field: "meta", old: mutableBefore, new: mutableAfter }],
      lockedFields: ["notes"],
      undo: {
        transactionId: txnId,
        columns: { before: { meta: mutableBefore }, after: { meta: mutableAfter } },
      },
    });
    const [rejoined] = joinTransactionUpdatedEvents([built]);
    mutableBefore.nested.push("MUTATED");
    mutableAfter.nested.push("MUTATED");
    expect(built.payload.diff).toEqual([
      { field: "meta", old: { nested: ["a"] }, new: { nested: ["b"] } },
    ]);
    expect(rejoined?.payload.diff).toEqual([
      { field: "meta", old: { nested: ["a"] }, new: { nested: ["b"] } },
    ]);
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
