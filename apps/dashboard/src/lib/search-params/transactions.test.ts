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
      `from=2026-10-01&to=2026-10-31&account=${ACCOUNT}&currency=GBP,EUR&status=posted,pending&kind=refund&flowType=income,refund&tag=${ACCOUNT}&importBatch=${ACCOUNT}&synthetic=true&q=waitrose`,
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
    tagId: [ACCOUNT],
    importBatchId: ACCOUNT,
    synthetic: true,
  });
  expect(searchTextOf(params)).toBe("waitrose");
  expect(isFiltered(query)).toBe(true);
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
