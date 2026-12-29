import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";

import {
  accounts,
  activities,
  merchantAliases,
  merchants,
  merchantSubmissions,
  platformAuditInPrivate,
  spaceMerchantOverrides,
  transactions,
} from "@sumdoor/db/schema";
import { TASK_PAYLOADS } from "@sumdoor/jobs";
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";

import {
  dataOf,
  DOORS,
  type FourDoors,
  openFourDoors,
  type Person,
  refusalOf,
} from "../../../__tests__/four-doors";
import { contextFor, loginAs, openDatabase, spaceIdOf } from "../../../__tests__/harness";
import { withLocalTotpUser } from "../../../__tests__/local-totp";
import { router, superAdminProcedure } from "../../../trpc/init";
import { reResolve } from "../../enrichment/jobs/re-resolve";
import { governance } from "../../enrichment/merchant-governance";
import { DECISION_PROCEDURE, merchantStorage } from "../../enrichment/read-contracts";
import { createInlineExplicitContext } from "../../jobs/context";
import { callInline, jobDispatcherOf } from "../../jobs/dispatcher-of";
import { writeMerchantPatches } from "../../ledger/merchant-patches";
import { RESOLUTION_BATCH_SIZE } from "../../ledger/read-contracts";
import { auditedWrite, openAuditCount } from "../audit";
import { privateCount, REVIEWED } from "../merchant-review";
import { APPROVE, merge, takedown, UPDATE } from "../merchants";

const db = openDatabase();
const admin = openDatabase(loginAs("postgres", "postgres"));
const validLogo =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const rights = {
  permission: "brand_kit",
  sourceUrl: "https://example.com/brand",
  termsUrl: "https://example.com/terms",
};
let doors: FourDoors, users: FourDoors, owner: Person, other: Person, third: Person;
const created: string[] = [];
const accountsBySpace = new Map<string, string>();
const client = crypto.randomUUID();
const oauth = `sumdoor_at_${crypto.randomUUID().replaceAll("-", "")}`;
let key: string;
beforeAll(async () => {
  users = await openFourDoors(db);
  doors = await openFourDoors(db, undefined, {}, z.url().parse(process.env.SUPABASE_URL));
  const home = { homeCountry: "IE", baseCurrency: "EUR" };
  owner = await users.mintPerson("governance-owner", home);
  other = await users.mintPerson("governance-other", home);
  third = await users.mintPerson("governance-third", home);
  for (const { spaceId } of [owner, other, third]) {
    const id = crypto.randomUUID();
    await admin.insert(accounts).values({
      id,
      spaceId,
      name: "Synthetic",
      kind: "checking",
      classification: "asset",
      currency: "EUR",
      manual: true,
    });
    accountsBySpace.set(spaceId, id);
  }
  key = await users.mintKey(owner, ["merchants.read"]);
  await admin.execute(sql`insert into private.oauth_clients (client_id,name,redirect_uris,scopes,registration_kind)
    values (${client},'Synthetic',array['http://127.0.0.1/callback'],array['merchants.read'],'dcr')`);
  await admin.execute(sql`insert into private.oauth_tokens (token_hash,refresh_token_hash,client_id,user_id,space_id,scopes,expires_at,refresh_expires_at)
    values(encode(sha256(convert_to(${oauth},'UTF8')),'hex'),gen_random_uuid()::text,${client},${owner.user.id},${owner.spaceId},
      array['merchants.read'],now()+interval '1 hour',now()+interval '1 day')`);
});
afterAll(async () => {
  await admin.execute(sql`delete from private.oauth_clients where client_id=${client}`);
  for (const p of [owner, other, third]) await p?.user.drop();
  if (created.length) {
    await admin.delete(merchantAliases).where(inArray(merchantAliases.merchantId, created));
    await admin.delete(merchants).where(inArray(merchants.id, created));
  }
  await doors?.close();
  await users?.close();
  await db.$client.end();
  await admin.$client.end();
});

async function payment(person: Person, rawDescription: string) {
  const accountId = accountsBySpace.get(person.spaceId);
  if (!accountId) throw new Error("Missing fixture");
  const id = crypto.randomUUID();
  await admin.insert(transactions).values({
    accountId,
    spaceId: person.spaceId,
    id,
    rawDescription,
    currency: "EUR",
    amountMinor: -1500,
    bookedDate: "2026-10-01",
    manual: true,
    status: "posted",
  });
  return id;
}
async function submission(person: Person, transactionId: string, proposedName: string) {
  const answer = dataOf(
    await users.call("trpc", {
      bearer: person.jwt,
      procedure: "merchants.submit",
      input: { transactionId, proposedName, domain: "www.rowan-mill.ie", consent: true },
    }),
  );
  const { submissionId } = z.object({ submissionId: z.guid() }).parse(answer);
  await admin
    .update(merchantSubmissions)
    .set({ evidence: "Confidential context" })
    .where(eq(merchantSubmissions.id, submissionId));
  return submissionId;
}
async function read(id: string) {
  const [row] = await admin.select().from(transactions).where(eq(transactions.id, id));
  return row;
}
async function messages(id: string) {
  return admin.execute(sql`select topic,private,payload-'id' as data from realtime.messages
    where event='merchant.taken_down' and payload->>'merchantId'=${id} order by topic`);
}
async function activityIds() {
  return admin
    .select({ id: activities.id })
    .from(activities)
    .where(inArray(activities.spaceId, [owner.spaceId, other.spaceId, third.spaceId]))
    .orderBy(activities.id);
}
const fixtureId = crypto.randomUUID();
const approveInput = {
  submissionId: fixtureId,
  canonicalName: "Rowan Mill",
  aliasKind: "normalized",
  pattern: "Rowan Mill",
};
const inputs = {
  reviewQueue: { view: "submissions" },
  approve: approveInput,
  reject: { submissionId: fixtureId },
  update: { merchantId: fixtureId, canonicalName: "Rowan Mill" },
  retire: { merchantId: fixtureId, reason: "invalid" },
  takedown: { merchantId: fixtureId, lifted: false },
  merge: { loserId: fixtureId, winnerId: crypto.randomUUID() },
};
test("[control:B18-GUARDS] every governance Door refuses AAL1, an owner, a support admin, a key and OAuth", async () => {
  await withLocalTotpUser("governance", async ({ token }) =>
    withLocalTotpUser("user", async ({ id, enrolTotp }) => {
      const jwt = await enrolTotp();
      for (const kind of ["user", "support"]) {
        if (kind === "support")
          await admin.execute(
            sql`insert into private.platform_admin(user_id,capabilities) values(${id},array['support'])`,
          );
        for (const door of DOORS)
          for (const [name, input] of Object.entries(inputs)) {
            const call = { procedure: `merchants.${name}`, input };
            const bearers = kind === "user" ? [jwt, token, key, oauth] : [jwt];
            for (const bearer of bearers) {
              const answer = await doors.call(door, { ...call, bearer });
              expect(refusalOf(answer).code).toBe(
                bearer === key || bearer === oauth ? "SCOPE_REQUIRED" : "CAPABILITY_REQUIRED",
              );
            }
          }
      }
    }),
  );
}, 30000);

test("[control:B18-INPUT] refuse missing identity, unsafe aliases, incomplete rights and non-ID tasks", () => {
  expect(APPROVE.safeParse({ ...approveInput, canonicalName: " " }).success).toBe(false);
  expect(APPROVE.safeParse({ ...approveInput, aliasKind: "regex", pattern: "(.*)+" }).success).toBe(
    false,
  );
  for (const input of [
    { file: validLogo },
    { ...rights },
    { ...rights, file: validLogo, uploadPath: "other" },
    { ...rights, file: validLogo, sourceUrl: "file:///tmp" },
    { ...rights, file: validLogo, termsUrl: "invalid" },
  ])
    expect(UPDATE.safeParse({ merchantId: fixtureId, ...input }).success).toBe(false);
  for (const payload of [
    {},
    { merchantId: fixtureId, submissionId: fixtureId },
    { submissionId: fixtureId, descriptor: "private" },
  ])
    expect(TASK_PAYLOADS["merchants.re_resolve"].safeParse(payload).success).toBe(false);
});

test("[control:B18-GROUP] count distinct Spaces, show all directory states and hide private fields", async () => {
  expect([0, 1, 2, 3, 4].map(privateCount)).toEqual([
    "fewer than 3",
    "fewer than 3",
    "fewer than 3",
    3,
    4,
  ]);
  await withLocalTotpUser("governance", async ({ enrolTotp, id }) => {
    const bearer = await enrolTotp();
    const ids: string[] = [];
    const domain = "glade-cafe.ie";
    for (const status of ["approved", "pending", "retired", "rejected"] as const) {
      const merchantId = crypto.randomUUID();
      created.push(merchantId);
      await admin
        .insert(merchants)
        .values({ id: merchantId, canonicalName: "Glade Café", domain, status, slug: merchantId });
    }
    const request = async () =>
      REVIEWED.parse(
        dataOf(await doors.call("trpc", { procedure: "merchants.reviewQueue", bearer, input: {} })),
      );
    for (const person of [owner, owner, other, third]) {
      const submissionId = crypto.randomUUID();
      ids.push(submissionId);
      await admin.insert(merchantSubmissions).values({
        id: submissionId,
        spaceId: person.spaceId,
        kind: "new",
        domain,
        proposedName: person === owner ? "Glade Café" : "GLADE CAFE",
        descriptor: "glade",
        evidence: "Sensitive",
      });
      const result = await request();
      const group = result.groups.find((g) =>
        g.proposals.some((p) => p.submissionId === submissionId),
      );
      expect(group?.spaceCount).toBe(person === third ? 3 : "fewer than 3");
      expect(group?.proposals.length).toBe(ids.length);
      expect(group?.proposals[0]?.dedupHits.map((h) => h.status).sort()).toEqual([
        "approved",
        "pending",
        "rejected",
        "retired",
      ]);
      for (const value of [id, person.spaceId, "Sensitive", "spaceId", "evidence"])
        expect(JSON.stringify(result)).not.toContain(value);
    }
    await admin.delete(merchantSubmissions).where(inArray(merchantSubmissions.id, ids));
  });
});

test("[control:B18-GOVERNANCE] TOTP admin decisions on four Doors, private audit, fallback and replay", async () => {
  await withLocalTotpUser("governance", async ({ id, enrolTotp }) => {
    const bearer = await enrolTotp();
    for (const door of DOORS) {
      const call = (name: string, input: Record<string, unknown>) => ({
        procedure: `merchants.${name}`,
        input,
        bearer,
      });
      const confirm = async (name: string, input: Record<string, unknown>) => {
        const command = call(name, input);
        const refused = await doors.call(door, command);
        expect(refusalOf(refused).code).toBe("CONFIRM_REQUIRED");
        return dataOf(await doors.confirmed(door, command));
      };
      const pattern = `orchard ${door} woods`;
      const first = await payment(owner, pattern),
        second = await payment(other, pattern),
        locked = await payment(owner, pattern);
      const submissionId = await submission(owner, first, "Orchard Grove");
      const review = async (view: string) => {
        const raw = dataOf(await doors.call(door, call("reviewQueue", { view })));
        const wire = JSON.stringify(raw);
        for (const privateValue of [
          id,
          owner.spaceId,
          other.spaceId,
          third.spaceId,
          owner.user.id,
          "Confidential context",
          "spaceId",
          "space_id",
          "evidence",
        ])
          expect(wire).not.toContain(privateValue);
        return REVIEWED.parse(raw);
      };
      const queue = await review("submissions");
      expect(
        queue.groups.flatMap((g) => g.proposals).find((p) => p.submissionId === submissionId),
      ).toMatchObject({ submitted: { descriptor: pattern } });
      const result = await confirm("approve", {
        ...approveInput,
        submissionId,
        pattern,
        canonicalName: "Orchard Woods",
      });
      const { merchantId } = z.object({ merchantId: z.guid() }).parse(result);
      created.push(merchantId);
      const directory = async () =>
        (await review("directory")).directory.find((row) => row.id === merchantId);
      expect(await directory()).toMatchObject({
        canonicalName: "Orchard Woods",
        status: "approved",
      });
      expect(await read(first)).toMatchObject({ merchantId, displayName: "Orchard Woods" });
      expect(await read(second)).toMatchObject({ merchantId });
      const [alias] = await admin
        .select()
        .from(merchantAliases)
        .where(eq(merchantAliases.merchantId, merchantId));
      expect(alias).toMatchObject({ scope: "global", spaceId: null, pattern });
      expect(await callInline(db, DECISION_PROCEDURE, { submissionId })).toMatchObject({
        kind: "approved",
        merchantId,
      });
      await admin
        .update(transactions)
        .set({ displayName: "Protected", lockedFields: ["display_name"] })
        .where(eq(transactions.id, locked));
      const vault = merchantStorage().from("vault"),
        media = merchantStorage().from("media");
      const privatePath = `${other.spaceId}/merchant-logos/${merchantId}/${crypto.randomUUID()}.webp`;
      expect(
        (
          await vault.upload(privatePath, Buffer.from(validLogo, "base64"), {
            contentType: "image/webp",
          })
        ).error,
      ).toBeNull();
      await admin.insert(spaceMerchantOverrides).values({
        spaceId: other.spaceId,
        merchantId,
        displayName: "Private",
        logoPath: privatePath,
      });
      await admin.insert(merchantAliases).values({
        merchantId,
        scope: "space",
        spaceId: other.spaceId,
        kind: "exact",
        pattern: "Private",
        weight: 1,
        provider: "manual",
      });
      const path = governance.publicLogoPath(merchantId);
      await confirm("update", { merchantId, canonicalName: "Orchard", ...rights, file: validLogo });
      expect(await directory()).toMatchObject({ canonicalName: "Orchard" });
      expect(await read(first)).toMatchObject({ displayName: "Orchard" });
      expect(await read(locked)).toMatchObject({ displayName: "Protected" });
      expect(await read(second)).toMatchObject({ displayName: "Orchard Woods" });
      expect((await media.download(path)).error).toBeNull();
      const prior = await activityIds();
      await confirm("takedown", { merchantId, lifted: false });
      expect(await directory()).toMatchObject({ takedown: true });
      expect((await media.download(path)).error).not.toBeNull();
      expect((await vault.download(privatePath)).error).toBeNull();
      await confirm("takedown", { merchantId, lifted: true });
      expect(await directory()).toMatchObject({ takedown: false });
      expect(await activityIds()).toEqual(prior);
      const sent = await messages(merchantId);
      expect(sent).toHaveLength(4);
      for (const person of [owner, other])
        for (const lifted of [false, true])
          expect(sent).toContainEqual({
            topic: `space:${person.spaceId}`,
            private: true,
            data: { merchantId, lifted },
          });
      const wikidataId = `Q${crypto.randomUUID()}`;
      await admin
        .update(merchants)
        .set({ wikidataId, nsiId: wikidataId, mcc: ["5999"], countryCodes: ["IE"] })
        .where(eq(merchants.id, merchantId));
      await confirm("retire", { merchantId, reason: "erasure" });
      expect(await directory()).toMatchObject({
        status: "retired",
        canonicalName: "Removed merchant",
      });
      expect((await vault.download(privatePath)).error).not.toBeNull();
      expect(
        await admin
          .select()
          .from(merchantAliases)
          .where(eq(merchantAliases.merchantId, merchantId)),
      ).toEqual([]);
      const [retired] = await admin.select().from(merchants).where(eq(merchants.id, merchantId));
      expect(retired).toMatchObject({
        canonicalName: "Removed merchant",
        slug: `removed-${merchantId.slice(0, 8)}`,
        domain: null,
        status: "retired",
        logoPath: null,
        logoEtag: null,
        logoSource: null,
        defaultCategoryId: null,
        mcc: [],
        countryCodes: [],
        wikidataId,
        nsiId: wikidataId,
      });
      expect(await read(first)).toMatchObject({ merchantId: null, merchantSource: "descriptor" });
      const before = await activityIds();
      await jobDispatcherOf(db).dispatchNow("merchants.re_resolve", { merchantId });
      expect(await activityIds()).toEqual(before);
      const submitter = door === "cli" ? third : other;
      const rejectedRow = await payment(submitter, `fern ${door} copse`);
      const rejected = await submission(submitter, rejectedRow, "Fern");
      if (door === "cli") {
        const preview = await doors.cli(bearer, [
          "--dry-run",
          "--json",
          "merchants",
          "reject",
          "--submission-id",
          rejected,
        ]);
        expect(preview.exitCode).toBe(0);
        expect(JSON.parse(preview.stdout)).toMatchObject({
          dryRun: true,
          effect: expect.any(String),
        });
        expect(preview.stdout).not.toContain(submitter.spaceId);
      }
      await confirm("reject", { submissionId: rejected });
      const open = (await review("submissions")).groups.flatMap((group) =>
        group.proposals.map((row) => row.submissionId),
      );
      expect(open).not.toContain(submissionId);
      expect(open).not.toContain(rejected);
      expect((await review("audit")).audit).toContainEqual(
        expect.objectContaining({ door: "merchants.reject", targetId: rejected }),
      );
      expect((await read(rejectedRow))?.displayName).not.toBe("Fern");
      const decisions = await admin
        .select()
        .from(merchantSubmissions)
        .where(inArray(merchantSubmissions.id, [submissionId, rejected]));
      expect(decisions).toHaveLength(2);
      for (const row of decisions) expect(row).toMatchObject({ descriptor: null, evidence: null });
      const notices = await admin
        .select()
        .from(activities)
        .where(
          and(
            eq(activities.band, "notify"),
            sql`${activities.payload}->>'submissionId' in (${submissionId},${rejected})`,
          ),
        );
      expect(notices.map((n) => n.type).sort()).toEqual(["merchant_approved", "merchant_rejected"]);
      for (const n of notices)
        expect(n).toMatchObject({
          priority: 3,
          spaceId: n.type === "merchant_approved" ? owner.spaceId : submitter.spaceId,
          actorKind: "platform",
          actorId: null,
        });
      const audit = await admin
        .select()
        .from(platformAuditInPrivate)
        .where(inArray(platformAuditInPrivate.targetId, [merchantId, rejected]));
      expect(audit).toHaveLength(6);
      for (const entry of audit) {
        expect(entry.adminId).toBe(id);
        expect(JSON.stringify(entry)).not.toContain(pattern);
        expect(JSON.stringify(entry)).not.toContain("Confidential context");
      }
      expect(audit.find((a) => a.door === "merchants.retire")?.before).toEqual({ merchantId });
      expect(audit.find((a) => a.door === "merchants.update")?.after).toMatchObject(rights);
      const log = REVIEWED.parse(
        dataOf(await doors.call(door, call("reviewQueue", { view: "audit" }))),
      );
      expect(log.audit.filter((row) => row.targetId === merchantId)).toHaveLength(5);
      expect(JSON.stringify(log)).not.toContain(id);
    }
  });
}, 90000);

test("[control:B18-ROLLBACK] a failed takedown emits nothing", async () => {
  const merchantId = crypto.randomUUID();
  created.push(merchantId);
  await admin
    .insert(merchants)
    .values({ id: merchantId, status: "approved", slug: merchantId, canonicalName: "Indigo" });
  await admin
    .insert(spaceMerchantOverrides)
    .values({ merchantId, spaceId: owner.spaceId, displayName: "Indigo" });
  await withLocalTotpUser("governance", async ({ id }) => {
    const spaceId = await spaceIdOf(db, id);
    let completed = false;
    const caller = router({
      rollback: superAdminProcedure("governance").mutation(async ({ ctx }) => {
        await takedown(
          { ...ctx, confirmation: { ...ctx.confirmation, confirm: () => {} } },
          { merchantId, lifted: false },
          governance,
        );
        completed = true;
        throw new Error("rollback");
      }),
    }).createCaller(contextFor(db, { kind: "user", userId: id, spaceId, aal: "aal2" }));
    await expect(caller.rollback()).rejects.toThrow();
    expect(completed).toBe(true);
    expect(await messages(merchantId)).toHaveLength(0);
    expect(
      await admin
        .select()
        .from(platformAuditInPrivate)
        .where(eq(platformAuditInPrivate.targetId, merchantId)),
    ).toHaveLength(0);
  });
});

test("[control:B18-AUDIT] roll back the write when the audit function returns an ID without a row", async () => {
  await withLocalTotpUser("governance", async ({ id }) => {
    const merchantId = crypto.randomUUID();
    const door = "merchants.update";
    await expect(
      admin.transaction(async (tx) => {
        await tx.execute(sql`create function pg_temp.omit_audit() returns trigger language plpgsql
        set search_path = '' as $$ begin return null; end $$`);
        await tx.execute(sql`create trigger omit_audit before insert on private.platform_audit
        for each row execute function pg_temp.omit_audit()`);
        await tx.execute(sql`select set_config('app.audit_actor_id',${id},true)`);
        await openAuditCount(tx);
        await auditedWrite(
          {
            db: tx,
            requestId: crypto.randomUUID(),
            capability: "governance",
            door,
            entryDoor: "trpc",
            emitAfterCommit: () => {},
          },
          {
            targetKind: "merchant",
            targetId: merchantId,
            spaceId: null,
            before: null,
            after: { status: "approved" },
          },
          async (write) => {
            await write.insert(merchants).values({
              id: merchantId,
              slug: merchantId,
              canonicalName: "Lime",
              status: "approved",
            });
          },
          () => [],
        );
        throw new Error("Missing audit accepted");
      }),
    ).rejects.toThrow("missing audit row");
    expect(await admin.select().from(merchants).where(eq(merchants.id, merchantId))).toEqual([]);
  });
});

async function approvedMerchant(canonicalName: string, domain: string | null = null) {
  const id = crypto.randomUUID();
  created.push(id);
  await admin.insert(merchants).values({ id, slug: id, canonicalName, domain, status: "approved" });
  return id;
}

function resolutionContext() {
  const unused = async () => {
    throw new Error("Unexpected task");
  };
  return createInlineExplicitContext({
    database: db,
    correlationId: crypto.randomUUID(),
    signal: new AbortController().signal,
    log: { info: () => {}, error: () => {} },
    callApi: (procedure, input) => callInline(db, procedure, input),
    triggerTask: unused,
    triggerChildrenAndWait: jobDispatcherOf(db).triggerChildrenAndWait,
  });
}

for (const action of ["rename", "retirement"]) {
  test(`re-resolution stops after a concurrent ${action} between pages`, async () => {
    const merchantId = await approvedMerchant("Name A");
    const accountId = accountsBySpace.get(owner.spaceId);
    if (!accountId) throw new Error("Missing fixture");
    const ids = Array.from({ length: RESOLUTION_BATCH_SIZE + 1 }, () => crypto.randomUUID()).sort();
    const first = ids[0],
      last = ids.at(-1);
    if (!first || !last) throw new Error("Missing pages");
    await admin.insert(transactions).values(
      ids.map((id) => ({
        id,
        accountId,
        spaceId: owner.spaceId,
        merchantId,
        merchantSource: "exact" as const,
        displayName: "Old",
        lockedFields: id === first || id === last ? [] : ["display_name"],
        rawDescription: "Forest",
        bookedDate: "2026-10-01",
        amountMinor: -1500,
        currency: "EUR",
        manual: true,
        status: "posted" as const,
      })),
    );
    const ctx = resolutionContext();
    let changed = false;
    await reResolve(
      { merchantId },
      {
        ...ctx,
        withTransaction: async (work) => {
          const result = await ctx.withTransaction(work);
          if (!changed && (await read(first))?.displayName === "Name A") {
            changed = true;
            expect((await read(last))?.displayName).toBe("Old");
            if (action === "rename") {
              await admin
                .update(merchants)
                .set({ canonicalName: "Name B" })
                .where(eq(merchants.id, merchantId));
              await jobDispatcherOf(db).dispatchNow("merchants.re_resolve", { merchantId });
              expect((await read(last))?.displayName).toBe("Name B");
            } else {
              await admin
                .update(merchants)
                .set({ status: "retired" })
                .where(eq(merchants.id, merchantId));
            }
          }
          return result;
        },
      },
      writeMerchantPatches,
    );
    expect(changed).toBe(true);
    expect((await read(last))?.displayName).toBe(action === "rename" ? "Name B" : "Old");
    await admin.delete(transactions).where(inArray(transactions.id, ids));
  });
}

test("re-resolution retries a page when an older rename commits just before the write", async () => {
  const merchantId = await approvedMerchant("Name B");
  const id = await payment(owner, "Forest");
  await admin
    .update(transactions)
    .set({ merchantId, merchantSource: "exact", displayName: "Old" })
    .where(eq(transactions.id, id));
  const seen: (string | null | undefined)[] = [];
  await reResolve({ merchantId }, resolutionContext(), async (tx, spaceId, patches) => {
    seen.push(patches[0]?.expected.displayName);
    if (seen.length === 1)
      await admin
        .update(transactions)
        .set({ displayName: "Name A" })
        .where(and(eq(transactions.id, id), eq(transactions.displayName, "Old")));
    return writeMerchantPatches(tx, spaceId, patches);
  });
  expect(seen).toEqual(["Old", "Name A"]);
  expect((await read(id))?.displayName).toBe("Name B");
});

test("re-resolution stops after two retries when a follower keeps changing", async () => {
  const merchantId = await approvedMerchant("Name B");
  const id = await payment(owner, "Forest");
  await admin
    .update(transactions)
    .set({ merchantId, merchantSource: "exact", displayName: "Old" })
    .where(eq(transactions.id, id));
  let attempts = 0;
  await expect(
    reResolve({ merchantId }, resolutionContext(), async (tx, spaceId, patches) => {
      attempts++;
      await admin
        .update(transactions)
        .set({ displayName: `Edit ${attempts}` })
        .where(eq(transactions.id, id));
      return writeMerchantPatches(tx, spaceId, patches);
    }),
  ).rejects.toThrow("Enrichment inputs changed");
  expect(attempts).toBe(3);
  expect((await read(id))?.displayName).toBe("Edit 3");
});

async function submitForReview(
  proposedName: string,
  domain: string | null,
  merchantId?: string,
  country?: string,
) {
  const id = crypto.randomUUID();
  await admin.insert(merchantSubmissions).values({
    id,
    spaceId: owner.spaceId,
    merchantId,
    kind: merchantId ? "correction" : "new",
    proposedName,
    descriptor: id,
    domain,
    country,
  });
  return id;
}

async function directoryRow(id: string) {
  const [row] = await admin.select().from(merchants).where(eq(merchants.id, id));
  return row;
}

test("only reviewed domains enter the directory on approval and update", async () => {
  await withLocalTotpUser("governance", async ({ enrolTotp }) => {
    const bearer = await enrolTotp();
    const merchantId = await approvedMerchant("Blue Tit", "blue-tit-real.ie");
    const propose = (target?: string) => submitForReview("Blue Tit", "attacker-spoof.ie", target);
    const approve = async (submissionId: string, domain?: string | null) => {
      const result = dataOf(
        await doors.confirmed("trpc", {
          bearer,
          procedure: "merchants.approve",
          input: {
            ...approveInput,
            canonicalName: "Blue Tit",
            submissionId,
            pattern: submissionId,
            ...(domain === undefined ? {} : { domain }),
          },
        }),
      );
      return z.object({ merchantId: z.guid() }).parse(result).merchantId;
    };
    const submissionId = await propose(merchantId);
    const queue = REVIEWED.parse(
      dataOf(
        await doors.call("trpc", {
          bearer,
          procedure: "merchants.reviewQueue",
          input: {},
        }),
      ),
    );
    await approve(submissionId);
    expect((await directoryRow(merchantId))?.domain).toBe("blue-tit-real.ie");
    expect(
      queue.groups.flatMap((g) => g.proposals).find((p) => p.submissionId === submissionId)
        ?.dedupHits,
    ).toContainEqual(expect.objectContaining({ id: merchantId, domain: "blue-tit-real.ie" }));
    const fresh = await approve(await propose());
    created.push(fresh);
    expect((await directoryRow(fresh))?.domain).toBeNull();
    for (const domain of ["www.blue-tit.ie", null]) {
      await approve(await propose(merchantId), domain);
      expect((await directoryRow(merchantId))?.domain).toBe(domain ? "blue-tit.ie" : null);
    }
    for (const domain of ["www.blue-tit-real.ie", null]) {
      dataOf(
        await doors.confirmed("cli", {
          bearer,
          procedure: "merchants.update",
          input: { merchantId, domain },
        }),
      );
      expect((await directoryRow(merchantId))?.domain).toBe(domain ? "blue-tit-real.ie" : null);
    }
    expect(APPROVE.safeParse({ ...approveInput, domain: "unknown" }).success).toBe(false);
    expect(UPDATE.safeParse({ merchantId, domain: "unknown" }).success).toBe(false);
  });
}, 30000);

async function withStorageOutage(run: () => Promise<void>) {
  const original = globalThis.fetch;
  const intercept = async (...[input, init]: Parameters<typeof fetch>) => {
    if (init?.method === "DELETE" && String(input).includes("/storage/v1/object/"))
      return Response.json({ message: "private storage detail" }, { status: 503 });
    return original(input, init);
  };
  const network = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(intercept, { preconnect: original.preconnect }),
  );
  const errors = spyOn(console, "error").mockImplementation(() => {});
  try {
    await run();
    return errors.mock.calls.map(([line]) => line);
  } finally {
    network.mockRestore();
    errors.mockRestore();
  }
}

async function merchantWithLogo(bearer: string) {
  const merchantId = await approvedMerchant("Marigold Press");
  dataOf(
    await doors.confirmed("rest", {
      bearer,
      procedure: "merchants.update",
      input: { merchantId, ...rights, file: validLogo },
    }),
  );
  return merchantId;
}

test("a Storage outage does not suppress a committed takedown or its broadcasts", async () => {
  await withLocalTotpUser("governance", async ({ enrolTotp }) => {
    const bearer = await enrolTotp();
    const merchantId = await merchantWithLogo(bearer);
    await admin
      .insert(spaceMerchantOverrides)
      .values({ merchantId, spaceId: owner.spaceId, displayName: "Marigold" });
    try {
      const errors = await withStorageOutage(async () => {
        const answer = await doors.confirmed("rest", {
          bearer,
          procedure: "merchants.takedown",
          input: { merchantId, lifted: false },
        });
        expect({
          ok: answer.ok,
          takedown: (await directoryRow(merchantId))?.takedown,
          broadcasts: [...(await messages(merchantId))],
        }).toEqual({
          ok: true,
          takedown: true,
          broadcasts: [
            { topic: `space:${owner.spaceId}`, private: true, data: { merchantId, lifted: false } },
          ],
        });
      });
      expect(errors).toEqual([
        JSON.stringify({ level: "error", event: "merchant_logo_cleanup_failed", merchantId }),
      ]);
    } finally {
      await merchantStorage()
        .from("media")
        .remove([governance.publicLogoPath(merchantId)]);
    }
  });
}, 20000);

test("a Storage outage during retirement reports both private and public cleanup failures", async () => {
  await withLocalTotpUser("governance", async ({ enrolTotp }) => {
    const bearer = await enrolTotp();
    const merchantId = await merchantWithLogo(bearer);
    const path = `${owner.spaceId}/merchant-logos/${merchantId}/${crypto.randomUUID()}.webp`;
    const vault = merchantStorage().from("vault");
    try {
      expect(
        (await vault.upload(path, Buffer.from(validLogo, "base64"), { contentType: "image/webp" }))
          .error,
      ).toBeNull();
      await admin
        .insert(spaceMerchantOverrides)
        .values({ merchantId, spaceId: owner.spaceId, logoPath: path });
      const errors = await withStorageOutage(async () => {
        const answer = await doors.confirmed("rest", {
          bearer,
          procedure: "merchants.retire",
          input: { merchantId, reason: "invalid" },
        });
        expect((await directoryRow(merchantId))?.status).toBe("retired");
        expect(dataOf(answer)).toMatchObject({ merchantId, status: "retired" });
      });
      const log = JSON.stringify({
        level: "error",
        event: "merchant_logo_cleanup_failed",
        merchantId,
      });
      expect(errors).toEqual([log, log]);
    } finally {
      await vault.remove([path]);
      await merchantStorage()
        .from("media")
        .remove([governance.publicLogoPath(merchantId)]);
    }
  });
}, 20000);

for (const missing of [false, true]) {
  test(`invalid logo update removes only the caller's upload (${missing ? "missing" : "takedown"})`, async () => {
    await withLocalTotpUser("governance", async ({ id, enrolTotp }) => {
      const bearer = await enrolTotp();
      const merchantId = await approvedMerchant("Forest Market");
      const spaceId = await spaceIdOf(db, id);
      const vault = merchantStorage().from("vault");
      const uploadPath = `${spaceId}/uploads/${crypto.randomUUID()}`;
      const foreign = `${owner.spaceId}/uploads/${crypto.randomUUID()}`;
      const upload = async (path: string) =>
        expect(
          (await vault.upload(path, Buffer.from(validLogo, "base64"), { contentType: "image/png" }))
            .error,
        ).toBeNull();
      const call = {
        bearer,
        procedure: "merchants.update",
        input: { merchantId, uploadPath, ...rights },
      };
      const refused = missing
        ? { status: 404, refusal: { code: "NOT_FOUND" } }
        : { status: 409, refusal: { code: "CONFLICT", reason: "takedown" } };
      try {
        await upload(uploadPath);
        const first = await doors.call("rest", call);
        if (first.ok || !first.confirmToken) throw new Error("Expected confirmation");
        expect((await vault.download(uploadPath)).error).toBeNull();
        if (missing) await admin.delete(merchants).where(eq(merchants.id, merchantId));
        else
          await admin.update(merchants).set({ takedown: true }).where(eq(merchants.id, merchantId));
        expect(
          await doors.call("rest", { ...call, confirmToken: first.confirmToken }),
        ).toMatchObject(refused);
        expect((await vault.download(uploadPath)).data).toBeNull();
        await upload(uploadPath);
        expect(await doors.call("rest", call)).toMatchObject(refused);
        expect((await vault.download(uploadPath)).data).toBeNull();
        await upload(foreign);
        expect(
          await doors.call("rest", { ...call, input: { ...call.input, uploadPath: foreign } }),
        ).toMatchObject(refused);
        expect((await vault.download(foreign)).error).toBeNull();
      } finally {
        await vault.remove([uploadPath, foreign]);
      }
    });
  }, 20000);
}

test("the Merchant stays unlocked during Vault download", async () => {
  await withLocalTotpUser("governance", async ({ id, enrolTotp }) => {
    const bearer = await enrolTotp();
    const merchantId = await approvedMerchant("Fern Grove");
    const uploadPath = `${await spaceIdOf(db, id)}/uploads/${crypto.randomUUID()}`;
    const vault = merchantStorage().from("vault");
    expect(
      (
        await vault.upload(uploadPath, Buffer.from(validLogo, "base64"), {
          contentType: "image/png",
        })
      ).error,
    ).toBeNull();
    let unlocked = false;
    const original = globalThis.fetch;
    const intercept = async (...[input, init]: Parameters<typeof fetch>) => {
      if (String(input).endsWith(`/vault/${uploadPath}`)) {
        const rows = await admin.execute(
          sql`select id from public.merchants where id=${merchantId} for update skip locked`,
        );
        unlocked = rows.length === 1;
      }
      return original(input, init);
    };
    const network = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(intercept, { preconnect: original.preconnect }),
    );
    try {
      dataOf(
        await doors.confirmed("rest", {
          bearer,
          procedure: "merchants.update",
          input: { merchantId, uploadPath, ...rights },
        }),
      );
      expect(unlocked).toBe(true);
      expect((await vault.download(uploadPath)).data).toBeNull();
    } finally {
      network.mockRestore();
      await vault.remove([uploadPath]);
      await merchantStorage()
        .from("media")
        .remove([governance.publicLogoPath(merchantId)]);
    }
  });
}, 20000);

test("rejection restores the name without unlocking the assigned Merchant", async () => {
  await withLocalTotpUser("governance", async ({ enrolTotp }) => {
    const bearer = await enrolTotp();
    const merchantId = await approvedMerchant("Original Name");
    for (const expected of ["Original Name", "Private Name", "Forest Coffee"]) {
      const transactionId = await payment(owner, "Forest Coffee");
      if (expected === "Private Name")
        await admin
          .insert(spaceMerchantOverrides)
          .values({ spaceId: owner.spaceId, merchantId, displayName: expected });
      if (expected === "Forest Coffee")
        await admin
          .update(transactions)
          .set({ lockedFields: ["merchant_id"] })
          .where(eq(transactions.id, transactionId));
      else
        dataOf(
          await users.call("trpc", {
            bearer: owner.jwt,
            procedure: "merchants.assign",
            input: { transactionId, merchantId },
          }),
        );
      const before = await read(transactionId);
      expect(before?.lockedFields).toContain("merchant_id");
      expect(before?.lockedFields).not.toContain("display_name");
      const proposal = dataOf(
        await users.call("trpc", {
          bearer: owner.jwt,
          procedure: "merchants.submit",
          input: {
            transactionId,
            merchantId,
            proposedName: "Rejected Proposal Name",
            consent: true,
          },
        }),
      );
      const { submissionId } = z.object({ submissionId: z.guid() }).parse(proposal);
      expect((await read(transactionId))?.displayName).toBe("Rejected Proposal Name");
      dataOf(
        await doors.confirmed("trpc", {
          bearer,
          procedure: "merchants.reject",
          input: { submissionId },
        }),
      );
      expect(await read(transactionId)).toMatchObject({
        merchantId: before?.merchantId,
        lockedFields: before?.lockedFields,
        displayName: expected,
      });
    }
  });
}, 20000);

async function rejectSubmission(submissionId: string) {
  await withLocalTotpUser("governance", async ({ enrolTotp }) => {
    dataOf(
      await doors.confirmed("trpc", {
        bearer: await enrolTotp(),
        procedure: "merchants.reject",
        input: { submissionId },
      }),
    );
  });
}

test("submission rejection restores each matching legacy name in the submitting Space", async () => {
  const proposedName = "Legacy Proposal";
  const submissionId = await submitForReview(proposedName, null);
  await admin.insert(activities).values({
    spaceId: owner.spaceId,
    actorKind: "user",
    actorId: owner.user.id,
    door: "trpc",
    type: "merchant_submitted",
    band: "audit",
    priority: 4,
    dedupKey: submissionId,
    correlationId: crypto.randomUUID(),
    payload: { submissionId, dedupHits: [] },
  });
  const merchantId = await approvedMerchant("Public Name");
  const privateId = await approvedMerchant("Directory Name");
  await admin.insert(spaceMerchantOverrides).values({
    spaceId: owner.spaceId,
    merchantId: privateId,
    displayName: "Private Name",
  });
  const unlocked = await payment(owner, "Juniper Books");
  const foreign = await payment(other, "Foreign Books");
  await admin
    .update(transactions)
    .set({ displayName: proposedName })
    .where(inArray(transactions.id, [unlocked, foreign]));
  const locked = async (raw: string, merchantId: string | null, protectName = false) => {
    const id = await payment(owner, raw);
    await admin
      .update(transactions)
      .set({
        displayName: proposedName,
        merchantId,
        merchantSource: merchantId ? "user" : null,
        lockedFields: protectName ? ["merchant_id", "display_name"] : ["merchant_id"],
      })
      .where(eq(transactions.id, id));
    return id;
  };
  const assigned = await locked("Bookshop", merchantId);
  const overridden = await locked("Station", privateId);
  const descriptor = await locked("Birch Books", null);
  const protectedId = await locked("Protected", merchantId, true);
  await rejectSubmission(submissionId);
  const names = async () =>
    Promise.all(
      [unlocked, assigned, overridden, descriptor, protectedId, foreign].map(
        async (id) => (await read(id))?.displayName,
      ),
    );
  const restored = [
    "Juniper Books",
    "Public Name",
    "Private Name",
    "Birch Books",
    proposedName,
    proposedName,
  ];
  expect(await names()).toEqual(restored);
  expect(await read(assigned)).toMatchObject({ merchantId, lockedFields: ["merchant_id"] });
  expect(await callInline(db, DECISION_PROCEDURE, { submissionId })).toEqual({
    kind: "rejected",
    spaceId: owner.spaceId,
    proposedName,
  });
  const before = await activityIds();
  await jobDispatcherOf(db).dispatchNow("merchants.re_resolve", { submissionId });
  expect(await names()).toEqual(restored);
  expect(await activityIds()).toEqual(before);
}, 20000);

test("submission rejection with a Transaction ID leaves the same name on an unrelated row", async () => {
  const proposedName = "Shared Proposal";
  const submitted = await payment(third, "Cypress Books");
  const unrelated = await payment(third, "Other Store");
  await admin
    .update(transactions)
    .set({ displayName: proposedName })
    .where(eq(transactions.id, unrelated));
  const submissionId = await submission(third, submitted, proposedName);
  expect((await read(submitted))?.displayName).toBe(proposedName);
  await rejectSubmission(submissionId);
  expect((await read(submitted))?.displayName).toBe("Cypress Books");
  expect((await read(unrelated))?.displayName).toBe(proposedName);
}, 20000);

async function hitsFor(bearer: string, submissionId: string) {
  const queue = REVIEWED.parse(
    dataOf(
      await doors.call("trpc", {
        bearer,
        procedure: "merchants.reviewQueue",
        input: {},
      }),
    ),
  );
  return queue.groups
    .flatMap((group) => group.proposals)
    .find((p) => p.submissionId === submissionId)
    ?.dedupHits.map((hit) => hit.id);
}

test("review matches a submitted subdomain against the registrable domain", async () => {
  await withLocalTotpUser("governance", async ({ enrolTotp }) => {
    const bearer = await enrolTotp();
    const merchantId = await approvedMerchant("Stone Mill", "stone-mill.ie");
    const submissionId = await submitForReview("West Garden", "orders.stone-mill.ie");
    expect(await hitsFor(bearer, submissionId)).toContain(merchantId);
  });
});

test("a country on a new proposal survives approval for later name matches", async () => {
  await withLocalTotpUser("governance", async ({ enrolTotp }) => {
    const bearer = await enrolTotp();
    const canonicalName = "Oak Street Market";
    const submissionId = await submitForReview(canonicalName, null, undefined, "IE");
    const result = dataOf(
      await doors.confirmed("rest", {
        bearer,
        procedure: "merchants.approve",
        input: { ...approveInput, submissionId, canonicalName, pattern: submissionId },
      }),
    );
    const { merchantId } = z.object({ merchantId: z.guid() }).parse(result);
    created.push(merchantId);
    expect((await directoryRow(merchantId))?.countryCodes).toEqual(["IE"]);
    const next = await submitForReview(canonicalName, null, undefined, "IE");
    expect(await hitsFor(bearer, next)).toContain(merchantId);
  });
}, 20000);

test("a missing or decided submission fails before confirmation", async () => {
  await withLocalTotpUser("governance", async ({ enrolTotp }) => {
    const bearer = await enrolTotp();
    const decided = await submitForReview("Aspen Hill", null);
    dataOf(
      await doors.confirmed("rest", {
        bearer,
        procedure: "merchants.reject",
        input: { submissionId: decided },
      }),
    );
    const answers = [];
    for (const submissionId of [crypto.randomUUID(), decided]) {
      for (const decision of ["approve", "reject"]) {
        const answer = await doors.call("rest", {
          bearer,
          procedure: `merchants.${decision}`,
          input: decision === "approve" ? { ...approveInput, submissionId } : { submissionId },
        });
        answers.push(answer.ok ? "success" : [answer.status, answer.refusal.code]);
      }
    }
    expect(answers).toEqual([
      [404, "NOT_FOUND"],
      [404, "NOT_FOUND"],
      [409, "CONFLICT"],
      [409, "CONFLICT"],
    ]);
  });
});

test("[control:B18-MERGE] four Doors confirm a counts-only merge and read back the retired loser", async () => {
  await withLocalTotpUser("governance", async ({ id, enrolTotp }) => {
    const bearer = await enrolTotp();
    for (const door of DOORS) {
      const loserId = await approvedMerchant("Old Pier");
      const winnerId = await approvedMerchant("New Pier");
      const input = { loserId, winnerId };
      const command = { procedure: "merchants.merge", bearer, input };
      const spaceId = owner.spaceId;
      await admin
        .insert(spaceMerchantOverrides)
        .values({ spaceId, merchantId: loserId, displayName: "Hidden pier" });
      const transactionId = await payment(owner, "Pier");
      await admin
        .update(transactions)
        .set({ merchantId: loserId, merchantSource: "exact", merchantConfidence: 95 })
        .where(eq(transactions.id, transactionId));
      const challenge = await doors.call(door, command);
      expect(refusalOf(challenge)).toMatchObject({ code: "CONFIRM_REQUIRED" });
      if (challenge.ok) throw new Error("Missing challenge");
      for (const secret of [spaceId, "Hidden pier", transactionId, id])
        expect(challenge.text).not.toContain(secret);
      expect(challenge.refusal.reason).toContain("fewer than 3");
      expect((await directoryRow(loserId))?.status).toBe("approved");
      const hidden = "fewer than 3";
      expect(dataOf(await doors.confirmed(door, command))).toEqual({
        spaceCount: hidden,
        transactionCount: hidden,
        aliasCount: hidden,
        overrideCount: hidden,
        submissionCount: hidden,
      });
      const queue = REVIEWED.parse(
        dataOf(
          await doors.call(door, {
            procedure: "merchants.reviewQueue",
            bearer,
            input: { view: "directory" },
          }),
        ),
      );
      expect(queue.directory.find((m) => m.id === loserId)?.status).toBe("retired");
      expect(queue.directory.find((m) => m.id === winnerId)?.status).toBe("approved");
      expect(await read(transactionId)).toMatchObject({
        merchantId: winnerId,
        merchantSource: "exact",
        merchantConfidence: 95,
        displayName: "Hidden pier",
      });
      const audit = await admin
        .select()
        .from(platformAuditInPrivate)
        .where(
          and(
            eq(platformAuditInPrivate.targetId, loserId),
            eq(platformAuditInPrivate.door, command.procedure),
          ),
        );
      expect(audit).toMatchObject([
        { adminId: id, spaceId: null, after: { status: "retired", mergedInto: winnerId } },
      ]);
      expect(JSON.stringify(audit)).not.toContain("Hidden pier");
      expect(refusalOf(await doors.call(door, command)).code).toBe("CONFLICT");
    }
  });
}, 30000);

test("[control:B18-TARGET] self, invalid targets, reverse merges and moving an existing winner cannot change a merge", async () => {
  await withLocalTotpUser("governance", async ({ enrolTotp }) => {
    const bearer = await enrolTotp();
    const first = await approvedMerchant("Grove");
    const second = await approvedMerchant("Orchard");
    const third = await approvedMerchant("Garden");
    const call = (loserId: string, winnerId: string) => ({
      procedure: "merchants.merge",
      bearer,
      input: { loserId, winnerId },
    });
    expect(refusalOf(await doors.call("rest", call(first, first.toUpperCase()))).code).toBe(
      "BAD_REQUEST",
    );
    for (const status of ["pending", "rejected", "retired"] as const) {
      const id = crypto.randomUUID();
      created.push(id);
      await admin.insert(merchants).values({ id, slug: id, canonicalName: "Inactive", status });
      for (const command of [call(id, first), call(first, id)])
        expect(refusalOf(await doors.call("rest", command)).code).toBe("CONFLICT");
    }
    dataOf(await doors.confirmed("rest", call(first, second)));
    for (const command of [
      call(second, first),
      call(first, third),
      call(third, first),
      call(second, third),
    ])
      expect(refusalOf(await doors.call("rest", command)).code).toBe("CONFLICT");
    expect(
      refusalOf(
        await doors.call("rest", {
          procedure: "merchants.update",
          bearer,
          input: { merchantId: first, canonicalName: "Return" },
        }),
      ).code,
    ).toBe("NOT_FOUND");
    expect(await directoryRow(first)).toMatchObject({ status: "retired", mergedInto: second });
    expect(await directoryRow(second)).toMatchObject({ status: "approved", mergedInto: null });
  });
}, 20000);

test("[control:B18-LOGOS] merge keeps winner aliases and logos, copies the private WebP and rolls back cleanly", async () => {
  const loserId = await approvedMerchant("Blue Library");
  const winnerId = await approvedMerchant("Green Library");
  const vault = merchantStorage().from("vault");
  const paths = new Set<string>();
  const original = async (spaceId: string, merchantId: string, displayName: string) => {
    const logoPath = `${spaceId}/merchant-logos/${merchantId}/${crypto.randomUUID()}.webp`;
    const file = Buffer.from("UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA", "base64");
    expect((await vault.upload(logoPath, file, { contentType: "image/webp" })).error).toBeNull();
    paths.add(logoPath);
    await admin
      .insert(spaceMerchantOverrides)
      .values({ spaceId, merchantId, displayName, logoPath });
    return logoPath;
  };
  const bytes = async (path: string) => {
    const file = await vault.download(path);
    return file.data ? Buffer.from(await file.data.arrayBuffer()) : null;
  };
  try {
    const keep = await original(owner.spaceId, winnerId, "Keep");
    const discard = await original(owner.spaceId, loserId, "Discard");
    const move = await original(other.spaceId, loserId, "Move");
    const content = await bytes(move);
    expect(content?.toString("ascii", 8, 12)).toBe("WEBP");
    for (const spaceId of [null, owner.spaceId]) {
      const alias = {
        spaceId,
        scope: spaceId ? ("space" as const) : ("global" as const),
        provider: spaceId ? ("manual" as const) : null,
        kind: "exact" as const,
        pattern: "Library",
      };
      await admin.insert(merchantAliases).values([
        { ...alias, merchantId: winnerId, weight: 1 },
        { ...alias, merchantId: loserId, weight: 10 },
        { ...alias, merchantId: loserId, weight: 3, country: "IE" },
        { ...alias, merchantId: loserId, weight: 2, country: "IE" },
      ]);
    }
    await admin.insert(merchantAliases).values({
      spaceId: third.spaceId,
      scope: "space",
      provider: "manual",
      kind: "exact",
      pattern: "Library",
      merchantId: loserId,
      weight: 4,
    });
    const submissionId = crypto.randomUUID();
    await admin.insert(merchantSubmissions).values({
      id: submissionId,
      spaceId: owner.spaceId,
      kind: "correction",
      merchantId: loserId,
      descriptor: "library",
      proposedName: "Blue Library",
    });
    await withLocalTotpUser("governance", async ({ id, enrolTotp }) => {
      const spaceId = await spaceIdOf(db, id);
      const input = { loserId, winnerId };
      let temporary = "";
      let verifiedCopy = false;
      const caller = router({
        rollback: superAdminProcedure("governance").mutation(async ({ ctx }) => {
          await merge(
            { ...ctx, confirmation: { ...ctx.confirmation, confirm: () => {} } },
            input,
            governance,
          );
          const [copy] = await ctx.db
            .select()
            .from(spaceMerchantOverrides)
            .where(
              and(
                eq(spaceMerchantOverrides.spaceId, other.spaceId),
                eq(spaceMerchantOverrides.merchantId, winnerId),
              ),
            );
          if (!copy?.logoPath) throw new Error("No copy");
          temporary = copy.logoPath;
          paths.add(temporary);
          expect(await bytes(temporary)).toEqual(content);
          expect(await bytes(move)).toEqual(content);
          expect(await bytes(discard)).toEqual(content);
          verifiedCopy = true;
          await ctx.db.execute(sql`select 1/0`);
        }),
      }).createCaller(contextFor(db, { kind: "user", userId: id, spaceId, aal: "aal2" }));
      await expect(caller.rollback()).rejects.toThrow("Internal error");
      expect(verifiedCopy).toBe(true);
      expect(temporary).toContain(winnerId);
      expect(await bytes(temporary)).toBeNull();
      for (const path of [keep, discard, move]) expect(await bytes(path)).toEqual(content);
      expect((await directoryRow(loserId))?.status).toBe("approved");
      const merged = () =>
        admin
          .select()
          .from(activities)
          .where(and(eq(activities.type, "merchant_merged"), eq(activities.dedupKey, loserId)));
      expect(await merged()).toHaveLength(0);
      const result = dataOf(
        await doors.confirmed("rest", {
          bearer: await enrolTotp(),
          procedure: "merchants.merge",
          input,
        }),
      );
      expect(result).toMatchObject({ aliasCount: 7, spaceCount: 3, overrideCount: "fewer than 3" });
      const rows = await admin
        .select()
        .from(spaceMerchantOverrides)
        .where(inArray(spaceMerchantOverrides.merchantId, [winnerId, loserId]));
      expect(rows).toHaveLength(2);
      expect(rows.find((r) => r.spaceId === owner.spaceId)).toMatchObject({
        merchantId: winnerId,
        displayName: "Keep",
        logoPath: keep,
      });
      const moved = rows.find((r) => r.spaceId === other.spaceId);
      expect(moved).toMatchObject({ merchantId: winnerId, displayName: "Move" });
      if (!moved?.logoPath) throw new Error("Missing winner logo");
      paths.add(moved.logoPath);
      expect(moved.logoPath).toStartWith(`${other.spaceId}/merchant-logos/${winnerId}/`);
      expect(await bytes(moved.logoPath)).toEqual(content);
      expect(await bytes(keep)).toEqual(content);
      for (const stale of [move, discard]) expect(await bytes(stale)).toBeNull();
      const aliases = await admin
        .select()
        .from(merchantAliases)
        .where(inArray(merchantAliases.merchantId, [winnerId, loserId]));
      expect(aliases.map((a) => a.weight).sort()).toEqual([1, 1, 3, 3, 4]);
      expect(aliases.every((a) => a.merchantId === winnerId)).toBe(true);
      expect(
        (
          await admin
            .select()
            .from(merchantSubmissions)
            .where(eq(merchantSubmissions.id, submissionId))
        )[0]?.merchantId,
      ).toBe(winnerId);
      const audit = await merged();
      expect(audit.map((a) => a.spaceId).sort()).toEqual(
        [owner.spaceId, other.spaceId, third.spaceId].sort(),
      );
      for (const row of audit)
        expect(row).toMatchObject({
          band: "audit",
          actorKind: "platform",
          actorId: null,
          undo: null,
          payload: { loserId, winnerId, skippedTransactionIds: [] },
        });
    });
  } finally {
    if (paths.size) await vault.remove([...paths]);
  }
}, 30000);

test("merge keeps the winner's global alias first, then prefers an active alias over weight", async () => {
  const loserId = await approvedMerchant("North Hall");
  const winnerId = await approvedMerchant("South Hall");
  const alias = { scope: "global", kind: "exact", merchantId: loserId } as const;
  await admin.insert(merchantAliases).values([
    { ...alias, pattern: "Hall", status: "rejected", weight: 10 },
    { ...alias, pattern: "Hall", status: "active", weight: 1 },
    { ...alias, pattern: "Studio", status: "active", weight: 10 },
    { ...alias, pattern: "Studio", merchantId: winnerId, status: "rejected", weight: 1 },
  ]);
  await withLocalTotpUser("governance", async ({ enrolTotp }) => {
    dataOf(
      await doors.confirmed("trpc", {
        procedure: "merchants.merge",
        bearer: await enrolTotp(),
        input: { loserId, winnerId },
      }),
    );
  });
  const aliases = await admin
    .select()
    .from(merchantAliases)
    .where(inArray(merchantAliases.merchantId, [loserId, winnerId]))
    .orderBy(merchantAliases.pattern);
  expect(aliases).toMatchObject([
    { merchantId: winnerId, pattern: "Hall", status: "active", weight: 1 },
    { merchantId: winnerId, pattern: "Studio", status: "rejected", weight: 1 },
  ]);
}, 15000);
