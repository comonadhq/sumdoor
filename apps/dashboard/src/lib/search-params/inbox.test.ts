import { expect, test } from "bun:test";

import { createLoader } from "nuqs/server";

import { INBOX_PARAMS, inboxQuery } from "./inbox";

test("Inbox filters and page links are independent of the active sheet", () => {
  const load = createLoader(INBOX_PARAMS);
  const after = "b1900000-0000-4000-8000-000000000001";
  expect(
    inboxQuery(load(new URLSearchParams("status=suggested&sheet=inbox-preview&after=" + after))),
  ).toEqual({ status: ["suggested"], after });
  expect(inboxQuery(load(new URLSearchParams("after=wrong&status=unknown")))).toEqual({});
});
