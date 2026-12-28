import { afterAll, beforeAll, expect, test } from "bun:test";

import { accounts, merchants, merchantSubmissions, transactions } from "@sumdoor/db/schema";
import { eq } from "drizzle-orm";
import { z } from "zod";

import { DOORS, type FourDoors, openFourDoors, type Person } from "../../../__tests__/four-doors";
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
  await admin
    .insert(merchants)
    .values({ id: merchantId, canonicalName: "Example", slug: merchantId, status: "approved" });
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
async function seed(days: number[], status: "open" | "rejected" | "approved") {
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
test("[control:B18-QUOTA] two simultaneous proposals share the final place and all Doors report the same refusal", async () => {
  await seed(
    Array.from({ length: 9 }, () => 1),
    "open",
  );
  const call = { procedure, input, bearer: person.jwt };
  const pair = await Promise.all([doors.call("rest", call), doors.call("trpc", call)]);
  expect(pair.filter((a) => a.ok)).toHaveLength(1);
  for (const door of DOORS) {
    const answer = await doors.call(door, call);
    if (answer.ok) throw new Error("Unexpected submission");
    const parsed = JSON.parse(answer.text);
    const result = body.parse(door === "trpc" ? parsed.error.json.data : parsed);
    expect(result.reason).toBe("open_submissions");
    expect(result.error).toMatch(/10 open submissions.*\d{4}-\d{2}-\d{2}/);
    if (door === "rest" || door === "trpc") {
      expect(answer.status).toBe(429);
      expect(answer.retryAfter).toBe(String(result.retryAfterSeconds));
    }
  }
  const cli = await doors.cli(person.jwt, [
    "merchants",
    "submit",
    "--transaction-id",
    input.transactionId,
    "--proposed-name",
    "North Market",
    "--consent",
    "true",
  ]);
  expect(cli.exitCode).toBe(1);
  for (const part of [
    "10 open submissions",
    "RATE_LIMITED",
    "open_submissions",
    "Retry-After: 86400",
  ])
    expect(cli.stderr).toContain(part);
});
test("[control:B18-WINDOW] rolling week and pause use the deciding dates even after the first rejection leaves the window", async () => {
  const call = { procedure, input, bearer: person.jwt };
  for (const { days, reason, remaining } of [
    {
      days: Array.from({ length: 20 }, (_, i) => (i === 0 ? 6 : 1)),
      reason: "weekly_submissions",
      remaining: 1,
    },
    { days: [35, 26, 10], reason: "rejections_pause", remaining: 20 },
  ]) {
    await seed(days, reason === "weekly_submissions" ? "approved" : "rejected");
    const answer = await doors.call("rest", call);
    if (answer.ok) throw new Error("Unexpected submission");
    const result = body.parse(JSON.parse(answer.text));
    expect(result.reason).toBe(reason);
    expect(result.retryAfterSeconds).toBeCloseTo(remaining * 86400, -1);
  }
  await seed([56, 48, 31], "rejected");
  expect((await doors.call("rest", call)).ok).toBe(true);
});
