import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { crc32 } from "node:zlib";

import type { Db } from "@sumdoor/db/queries/db";
import {
  accounts,
  activities,
  importBatches,
  merchantAliases,
  merchants,
  merchantSubmissions,
  spaceMerchantOverrides,
  spaces,
  transactions,
} from "@sumdoor/db/schema";
import { LOGO_UPLOAD_MAX_BYTES, NORMALIZED_CONFIDENCE } from "@sumdoor/merchants";
import { createClient } from "@supabase/supabase-js";
import { and, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";

import {
  dataOf,
  type DoorName,
  DOORS,
  type FourDoors,
  openFourDoors,
  type Person,
  readResource,
  refusalOf,
} from "../../../__tests__/four-doors";
import { contextFor, loginAs, openDatabase, userPrincipal } from "../../../__tests__/harness";
import { afterMutation } from "../../../api/after-mutation";
import { createCallerFactory, router, spaceProcedure } from "../../../trpc/init";
import { jobDispatcherOf } from "../../jobs/dispatcher-of";
import { assignRows } from "../../ledger/merchant-patches";
import { assignMerchant } from "../merchants";
import { overrideMerchant } from "../overrides";

const api = openDatabase();
const admin = openDatabase(loginAs("postgres", "postgres"));
const merchantId = crypto.randomUUID();
const secondMerchantId = crypto.randomUUID();
const pendingId = crypto.randomUUID();
const mergedId = crypto.randomUUID();
const singleCountry = crypto.randomUUID();
const multipleCountries = crypto.randomUUID();
const noCountries = crypto.randomUUID();
const accountId = crypto.randomUUID();
const home = { homeCountry: "IE", baseCurrency: "EUR" };
let correctionKey: string;
let doors: FourDoors, owner: Person, other: Person, bearer: string, readOnly: string;
const env = z
  .object({ SUPABASE_URL: z.url(), SUPABASE_SECRET_KEY: z.string().min(1) })
  .parse(process.env);
const vault = createClient(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY).storage.from("vault");
const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
beforeAll(async () => {
  doors = await openFourDoors(api);
  owner = await doors.mintPerson("picker", home);
  other = await doors.mintPerson("different", home);
  bearer = await doors.mintKey(owner, ["merchants.read", "merchants.write", "transactions.read"]);
  correctionKey = await doors.mintKey(owner, ["merchants.write", "notifications.write"]);
  readOnly = await doors.mintKey(owner, ["merchants.read"]);
  await admin.insert(accounts).values({
    spaceId: owner.spaceId,
    id: accountId,
    name: "Synthetic",
    kind: "checking",
    classification: "asset",
    currency: "EUR",
    manual: true,
  });
  await admin.insert(merchants).values([
    {
      id: merchantId,
      slug: merchantId,
      canonicalName: "Cedar Orchard",
      domain: "cedar-orchard.ie",
      countryCodes: ["IE"],
      status: "approved",
    },
    {
      id: secondMerchantId,
      slug: secondMerchantId,
      canonicalName: "Juniper Roasters",
      countryCodes: ["IE"],
      status: "approved",
    },
    {
      id: singleCountry,
      slug: singleCountry,
      canonicalName: "Station North",
      countryCodes: ["GB"],
      status: "approved",
    },
    {
      id: multipleCountries,
      slug: multipleCountries,
      canonicalName: "Station West",
      countryCodes: ["GB", "US"],
      status: "approved",
    },
    {
      id: noCountries,
      slug: noCountries,
      canonicalName: "Station East",
      countryCodes: [],
      status: "approved",
    },
    {
      id: pendingId,
      slug: pendingId,
      canonicalName: "Cedar Orchard Pending",
      countryCodes: ["IE"],
      status: "pending",
    },
    {
      id: mergedId,
      slug: mergedId,
      canonicalName: "Former Orchard",
      status: "retired",
      mergedInto: merchantId,
    },
  ]);
});
afterAll(async () => {
  if (owner) {
    const rows = await admin
      .select({ path: spaceMerchantOverrides.logoPath })
      .from(spaceMerchantOverrides)
      .where(eq(spaceMerchantOverrides.spaceId, owner.spaceId));
    const paths = rows.flatMap((row) => row.path ?? []);
    if (paths.length) await vault.remove(paths);
  }
  await owner?.user.drop();
  await other?.user.drop();
  await admin
    .delete(merchants)
    .where(
      inArray(merchants.id, [
        merchantId,
        secondMerchantId,
        pendingId,
        mergedId,
        singleCountry,
        multipleCountries,
        noCountries,
      ]),
    );
  await doors?.close();
  await api.$client.end();
  await admin.$client.end();
});
async function payment(
  rawDescription: string,
  lockedFields: string[] = [],
  importBatchId?: string,
) {
  const id = crypto.randomUUID();
  await admin.insert(transactions).values({
    id,
    spaceId: owner.spaceId,
    accountId,
    rawDescription,
    lockedFields,
    displayName: "Original",
    currency: "EUR",
    status: "posted",
    amountMinor: -101,
    bookedDate: "2026-10-30",
    manual: !importBatchId,
    importBatchId,
  });
  return id;
}
test("[control:B18-READ] only approved hits reach the picker", async () => {
  for (const door of DOORS) {
    const results = dataOf(
      await doors.call(door, {
        bearer: readOnly,
        procedure: "merchants.search",
        input: { query: "Cedar Orchard" },
      }),
    );
    expect(results).toContainEqual(
      expect.objectContaining({ id: merchantId, displayName: "Cedar Orchard" }),
    );
    expect(JSON.stringify(results)).not.toContain(pendingId);
  }
});
test("[control:B18-RESOURCE] merchants.search without a query lists approved Merchants on every Door", async () => {
  const displayName = "My station";
  dataOf(
    await doors.call("trpc", {
      bearer: other.jwt,
      procedure: "merchants.override",
      input: { merchantId: singleCountry, displayName },
    }),
  );
  for (const door of DOORS) {
    const browse = async (bearer: string) =>
      dataOf(await doors.call(door, { bearer, procedure: "merchants.search", input: {} }));
    const hits = await browse(other.jwt);
    expect(hits).toContainEqual(
      expect.objectContaining({ id: singleCountry, displayName, privateName: displayName }),
    );
    for (const id of [pendingId, mergedId])
      expect(hits).not.toContainEqual(expect.objectContaining({ id }));
    expect(await browse(readOnly)).toContainEqual(
      expect.objectContaining({
        id: singleCountry,
        displayName: "Station North",
        privateName: null,
      }),
    );
  }
});

test("[control:B18-SCOPES] read and write grants are independent on every Door", async () => {
  const input = { merchantId: noCountries, displayName: "Café + Tea & Co" };
  const writeOnly = await doors.mintKey(owner, ["merchants.write"]);
  for (const door of DOORS) {
    expect(
      dataOf(
        await doors.call(door, {
          bearer: writeOnly,
          procedure: "merchants.override",
          input,
          requestId: crypto.randomUUID(),
        }),
      ),
    ).toMatchObject({ displayName: input.displayName });
    for (const query of [
      { procedure: "merchants.search", input: { query: input.displayName } },
      { procedure: "merchants.get", input: { id: noCountries } },
    ]) {
      expect(refusalOf(await doors.call(door, { bearer: writeOnly, ...query }))).toEqual({
        code: "SCOPE_REQUIRED",
        requiredScope: "merchants.read",
      });
      const read = async (bearer: string) => dataOf(await doors.call(door, { bearer, ...query }));
      const own = await read(owner.jwt);
      expect(await read(readOnly)).toEqual(own);
      const visible = { id: noCountries, displayName: input.displayName };
      if (query.procedure === "merchants.search") {
        expect(own).toMatchObject([visible]);
        expect(await read(other.jwt)).toEqual([]);
      } else {
        expect(own).toMatchObject(visible);
        expect(await read(other.jwt)).toMatchObject({
          displayName: "Station East",
          privateName: null,
        });
      }
    }
  }
});

test("[control:B18-ASSIGN] assignment protects evidence, respects locked matches, and Undo restores the whole correction", async () => {
  const id = await payment("SQ *ORCHARD LANE");
  const similar = await payment("ORCHARD LANE", ["display_name", "country_code", "flow_type"]);
  const locked = await payment("ORCHARD LANE", ["merchant_id"]);
  const input = { transactionId: id, merchantId, applyToSimilar: true };
  for (const door of DOORS) {
    const procedure = "merchants.assign";
    expect(refusalOf(await doors.call(door, { bearer: other.jwt, procedure, input })).code).toBe(
      "FORBIDDEN",
    );
    expect(refusalOf(await doors.call(door, { bearer: readOnly, procedure, input })).code).toBe(
      "SCOPE_REQUIRED",
    );
    expect(
      dataOf(
        await doors.call(door, {
          bearer: correctionKey,
          procedure,
          input,
          requestId: crypto.randomUUID(),
        }),
      ),
    ).toMatchObject({ merchantId, count: 2 });
    const read = async (id: string) =>
      dataOf(await doors.call(door, { bearer, procedure: "transactions.get", input: { id } }));
    expect(await read(id)).toMatchObject({
      merchantId,
      displayName: "Cedar Orchard",
      lockedFields: expect.arrayContaining([
        "merchant_id",
        "merchant_source",
        "merchant_confidence",
      ]),
      logo: { kind: "monogram" },
    });
    expect(await read(similar)).toMatchObject({
      merchantId,
      displayName: "Original",
      lockedFields: ["display_name", "country_code", "flow_type"],
    });
    expect(await read(locked)).toMatchObject({ merchantId: null });
    const [event] = await admin
      .select()
      .from(activities)
      .where(and(eq(activities.spaceId, owner.spaceId), eq(activities.type, "merchant_assigned")))
      .orderBy(desc(activities.createdAt))
      .limit(1);
    if (!event) throw new Error("No assignment Activity");
    dataOf(
      await doors.confirmed(door, {
        bearer: owner.jwt,
        procedure: "activities.undo",
        input: { id: event.id },
        requestId: crypto.randomUUID(),
      }),
    );
    expect(await read(id)).toMatchObject({
      merchantId: null,
      displayName: "Original",
      lockedFields: [],
    });
    expect(await read(similar)).toMatchObject({ merchantId: null, displayName: "Original" });
    expect(
      await admin.select().from(merchantAliases).where(eq(merchantAliases.spaceId, owner.spaceId)),
    ).toEqual([]);
  }
});

async function expectBadInput(
  procedure: string,
  input: Record<string, unknown>,
  transports: readonly DoorName[] = DOORS,
) {
  for (const door of transports) {
    const response = await doors.call(door, { bearer: owner.jwt, procedure, input });
    expect(refusalOf(response).code).toBe("BAD_REQUEST");
    if (door === "rest" || door === "trpc") expect(response).toMatchObject({ status: 400 });
  }
}

for (const [kind, value] of [
  ["NUL", "A\u0000B"],
  ["unpaired surrogate", "A\ud800B"],
  ["invisible name", "\u200b"],
] as const) {
  test("override refuses " + kind, async () => {
    await expectBadInput("merchants.override", { merchantId, displayName: value });
  });
  for (const locked of [false, true]) {
    test(
      "proposal refuses " + kind + (locked ? " with a name lock" : " without a lock"),
      async () => {
        const transactionId = await payment("Market", locked ? ["display_name"] : []);
        await expectBadInput("merchants.submit", {
          transactionId,
          consent: true,
          proposedName: value,
        });
      },
    );
  }
  if (kind === "invisible name") continue;
  test("search refuses " + kind, async () => {
    // URLSearchParams replaces lone surrogates before a REST or CLI query reaches the API.
    await expectBadInput(
      "merchants.search",
      { query: value },
      kind === "unpaired surrogate" ? ["trpc", "mcp"] : DOORS,
    );
  });
  test("submission refuses an NSI id with " + kind, async () => {
    await expectBadInput("merchants.submit", {
      transactionId: await payment("Market"),
      consent: true,
      proposedName: "Market",
      nsiId: value,
    });
  });
}

test("[control:B18-CONSENT] only a disclosed proposal reaches review and the suggested name takes no lock", async () => {
  const procedure = "merchants.submit";
  const transactionId = await payment("SQ *CEDAR ORCHARD");
  const input = {
    transactionId,
    proposedName: "Cedar Orchard",
    domain: "www.cedar-orchard.ie",
    consent: true,
    country: "IE",
  };
  for (const door of DOORS) {
    expect(
      refusalOf(await doors.call(door, { bearer, procedure, input: { ...input, consent: false } }))
        .code,
    ).toBe("BAD_REQUEST");
    expect(refusalOf(await doors.call(door, { bearer: readOnly, procedure, input })).code).toBe(
      "SCOPE_REQUIRED",
    );
    expect(refusalOf(await doors.call(door, { bearer: other.jwt, procedure, input })).code).toBe(
      "FORBIDDEN",
    );
    const answer = dataOf(await doors.call(door, { bearer: correctionKey, procedure, input }));
    expect(answer).toMatchObject({
      displayName: "Cedar Orchard",
      dedupHits: [{ id: merchantId, canonicalName: "Cedar Orchard" }],
    });
    expect(
      dataOf(
        await doors.call(door, {
          bearer,
          procedure: "transactions.get",
          input: { id: transactionId },
        }),
      ),
    ).toMatchObject({ displayName: "Cedar Orchard", lockedFields: [] });
  }
  const rows = await admin
    .select()
    .from(merchantSubmissions)
    .where(eq(merchantSubmissions.spaceId, owner.spaceId));
  expect(rows).toHaveLength(4);
  expect(rows[0]).toMatchObject({
    descriptor: "cedar orchard",
    domain: "cedar-orchard.ie",
    country: null,
    evidence: null,
    status: "open",
  });
  const locked = await payment("Cedar Market", ["display_name"]);
  expect(
    dataOf(
      await doors.call("rest", { bearer, procedure, input: { ...input, transactionId: locked } }),
    ),
  ).toMatchObject({ displayName: "Original" });
});

test("[control:B18-PRIVATE-LOGO] both upload forms stay private, clean up and respect takedowns", async () => {
  const procedure = "merchants.override";
  for (const door of DOORS) {
    const call = (args: Record<string, unknown>) =>
      doors.call(door, {
        bearer,
        procedure,
        requestId: crypto.randomUUID(),
        input: { merchantId, ...args },
      });
    const get = (bearer: string) =>
      doors
        .call(door, { bearer, procedure: "merchants.get", input: { id: merchantId } })
        .then(dataOf);
    expect(
      refusalOf(
        await doors.call(door, { bearer: readOnly, procedure, input: { merchantId, file: png } }),
      ).code,
    ).toBe("SCOPE_REQUIRED");
    const uploadPath = `${owner.spaceId}/uploads/${crypto.randomUUID()}`;
    const upload = async (path: string, bytes: Buffer) =>
      expect((await vault.upload(path, bytes, { contentType: "image/png" })).error).toBeNull();
    const foreign = `${other.spaceId}/uploads/${crypto.randomUUID()}`;
    await upload(foreign, Buffer.from(png, "base64"));
    try {
      for (const bad of [
        {},
        { file: "!invalid" },
        { file: png, uploadPath },
        { uploadPath: foreign },
        { uploadPath: `${owner.spaceId}/uploads/..` },
      ]) {
        expect(refusalOf(await call(bad)).code).toBe("BAD_REQUEST");
      }
      expect((await vault.download(foreign)).data?.size).toBe(Buffer.from(png, "base64").length);
    } finally {
      await vault.remove([foreign]);
    }
    expect(dataOf(await call({ displayName: "My Orchard" }))).toMatchObject({
      displayName: "My Orchard",
    });
    dataOf(await call({ file: png }));
    expect(await get(bearer)).toMatchObject({
      displayName: "My Orchard",
      logo: { kind: "private" },
    });
    expect(await get(other.jwt)).toMatchObject({
      displayName: "Cedar Orchard",
      logo: { kind: "monogram" },
    });
    if (door === "mcp") {
      const uri = `sumdoor://merchants/${merchantId}`;
      const resource = (token: string) => readResource(doors, token, uri);
      expect(await resource(readOnly)).toMatchObject({
        displayName: "My Orchard",
        logo: { kind: "private", src: expect.stringContaining(owner.spaceId) },
      });
      expect(await resource(other.jwt)).toEqual(await get(other.jwt));
    }
    await upload(uploadPath, Buffer.from("not a logo"));
    expect(refusalOf(await call({ uploadPath })).code).toBe("BAD_REQUEST");
    expect((await vault.download(uploadPath)).data).toBeNull();
    expect(await get(bearer)).toMatchObject({ logo: { kind: "private" } });
    await upload(uploadPath, Buffer.from(png, "base64"));
    dataOf(await call({ uploadPath }));
    expect((await vault.download(uploadPath)).data).toBeNull();
    await admin.update(merchants).set({ takedown: true }).where(eq(merchants.id, merchantId));
    expect(await get(bearer)).toMatchObject({
      displayName: "My Orchard",
      logo: { kind: "monogram", takenDown: true },
    });
    await admin.update(merchants).set({ takedown: false }).where(eq(merchants.id, merchantId));
  }
}, 20000);

for (const status of [400, 404, 401, 403, 500, 502, 503, 504, 204, "network"] as const) {
  test(`Vault read failure (${status}) only discards a missing upload`, async () => {
    const uploadPath = `${owner.spaceId}/uploads/${crypto.randomUUID()}`;
    const original = globalThis.fetch;
    let tempDeleted = false;
    const storage = async (...[input, init]: Parameters<typeof fetch>) => {
      if (String(input).endsWith(`/vault/${uploadPath}`) && (init?.method ?? "GET") === "GET") {
        if (status === "network") throw new Error("Vault read failed");
        return new Response(status === 204 ? null : "Storage error", { status });
      }
      if (init?.method === "DELETE" && String(init.body).includes(uploadPath)) {
        tempDeleted = true;
        return new Response("[]", { status: 200 });
      }
      return original(input, init);
    };
    const network = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(storage, { preconnect: original.preconnect }),
    );
    try {
      const response = await doors.call("rest", {
        bearer: owner.jwt,
        procedure: "merchants.override",
        input: { merchantId, uploadPath },
        requestId: crypto.randomUUID(),
      });
      expect({ response, tempDeleted }).toMatchObject(
        status === 400 || status === 404
          ? {
              response: { status: 400, refusal: { code: "BAD_REQUEST", reason: "invalid_logo" } },
              tempDeleted: true,
            }
          : {
              response: {
                status: 503,
                refusal: { code: "SERVICE_UNAVAILABLE", reason: "logo_storage" },
              },
              tempDeleted: false,
            },
      );
    } finally {
      network.mockRestore();
    }
  });
}

for (const declared of [true, false]) {
  test(
    "an oversized Vault upload stops " + (declared ? "at the header" : "at the first excess byte"),
    async () => {
      const uploadPath = `${owner.spaceId}/uploads/${crypto.randomUUID()}`;
      expect((await vault.upload(uploadPath, Buffer.from(png, "base64"))).error).toBeNull();
      let reads = 0;
      let cancelled = false;
      const body = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            reads++;
            controller.enqueue(new Uint8Array(reads === 1 ? LOGO_UPLOAD_MAX_BYTES : 1));
            if (reads === 3) controller.close();
          },
          cancel() {
            cancelled = true;
          },
        },
        { highWaterMark: 0 },
      );
      const original = globalThis.fetch;
      const requests: { encoding: string | null; redirect: RequestInit["redirect"] }[] = [];
      const read = async (...[input, init]: Parameters<typeof fetch>) => {
        if (!String(input).endsWith(`/vault/${uploadPath}`) || (init?.method ?? "GET") !== "GET") {
          return original(input, init);
        }
        requests.push({
          encoding: new Headers(init?.headers).get("Accept-Encoding"),
          redirect: init?.redirect,
        });
        return new Response(body, {
          headers: declared ? { "Content-Length": String(LOGO_UPLOAD_MAX_BYTES + 2) } : {},
        });
      };
      const network = spyOn(globalThis, "fetch").mockImplementation(
        Object.assign(read, { preconnect: original.preconnect }),
      );
      try {
        const response = await doors.call("rest", {
          bearer: owner.jwt,
          procedure: "merchants.override",
          input: { merchantId, uploadPath },
        });
        expect(response).toMatchObject({
          status: 400,
          refusal: { code: "BAD_REQUEST", reason: "invalid_logo" },
        });
      } finally {
        network.mockRestore();
      }
      expect((await vault.download(uploadPath)).data).toBeNull();
      expect({ reads, cancelled }).toEqual({ reads: declared ? 0 : 2, cancelled: true });
      expect(requests).toEqual([{ encoding: "identity", redirect: "error" }]);
    },
  );
}

function logoAtSize(bytes: number) {
  const pixel = Buffer.from(png, "base64");
  const text = Buffer.alloc(bytes - pixel.length, 65);
  text.writeUInt32BE(text.length - 12);
  text.write("tEXtComment\0", 4);
  text.writeUInt32BE(crc32(text.subarray(4, -4)), text.length - 4);
  return Buffer.concat([pixel.subarray(0, -12), text, pixel.subarray(-12)]).toString("base64");
}

test("a 1 MiB Vault upload succeeds once and the missing upload is then refused", async () => {
  const uploadPath = `${owner.spaceId}/uploads/${crypto.randomUUID()}`;
  const bytes = Buffer.from(logoAtSize(LOGO_UPLOAD_MAX_BYTES), "base64");
  expect((await vault.upload(uploadPath, bytes, { contentType: "image/png" })).error).toBeNull();
  const save = () =>
    doors.call("rest", {
      bearer: owner.jwt,
      procedure: "merchants.override",
      input: { merchantId, uploadPath },
      requestId: crypto.randomUUID(),
    });
  expect(dataOf(await save())).toMatchObject({ logo: { kind: "private" } });
  expect(await save()).toMatchObject({
    status: 400,
    refusal: { code: "BAD_REQUEST", reason: "invalid_logo" },
  });
});

test("every Door admits a 1 MiB file and refuses one extra decoded byte", async () => {
  const full = logoAtSize(LOGO_UPLOAD_MAX_BYTES);
  const tooLarge = logoAtSize(LOGO_UPLOAD_MAX_BYTES + 1);
  expect(full.length).toBe(tooLarge.length);
  for (const door of DOORS) {
    const save = (file: string) =>
      doors.call(door, {
        bearer,
        procedure: "merchants.override",
        input: { merchantId, file },
        requestId: crypto.randomUUID(),
      });
    expect(dataOf(await save(full))).toMatchObject({ logo: { kind: "private" } });
    expect(refusalOf(await save(tooLarge)).code).toBe("BAD_REQUEST");
  }
}, 20000);

async function logoPath(db: Db) {
  const [row] = await db
    .select({ path: spaceMerchantOverrides.logoPath })
    .from(spaceMerchantOverrides)
    .where(
      and(
        eq(spaceMerchantOverrides.spaceId, owner.spaceId),
        eq(spaceMerchantOverrides.merchantId, merchantId),
      ),
    );
  if (!row?.path) throw new Error("Missing private logo");
  return row.path;
}

async function logoBytes(path: string) {
  const { data, error } = await vault.download(path);
  if (error) throw error;
  return Buffer.from(await data.arrayBuffer());
}

for (const concurrent of [false, true]) {
  test(
    concurrent
      ? "[control:B18-LOGO-RACE] a delayed rollback keeps the next committed logo"
      : "a rollback after a Vault write restores the exact previous logo and name",
    async () => {
      const webp = "UklGRiYAAABXRUJQVlA4TBoAAAAvL8AFAA8Q87//8x8OxILJ/KUz6I7of1Q4AQ==";
      const save = async (displayName: string, file: string) =>
        dataOf(
          await doors.call("rest", {
            bearer,
            procedure: "merchants.override",
            requestId: crypto.randomUUID(),
            input: { merchantId, displayName, file },
          }),
        );
      await save("Original name", png);
      const original = await logoPath(admin);
      const before = await logoBytes(original);
      let failedPath = "";
      let uploaded = false;
      let committed = original;
      let expected = before;
      const fixture = createCallerFactory(
        router({
          replace: spaceProcedure.mutation(async ({ ctx }) => {
            await overrideMerchant(
              ctx.db,
              ctx.principal.spaceId,
              { merchantId, displayName: "Failed replacement", file: webp },
              ctx,
            );
            failedPath = await logoPath(ctx.db);
            uploaded = !(await logoBytes(failedPath)).equals(before);
            if (concurrent)
              ctx.onRollback(async () => {
                await save("New name", webp);
                committed = await logoPath(admin);
                expected = await logoBytes(committed);
              });
            throw new Error("Synthetic transaction failure");
          }),
        }),
      );
      const caller = fixture(contextFor(api, userPrincipal(owner.user.id, owner.spaceId)));
      await expect(caller.replace()).rejects.toThrow();
      expect(uploaded).toBe(true);
      expect(await logoPath(admin)).toBe(committed);
      if (concurrent) expect(expected).not.toEqual(before);
      expect(await logoBytes(committed)).toEqual(expected);
      expect(failedPath).not.toBe(committed);
      expect((await vault.download(failedPath)).data).toBeNull();
      if (concurrent) expect((await vault.download(original)).data).toBeNull();
      expect(
        dataOf(
          await doors.call("rest", {
            bearer,
            procedure: "merchants.get",
            input: { id: merchantId },
          }),
        ),
      ).toMatchObject({
        displayName: concurrent ? "New name" : "Original name",
        logo: { kind: "private" },
      });
    },
  );
}

test("[control:B18-DUPLICATES] QID, NSI, domain and shared-country similarities rank approved hits only", async () => {
  const transactionId = await payment("SQ *LINDEN");
  const ids = [
    crypto.randomUUID(),
    crypto.randomUUID(),
    crypto.randomUUID(),
    crypto.randomUUID(),
  ] as const;
  const [qid, nsi, name, foreign] = ids;
  const wikidataId = "Q" + Math.floor(Date.now());
  await admin.insert(merchants).values([
    { id: qid, slug: qid, status: "approved", canonicalName: "QID", wikidataId },
    { id: nsi, slug: nsi, status: "approved", canonicalName: "NSI", nsiId: nsi },
    { id: name, slug: name, status: "approved", canonicalName: "Linden", countryCodes: ["IE"] },
    {
      id: foreign,
      slug: foreign,
      status: "approved",
      canonicalName: "Linden",
      countryCodes: ["FR"],
    },
  ]);
  try {
    const result = dataOf(
      await doors.call("rest", {
        bearer,
        procedure: "merchants.submit",
        input: {
          transactionId,
          proposedName: "Linden",
          country: "IE",
          domain: "shop.cedar-orchard.ie",
          nsiId: nsi,
          wikidataId,
          consent: true,
        },
      }),
    );
    expect(result).toMatchObject({
      dedupHits: [{ id: qid }, { id: nsi }, { id: merchantId }, { id: name }],
    });
  } finally {
    await admin.delete(merchants).where(inArray(merchants.id, [...ids]));
  }
});

const aliasesFor = (pattern: string) =>
  admin
    .select()
    .from(merchantAliases)
    .where(and(eq(merchantAliases.spaceId, owner.spaceId), eq(merchantAliases.pattern, pattern)));
async function assign(
  transactionId: string,
  merchantId: string,
  applyToSimilar = false,
  door: DoorName = "rest",
) {
  const requestId = crypto.randomUUID();
  const result = dataOf(
    await doors.call(door, {
      bearer: correctionKey,
      procedure: "merchants.assign",
      requestId,
      input: { transactionId, merchantId, applyToSimilar },
    }),
  );
  return { event: await assignmentEvent(requestId), result };
}
async function assignmentEvent(requestId: string) {
  const [event] = await admin
    .select()
    .from(activities)
    .where(
      and(
        eq(activities.spaceId, owner.spaceId),
        eq(activities.correlationId, requestId),
        eq(activities.type, "merchant_assigned"),
      ),
    );
  if (!event) throw new Error("No assignment Activity");
  return event;
}
const undo = (id: string, door: DoorName = "rest") =>
  doors.confirmed(door, {
    bearer: correctionKey,
    procedure: "activities.undo",
    input: { id },
    requestId: crypto.randomUUID(),
  });

for (const provider of ["csv", "manual"] as const) {
  test(`a Space correction remembers a foreign Merchant for later ${provider} payments until Undo`, async () => {
    const { spaceId } = owner;
    const pattern = `harbour kiosk ${provider}`;
    const nextPayment = async () => {
      if (provider === "manual") return { transactionId: await payment(pattern) };
      const importBatchId = crypto.randomUUID();
      await admin.insert(importBatches).values({
        spaceId,
        accountId,
        id: importBatchId,
        source: "csv",
        fileSha256: "1".repeat(64),
        status: "completed",
        signage: "outflow_negative",
      });
      return { transactionId: await payment(pattern, [], importBatchId), importBatchId };
    };
    const enrichNext = async () => {
      const { transactionId, importBatchId } = await nextPayment();
      const source = importBatchId ? { importBatchId } : { transactionId };
      await jobDispatcherOf(api).dispatchNow("ledger.enrich", { spaceId, ...source });
      const [row] = await admin
        .select({
          merchantId: transactions.merchantId,
          merchantSource: transactions.merchantSource,
          countryCode: transactions.countryCode,
          countrySource: transactions.countrySource,
          countryConfidence: transactions.countryConfidence,
        })
        .from(transactions)
        .where(eq(transactions.id, transactionId));
      return row;
    };
    await admin.update(spaces).set({ homeCountry: "GB" }).where(eq(spaces.id, spaceId));
    try {
      const { transactionId } = await nextPayment();
      expect(await countryOf(transactionId)).toMatchObject({
        countryCode: null,
        countrySource: null,
      });
      const { event } = await assign(transactionId, merchantId, false, "trpc");
      expect(await aliasesFor(pattern)).toMatchObject([{ merchantId, provider, country: "GB" }]);
      expect(await enrichNext()).toMatchObject({
        merchantId,
        merchantSource: "normalized",
        countryCode: "IE",
        countrySource: "merchant",
        countryConfidence: NORMALIZED_CONFIDENCE,
      });
      dataOf(await undo(event.id, "trpc"));
      expect(await aliasesFor(pattern)).toEqual([]);
      expect(await enrichNext()).toMatchObject({
        merchantId: null,
        merchantSource: "descriptor",
        countryCode: null,
        countrySource: null,
      });
    } finally {
      await admin
        .update(spaces)
        .set({ homeCountry: home.homeCountry })
        .where(eq(spaces.id, spaceId));
    }
  });
}

for (const [pattern, repeatSecond, reuse] of [
  ["deadlock cafe", false, false],
  ["two tx cafe", true, false],
  ["reuse cafe", false, true],
] as const) {
  test("alias rotation restores assignments in reverse order at " + pattern, async () => {
    const paymentAtCafe = () => payment("SQ *" + pattern.toUpperCase());
    const first = await paymentAtCafe();
    const second = await paymentAtCafe();
    const third = repeatSecond ? second : await paymentAtCafe();
    const state = async (id: string) =>
      admin
        .select({
          merchantId: transactions.merchantId,
          displayName: transactions.displayName,
          lockedFields: transactions.lockedFields,
        })
        .from(transactions)
        .where(eq(transactions.id, id));
    const original = await state(first);
    const one = await assign(first, merchantId);
    const [alias] = await aliasesFor(pattern);
    if (!alias) throw new Error("No Space alias");
    expect(alias.merchantId).toBe(merchantId);
    const two = await assign(second, secondMerchantId);
    expect(await aliasesFor(pattern)).toMatchObject([
      { id: alias.id, merchantId: secondMerchantId },
    ]);
    const beforeThird = await state(third);
    const three = await assign(third, merchantId);
    const thirdAlias = await aliasesFor(pattern);
    expect(thirdAlias).toMatchObject([{ id: alias.id, merchantId }]);
    const assignments = [one, two, three];
    expect(await undo(two.event.id)).toMatchObject({
      status: 409,
      refusal: { code: "CONFLICT", reason: "undo_stale" },
    });
    if (reuse) {
      expect(await undo(one.event.id)).toMatchObject({
        status: 409,
        refusal: { code: "CONFLICT", reason: "undo_stale" },
      });
      const fourth = await paymentAtCafe();
      const four = await assign(fourth, merchantId);
      assignments.push(four);
      expect(await undo(three.event.id)).toMatchObject({
        status: 409,
        refusal: { code: "CONFLICT", reason: "undo_stale" },
      });
      expect(await aliasesFor(pattern)).toEqual(thirdAlias);
      expect(four.event.undo).toMatchObject({ alias: null });
      dataOf(await undo(four.event.id));
      expect(await state(fourth)).toEqual(original);
      expect(await aliasesFor(pattern)).toEqual(thirdAlias);
    }
    dataOf(await undo(three.event.id));
    expect(await state(third)).toEqual(beforeThird);
    expect(await aliasesFor(pattern)).toMatchObject([{ merchantId: secondMerchantId }]);
    dataOf(await undo(two.event.id));
    expect(await state(second)).toEqual(original);
    expect(await aliasesFor(pattern)).toMatchObject([{ merchantId }]);
    dataOf(await undo(one.event.id));
    expect(await state(first)).toEqual(original);
    expect(await aliasesFor(pattern)).toEqual([]);
    for (const { event } of assignments) {
      expect(event.payload).toMatchObject({ alias: { id: alias.id } });
    }
  });
}

for (const oldestFirst of [true, false]) {
  test("shared alias Undo, " + (oldestFirst ? "oldest first" : "newest first"), async () => {
    const pattern = oldestFirst ? "bay market" : "hill market";
    const first = await payment("SQ *" + pattern.toUpperCase());
    const second = await payment(pattern);
    const aliases = () => aliasesFor(pattern);
    const assigned = () =>
      admin
        .select({
          id: transactions.id,
          merchantId: transactions.merchantId,
          lockedFields: transactions.lockedFields,
        })
        .from(transactions)
        .where(inArray(transactions.id, [first, second]))
        .orderBy(transactions.id);
    const older = await assign(first, merchantId);
    const original = await aliases();
    expect(original).toMatchObject([{ merchantId }]);
    const similar = oldestFirst ? null : await payment(pattern);
    const newer = await assign(second, merchantId, !!similar);
    expect(newer.result).toMatchObject({ count: similar ? 2 : 1 });
    const both = await assigned();
    expect(both.map((row) => row.merchantId)).toEqual([merchantId, merchantId]);
    if (oldestFirst) {
      const attempt = await undo(older.event.id);
      expect(await aliases()).toEqual(original);
      expect(attempt).toMatchObject({
        status: 409,
        refusal: { code: "CONFLICT", reason: "undo_stale" },
      });
      expect(await assigned()).toEqual(both);
    }
    expect(newer.event.undo).toMatchObject({ alias: null });
    dataOf(await undo(newer.event.id));
    expect(await aliases()).toEqual(original);
    expect(await assigned()).toContainEqual({ id: second, merchantId: null, lockedFields: [] });
    if (similar) {
      expect(
        dataOf(
          await doors.call("trpc", {
            bearer,
            procedure: "transactions.get",
            input: { id: similar },
          }),
        ),
      ).toMatchObject({ merchantId: null, displayName: "Original" });
    }
    dataOf(await undo(older.event.id));
    expect(await aliases()).toEqual([]);
    expect(await assigned()).toMatchObject([
      { merchantId: null, lockedFields: [] },
      { merchantId: null, lockedFields: [] },
    ]);
  });
}

test("a later edit prevents partial Undo of the alias and similar Transactions", async () => {
  const transactionId = await payment("Harbour Books");
  const similar = await payment("SQ *HARBOUR BOOKS");
  const input = { transactionId, merchantId, applyToSimilar: true };
  expect(
    dataOf(
      await doors.call("rest", {
        bearer,
        procedure: "merchants.assign",
        input,
        requestId: crypto.randomUUID(),
      }),
    ),
  ).toMatchObject({ count: 2 });
  const [event] = await admin
    .select()
    .from(activities)
    .where(and(eq(activities.spaceId, owner.spaceId), eq(activities.type, "merchant_assigned")))
    .orderBy(desc(activities.createdAt))
    .limit(1);
  if (!event) throw new Error("No correction to undo");
  await admin
    .update(transactions)
    .set({ displayName: "Later edit" })
    .where(eq(transactions.id, similar));
  const undo = await doors.confirmed("rest", {
    bearer: owner.jwt,
    procedure: "activities.undo",
    input: { id: event.id },
    requestId: crypto.randomUUID(),
  });
  expect(refusalOf(undo)).toMatchObject({ code: "CONFLICT", reason: "undo_stale" });
  const rows = await admin
    .select()
    .from(transactions)
    .where(inArray(transactions.id, [transactionId, similar]));
  expect(rows.map((row) => row.merchantId)).toEqual([merchantId, merchantId]);
  expect(rows.find((row) => row.id === similar)?.displayName).toBe("Later edit");
  expect(
    await admin.select().from(merchantAliases).where(eq(merchantAliases.spaceId, owner.spaceId)),
  ).toMatchObject([{ merchantId, pattern: "harbour books" }]);
});

test("[control:B18-NAME-SEARCH] Transaction search finds only visible private Nice names", async () => {
  const unlocked = await payment("Local cafe");
  const locked = await payment("Nearby cafe", ["display_name"]);
  await admin
    .update(transactions)
    .set({ displayName: "Personal Coffee Note" })
    .where(eq(transactions.id, locked));
  await assign(unlocked, secondMerchantId);
  await assign(locked, secondMerchantId);
  for (const [token, displayName] of [
    [bearer, "Vélvet Roastery Private"],
    [other.jwt, "Distant Station"],
  ] as const) {
    dataOf(
      await doors.call("rest", {
        bearer: token,
        procedure: "merchants.override",
        input: { merchantId: secondMerchantId, displayName },
        requestId: crypto.randomUUID(),
      }),
    );
  }
  const search = async (query: string) =>
    dataOf(
      await doors.call("rest", {
        bearer,
        procedure: "transactions.search",
        input: { query },
      }),
    );
  expect(await search("Personal Coffee")).toMatchObject({
    data: { items: [{ id: locked, displayName: "Personal Coffee Note" }] },
  });
  expect(await search("Distant Station")).toEqual({ state: "empty" });
  for (const query of ["Velvet Roastery", "ROASTERY VÉLVET", "Roasteri"]) {
    expect(await search(query)).toMatchObject({
      data: { items: [{ id: unlocked, displayName: "Vélvet Roastery Private" }] },
    });
  }
});

test("[control:B18-ALIAS-ORDER] delayed Activity insertion preserves assignment order", async () => {
  const pattern = "orchid kiosk";
  const transactionId = await payment(pattern);
  const second = await payment(pattern);
  const requestId = crypto.randomUUID();
  const reuseId = crypto.randomUUID();
  const fixture = createCallerFactory(
    router({
      assignFirst: spaceProcedure.mutation(async ({ ctx }) => {
        const { event } = await assignMerchant(
          ctx.db,
          owner.spaceId,
          {
            transactionId,
            merchantId,
            applyToSimilar: false,
          },
          assignRows,
        );
        ctx.onAfterCommit(async () => {
          dataOf(
            await doors.call("rest", {
              bearer: correctionKey,
              procedure: "merchants.assign",
              requestId: reuseId,
              input: { transactionId: second, merchantId },
            }),
          );
        });
        afterMutation(ctx, [event]);
        return transactionId;
      }),
    }),
  );
  await fixture({
    ...contextFor(api, userPrincipal(owner.user.id, owner.spaceId)),
    requestId,
  }).assignFirst();
  const first = await assignmentEvent(requestId);
  const reuse = await assignmentEvent(reuseId);
  expect(Date.parse(reuse.createdAt)).toBeLessThan(Date.parse(first.createdAt));
  expect(await undo(first.id)).toMatchObject({
    status: 409,
    refusal: { code: "CONFLICT", reason: "undo_stale" },
  });
  const payload = z.object({ alias: z.object({ revision: z.string().regex(/^[0-9]+$/) }) });
  expect(BigInt(payload.parse(reuse.payload).alias.revision)).toBeGreaterThan(
    BigInt(payload.parse(first.payload).alias.revision),
  );
  expect(await aliasesFor(pattern)).toMatchObject([{ merchantId }]);
  dataOf(await undo(reuse.id));
  expect(await aliasesFor(pattern)).toMatchObject([{ merchantId }]);
  dataOf(await undo(first.id));
  expect(await aliasesFor(pattern)).toEqual([]);
});

async function countryOf(id: string) {
  const [row] = await admin
    .select({
      countryCode: transactions.countryCode,
      countrySource: transactions.countrySource,
      countryConfidence: transactions.countryConfidence,
    })
    .from(transactions)
    .where(eq(transactions.id, id));
  if (!row) throw new Error("Missing Transaction");
  return row;
}

for (const [target, name] of [
  [multipleCountries, "multiple countries"],
  [noCountries, "no countries"],
] as const) {
  test(
    "[control:B18-ASSIGN-COUNTRY] Undo restores country evidence after a correction to " + name,
    async () => {
      const id = await payment("Cafe with " + name);
      await assign(id, singleCountry, false, "trpc");
      const before = await countryOf(id);
      expect(before).toEqual({
        countryCode: "GB",
        countrySource: "merchant",
        countryConfidence: 100,
      });
      const correction = await assign(id, target, false, "trpc");
      expect(await countryOf(id)).toEqual({
        countryCode: null,
        countrySource: null,
        countryConfidence: null,
      });
      dataOf(await undo(correction.event.id, "trpc"));
      expect(await countryOf(id)).toEqual(before);
    },
  );
}

test("a correction preserves provider evidence and each country lock", async () => {
  for (const lock of [null, "country_code", "country_source", "country_confidence"]) {
    const id = await payment("Country evidence " + lock, lock ? [lock] : []);
    const countrySource = lock ? "merchant" : "provider_location";
    const evidence = { countryCode: "GB", countrySource, countryConfidence: 89 } as const;
    await admin
      .update(transactions)
      .set({
        merchantId: singleCountry,
        merchantSource: "normalized",
        merchantConfidence: 90,
        ...evidence,
      })
      .where(eq(transactions.id, id));
    const correction = await assign(id, noCountries, false, "trpc");
    expect(await countryOf(id)).toEqual(evidence);
    dataOf(await undo(correction.event.id, "trpc"));
    expect(await countryOf(id)).toEqual(evidence);
  }
});
