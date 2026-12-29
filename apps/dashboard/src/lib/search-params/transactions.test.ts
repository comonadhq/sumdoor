import { expect, test } from "bun:test";

import { createLoader } from "nuqs/server";

import { isFiltered, searchTextOf, TRANSACTIONS_PARAMS, transactionsQuery } from "./transactions";

const load = createLoader(TRANSACTIONS_PARAMS);
const ACCOUNT = "00000000-0000-4000-8002-000000000001";
const queryOf = (search: string) => transactionsQuery(load(new URLSearchParams(search)));

test("[control:B09-S1-URL-PERIOD] a URL with no period and no filter sends no filter to the Door, whatever its view or sheet", () => {
  const query = queryOf("view=list&sheet=add-data");
  expect(JSON.stringify(query)).toBe("{}");
  expect(isFiltered(query)).toBe(false);
});

test("the URL keys reach the Door as its own filters, several values as a list", () => {
  const params = load(
    new URLSearchParams(
      `from=2026-10-01&to=2026-10-31&account=${ACCOUNT}&currency=GBP,EUR&status=posted,pending&kind=refund&flowType=income,refund&category=${ACCOUNT}&tag=${ACCOUNT}&importBatch=${ACCOUNT}&synthetic=true&q=waitrose`,
    ),
  );
  const query = transactionsQuery(params);
  expect(query).toEqual({
    dateFrom: "2026-10-01",
    dateTo: "2026-10-31",
    accountId: [ACCOUNT],
    currency: ["GBP", "EUR"],
    status: ["posted", "pending"],
    kind: ["refund"],
    flowType: ["income", "refund"],
    categoryId: [ACCOUNT],
    tagId: [ACCOUNT],
    importBatchId: ACCOUNT,
    synthetic: true,
    transfer: undefined,
  });
  expect(searchTextOf(params)).toBe("waitrose");
  expect(isFiltered(query)).toBe(true);
});

test("[control:B14-FILTER] the URL distinguishes unlinked, linked and all Transactions", () => {
  expect(queryOf("transfer=true&synthetic=false")).toMatchObject({
    transfer: true,
    synthetic: false,
  });
  expect(queryOf("transfer=false").transfer).toBe(false);
  expect(queryOf("transfer=1").transfer).toBeUndefined();
  expect(isFiltered(queryOf("transfer=false"))).toBe(true);
});

test("a value the Door cannot take leaves the query", () => {
  const query = queryOf(
    "from=2026-02-30&account=mine&status=cleared,posted&currency=pounds&flowType=nope&synthetic=maybe",
  );
  expect(JSON.stringify(query)).toBe('{"status":["posted"]}');
});

test("[control:B09-S1-INVERTED-PERIOD] a period whose from comes after to leaves the query", () => {
  const query = queryOf("from=2026-10-31&to=2026-10-01");
  expect(JSON.stringify(query)).toBe("{}");
  expect(isFiltered(query)).toBe(false);
});

test("duplicate URL filter values are deduplicated in first-seen order", () => {
  const second = "00000000-0000-4000-8002-000000000002";
  const query = queryOf(
    `account=${ACCOUNT},${second},${ACCOUNT}&currency=GBP,EUR,GBP&status=posted,pending,posted&kind=refund,refund,standard&flowType=income,refund,income&category=${second},bad,${ACCOUNT},${second}&tag=${second},${ACCOUNT},${second}`,
  );
  expect(query).toEqual({
    dateFrom: undefined,
    dateTo: undefined,
    accountId: [ACCOUNT, second],
    currency: ["GBP", "EUR"],
    status: ["posted", "pending"],
    kind: ["refund", "standard"],
    flowType: ["income", "refund"],
    categoryId: [second, ACCOUNT],
    tagId: [second, ACCOUNT],
    importBatchId: undefined,
    synthetic: undefined,
    transfer: undefined,
  });
});

test("URL array filters deduplicate before capping at 200 values to match the schema bound", () => {
  const makeId = (n: number) => `00000000-0000-4000-8002-${String(n).padStart(12, "0")}`;
  const manyUnique = Array.from({ length: 250 }, (_, index) => makeId(index + 1));
  const capped = queryOf(`account=${manyUnique.join(",")}`);
  expect(capped.accountId).toHaveLength(200);
  expect(capped.accountId).toEqual(manyUnique.slice(0, 200));

  const repeatedThenUnique = [
    ...Array.from({ length: 210 }, () => makeId(1)),
    makeId(2),
    makeId(3),
  ];
  const dedupedFirst = queryOf(`tag=${repeatedThenUnique.join(",")}`);
  expect(dedupedFirst.tagId).toEqual([makeId(1), makeId(2), makeId(3)]);
});

test("out-of-range URL dates before 1900-01-01 or after 9999-12-31 leave the query", () => {
  for (const partial of ["0002-10-01", "0020-10-01", "0202-10-01", "1899-12-31", "10000-01-01"]) {
    expect(JSON.stringify(queryOf(`from=${partial}`))).toBe("{}");
    expect(JSON.stringify(queryOf(`to=${partial}`))).toBe("{}");
  }
  expect(queryOf("from=1900-01-01&to=9999-12-31")).toMatchObject({
    dateFrom: "1900-01-01",
    dateTo: "9999-12-31",
  });
  expect(queryOf("from=2026-10-01")).toMatchObject({
    dateFrom: "2026-10-01",
    dateTo: undefined,
  });
});
