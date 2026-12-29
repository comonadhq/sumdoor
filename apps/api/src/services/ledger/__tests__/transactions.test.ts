import { describe, expect, test } from "bun:test";

import {
  TRANSACTION_STATUSES as DB_TRANSACTION_STATUSES,
  type TransactionStatus as DbTransactionStatus,
} from "@sumdoor/db/vocabularies";
import {
  TRANSACTION_STATUSES as I18N_TRANSACTION_STATUSES,
  type TransactionStatus as I18nTransactionStatus,
} from "@sumdoor/i18n";

import {
  coverageOf,
  TRANSACTIONS_QUERY,
  TRANSACTIONS_SEARCH_QUERY,
  TRANSACTIONS_UPDATE_BULK,
} from "../transactions";

type AssertEqual<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : never;

const MARCH = "2026-03-01";
const MAY = "2026-05-01";

describe("the coverage of a period", () => {
  test.each([
    ["no date filter", [MARCH, null], {}, { isShallow: false }],
    ["a start on the latest history start", [MARCH, MAY], { dateFrom: MAY }, { isShallow: false }],
    [
      "a start one day before the latest history start",
      [MAY, MARCH],
      { dateFrom: "2026-04-30" },
      { isShallow: true, completeFrom: MAY },
    ],
    [
      "an end with no start",
      [MARCH],
      { dateTo: "2026-06-30" },
      { isShallow: true, completeFrom: MARCH },
    ],
    ["an Account with no history start", [MARCH, null], { dateFrom: MAY }, { isShallow: true }],
    ["no listed Account", [], { dateFrom: MARCH }, { isShallow: false }],
  ])("[control:B09-S1-COVERAGE] %s", (_case, starts, period, coverage) => {
    expect(coverageOf(starts, period)).toEqual(coverage);
  });
});

describe("TRANSACTION_STATUSES vocabulary parity", () => {
  test("pins @sumdoor/i18n TRANSACTION_STATUSES to @sumdoor/db/vocabularies at compile time and runtime", () => {
    const sameUnion: AssertEqual<I18nTransactionStatus, DbTransactionStatus> = true;
    const sameTuple: AssertEqual<typeof I18N_TRANSACTION_STATUSES, typeof DB_TRANSACTION_STATUSES> =
      true;
    expect(sameUnion).toBe(true);
    expect(sameTuple).toBe(true);
    expect([...I18N_TRANSACTION_STATUSES]).toEqual([...DB_TRANSACTION_STATUSES]);
  });
});

describe("TRANSACTIONS_UPDATE_BULK Tag schema", () => {
  test("accepts 101-character Tag names and up to TAGS_LIST_MAX_LIMIT entries while rejecting blank names and 501 entries", () => {
    const id = "00000000-0000-4000-8000-000000000001";
    const longTag = "a".repeat(101);
    expect(TRANSACTIONS_UPDATE_BULK.safeParse({ ids: [id], addTags: [longTag] }).success).toBe(
      true,
    );
    expect(TRANSACTIONS_UPDATE_BULK.safeParse({ ids: [id], addTags: ["\u200B"] }).success).toBe(
      false,
    );
    expect(
      TRANSACTIONS_UPDATE_BULK.safeParse({
        ids: [id],
        addTags: Array.from({ length: 101 }, (_, idx) => `tag-${idx}`),
      }).success,
    ).toBe(true);
    expect(
      TRANSACTIONS_UPDATE_BULK.safeParse({
        ids: [id],
        addTags: Array.from({ length: 501 }, (_, idx) => `tag-${idx}`),
      }).success,
    ).toBe(false);
  });
});

test("both Transaction reads accept only nonempty lists of Category ids", () => {
  const categoryId = [crypto.randomUUID(), crypto.randomUUID()];
  for (const ids of [undefined, categoryId, categoryId.slice(1), [], ["bad"]]) {
    const valid = ids === undefined || ids === categoryId || ids[0] === categoryId[1];
    expect(TRANSACTIONS_QUERY.safeParse({ categoryId: ids }).success).toBe(valid);
    expect(TRANSACTIONS_SEARCH_QUERY.safeParse({ categoryId: ids, query: "store" }).success).toBe(
      valid,
    );
  }
});
