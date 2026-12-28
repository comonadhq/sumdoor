import { expect, test } from "bun:test";

import { registrableDomain, submissionQuota, validProposedName } from "./governance";

test("[control:B18-PLAIN] only plain NFC Merchant names of 1 to 80 characters reach review", () => {
  expect(validProposedName("Café & Co")).toBe(true);
  expect(validProposedName("Orchard 🍎")).toBe(true);
  expect(validProposedName("é".repeat(80))).toBe(true);
  for (const name of [
    " ",
    "A\u0000B",
    "A\ud800B",
    "\udfff",
    " \u200b ",
    "a".repeat(81),
    "Cafe\u0301",
    "A\nB",
    "A\u202eB",
    "https://example.org",
    "x@y",
    "a.com",
  ]) {
    expect(validProposedName(name)).toBe(false);
  }
});
test("[control:B18-PSL] domains use the Public Suffix List and ASCII labels", () => {
  expect(registrableDomain("www.shop.Example.CO.UK")).toBe("example.co.uk");
  expect(registrableDomain("WWW.Bücher.de")).toBe("xn--bcher-kva.de");
  for (const host of [
    "co.uk",
    "www.com",
    "https://example.org",
    "localhost",
    "127.0.0.1",
    "a@b.org",
    "a.com/x",
    "example.invalid",
  ])
    expect(registrableDomain(host)).toBeUndefined();
});

test("[control:B18-REOPEN] a later isolated rejection cannot extend an earlier pause", () => {
  const day = 86_400;
  const history = {
    now: 60 * day,
    open: 9,
    submitted: [],
    rejected: [2, 4, 31, 50].map((n) => n * day),
  };
  expect(submissionQuota(history)).toEqual({
    reason: "rejections_pause",
    count: 3,
    reopensAt: 61 * day,
  });
  expect(submissionQuota({ ...history, now: 61 * day })).toBeNull();
  expect(submissionQuota({ ...history, rejected: [day, 4 * day, 31 * day] })).toBeNull();
});
