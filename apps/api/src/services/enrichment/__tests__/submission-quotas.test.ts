import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";

import { accounts, merchants, merchantSubmissions, transactions } from "@sumdoor/db/schema";
import { eq, inArray } from "drizzle-orm";
import { z } from "zod";

import {
  dataOf,
  DOORS,
  type FourDoors,
  openFourDoors,
  type Person,
  refusalOf,
} from "../../../__tests__/four-doors";
import { loginAs, openDatabase } from "../../../__tests__/harness";

const api = openDatabase(),
  admin = openDatabase(loginAs("postgres", "postgres"));
let doors: FourDoors, person: Person;
const input = { transactionId: crypto.randomUUID(), proposedName: "North Market", consent: true };
const merchantId = crypto.randomUUID();
const procedure = "merchants.submit";
beforeAll(async () => {
  doors = await openFourDoors(api);
  person = await doors.mintPerson("quota", { homeCountry: "IE", baseCurrency: "EUR" });
  const accountId = crypto.randomUUID(),
    spaceId = person.spaceId;
  await admin.insert(merchants).values({
    id: merchantId,
    canonicalName: "Example",
    domain: "xn--bcher-kva.de",
    slug: merchantId,
    status: "approved",
  });
  await admin.insert(accounts).values({
    id: accountId,
    spaceId,
    name: "Everyday",
    manual: true,
    currency: "EUR",
    kind: "checking",
    classification: "asset",
  });
  await admin.insert(transactions).values({
    id: input.transactionId,
    accountId,
    spaceId,
    rawDescription: "SQ *North Market",
    currency: "EUR",
    manual: true,
    amountMinor: -200,
    status: "posted",
    bookedDate: "2026-10-30",
  });
});
afterAll(async () => {
  await person?.user.drop();
  await admin.delete(merchants).where(eq(merchants.id, merchantId));
  await doors?.close();
  await api.$client.end();
  await admin.$client.end();
});
async function seed(days: readonly number[], status: "open" | "rejected" | "approved") {
  const spaceId = person.spaceId;
  await admin.delete(merchantSubmissions).where(eq(merchantSubmissions.spaceId, spaceId));
  await admin.insert(merchantSubmissions).values(
    days.map((day) => {
      const date = new Date(Date.now() - day * 86400000).toISOString();
      return {
        spaceId,
        proposedName: "Synthetic",
        kind: "new" as const,
        status,
        createdAt: date,
        descriptor: status === "open" ? "synthetic" : null,
        decidedAt: status !== "open" ? date : null,
        merchantId: status === "approved" ? merchantId : null,
      };
    }),
  );
}
const body = z.object({
  error: z.string(),
  retryAfterSeconds: z.int().positive(),
  code: z.literal("RATE_LIMITED"),
  reason: z.string(),
});
const trpcError = z.object({ error: z.object({ json: z.object({ data: body }) }) });
const day = 86400;
const submitArgs = [
  "merchants",
  "submit",
  "--transaction-id",
  input.transactionId,
  "--proposed-name",
  input.proposedName,
  "--consent",
  "true",
];

async function refusals(reason: string, retryAfterSeconds: number, sentence: string) {
  const call = { procedure, input, bearer: person.jwt };
  const results = await Promise.all(
    DOORS.map(async (door) => {
      if (door === "cli") {
        const cli = await doors.cli(person.jwt, ["--json", ...submitArgs]);
        expect(cli.exitCode).toBe(1);
        expect(cli.stdout).toBe("");
        return body.parse(JSON.parse(cli.stderr));
      }
      const answer = await doors.call(door, call);
      if (answer.ok) throw new Error("Unexpected submission");
      const parsed: unknown = JSON.parse(answer.text);
      const result = door === "trpc" ? trpcError.parse(parsed).error.json.data : body.parse(parsed);
      if (door !== "mcp") {
        expect(answer.status).toBe(429);
        expect(answer.retryAfter).toBe(String(result.retryAfterSeconds));
      }
      return result;
    }),
  );
  for (const result of results) {
    expect(result).toEqual({ code: "RATE_LIMITED", reason, retryAfterSeconds, error: sentence });
  }
}

function reopen(days: number) {
  return new Date(Date.now() + days * day * 1000).toISOString().slice(0, 10);
}

test("[control:B18-QUOTA] concurrent submissions share the last open place", async () => {
  await seed(
    Array.from({ length: 9 }, () => 1),
    "open",
  );
  const call = { procedure, input, bearer: person.jwt };
  const pair = await Promise.all([doors.call("rest", call), doors.call("trpc", call)]);
  expect(pair.filter((a) => a.ok)).toHaveLength(1);
  expect(pair.find((a) => !a.ok)).toMatchObject({
    status: 429,
    retryAfter: "86400",
    refusal: { code: "RATE_LIMITED", reason: "open_submissions" },
  });
  const cli = await doors.cli(person.jwt, submitArgs);
  expect(cli.exitCode).toBe(1);
  for (const part of [
    "10 open submissions",
    "RATE_LIMITED",
    "open_submissions",
    "Retry-After: 86400",
  ])
    expect(cli.stderr).toContain(part);
});

test("[control:B18-WINDOW] each Door reports the count, date and delay at and above each threshold", async () => {
  for (const count of [10, 11]) {
    await seed(
      Array.from({ length: count }, () => 9),
      "open",
    );
    await refusals(
      "open_submissions",
      day,
      `You have ${count} open submissions, so try again on ${reopen(1)} or when a reviewer decides one.`,
    );
  }
  for (const count of [20, 21]) {
    await seed(
      Array.from({ length: count }, (_, i) => (i === 0 ? 6 : 5)),
      "approved",
    );
    const days = count - 19;
    await refusals(
      "weekly_submissions",
      days * day,
      `You sent ${count} submissions in seven days, so submissions reopen on ${reopen(days)}.`,
    );
  }
  for (const days of [
    [35, 26, 10],
    [27, 24, 19, 10],
  ]) {
    await seed(days, "rejected");
    await refusals(
      "rejections_pause",
      20 * day,
      `A reviewer declined ${days.length} submissions in 30 days, so submissions reopen on ${reopen(20)}.`,
    );
  }
});

test("a full week ages out and the pause expires 30 days after the deciding rejection", async () => {
  for (const [days, status] of [
    [[7, ...Array.from({ length: 19 }, () => 1)], "approved"],
    [[20, 1], "rejected"],
    [[32, 16, 1], "rejected"],
    [[56, 48, 30], "rejected"],
  ] as const) {
    await seed(days, status);
    expect((await doors.call("rest", { procedure, input, bearer: person.jwt })).ok).toBe(true);
  }
});

test("[control:B18-VALIDATION] normalise plain names and registrable domains locally and show only approved matches", async () => {
  await admin.delete(merchantSubmissions).where(eq(merchantSubmissions.spaceId, person.spaceId));
  const bearer = await doors.mintKey(person, ["merchants.write"]);
  const domain = "xn--bcher-kva.de";
  const ids = (["pending", "rejected", "retired"] as const).map((status) => ({
    id: crypto.randomUUID(),
    slug: crypto.randomUUID(),
    canonicalName: "Private",
    status,
    domain,
  }));
  await admin.insert(merchants).values(ids);
  const network = spyOn(globalThis, "fetch").mockRejectedValue(
    new Error("Unexpected network request"),
  );
  try {
    for (const door of DOORS) {
      const submit = (proposal: Record<string, unknown>) =>
        doors.call(door, {
          procedure,
          bearer,
          input: { ...input, ...proposal },
          requestId: crypto.randomUUID(),
        });
      for (const proposedName of [
        "A\u0001B",
        "A\u202eB",
        "A\u2066B",
        "https://example.org",
        "mailto:review",
        "example.org",
      ]) {
        expect(refusalOf(await submit({ proposedName })).code).toBe("BAD_REQUEST");
      }
      for (const domain of [
        "co.uk",
        "github.io",
        "example.invalid",
        "https://example.org",
        "127.0.0.1",
      ]) {
        expect(refusalOf(await submit({ domain })).code).toBe("BAD_REQUEST");
      }
      const result = dataOf(
        await submit({ proposedName: "Cafe\u0301", domain: "www.shop.Bücher.de" }),
      );
      expect(result).toMatchObject({
        displayName: "Café",
        dedupHits: [{ id: merchantId, canonicalName: "Example" }],
      });
    }
    expect(network).not.toHaveBeenCalled();
    const rows = await admin
      .select({ name: merchantSubmissions.proposedName, domain: merchantSubmissions.domain })
      .from(merchantSubmissions)
      .where(eq(merchantSubmissions.spaceId, person.spaceId));
    expect(rows).toEqual(DOORS.map(() => ({ name: "Café", domain })));
  } finally {
    network.mockRestore();
    await admin.delete(merchants).where(
      inArray(
        merchants.id,
        ids.map((row) => row.id),
      ),
    );
  }
});
