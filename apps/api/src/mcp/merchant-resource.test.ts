import { afterAll, beforeAll, expect, test } from "bun:test";

import { merchants } from "@sumdoor/db/schema";
import { eq, inArray } from "drizzle-orm";

import {
  dataOf,
  type FourDoors,
  openFourDoors,
  type Person,
  readResource,
} from "../__tests__/four-doors";
import { loginAs, openDatabase } from "../__tests__/harness";

const db = openDatabase();
const admin = openDatabase(loginAs("postgres", "postgres"));
const id = crypto.randomUUID();
const uri = `sumdoor://merchants/${id}`;
const hidden = (["pending", "rejected", "retired"] as const).map((status) => ({
  id: crypto.randomUUID(),
  slug: crypto.randomUUID(),
  canonicalName: "Hidden proposal",
  status,
}));
const canonicalName = "001 Café + Tea & Co";
const displayName = "Private Orchard";
let doors: FourDoors, owner: Person, other: Person, reader: string;

beforeAll(async () => {
  doors = await openFourDoors(db);
  const home = { baseCurrency: "EUR", homeCountry: "IE" };
  owner = await doors.mintPerson("resource-owner", home);
  other = await doors.mintPerson("resource-other", home);
  reader = await doors.mintKey(owner, ["merchants.read"]);
  await admin
    .insert(merchants)
    .values([{ id, slug: id, canonicalName, status: "approved" }, ...hidden]);
  dataOf(
    await doors.call("rest", {
      bearer: owner.jwt,
      procedure: "merchants.override",
      input: { merchantId: id, displayName },
    }),
  );
});

afterAll(async () => {
  await owner?.user.drop();
  await other?.user.drop();
  await admin.delete(merchants).where(inArray(merchants.id, [id, ...hidden.map((row) => row.id)]));
  await doors?.close();
  await db.$client.end();
  await admin.$client.end();
});

const read = (bearer: string) => readResource(doors, bearer, uri);

test("[control:B18-RESOURCE] discovery and direct reads share the tool's approved, private projection", async () => {
  expect(await doors.resource(reader, "resources/templates/list")).toMatchObject({
    result: {
      resourceTemplates: [
        {
          uriTemplate: "sumdoor://merchants/{id}",
          name: "merchants_get",
          mimeType: "application/json",
        },
      ],
    },
  });
  const list = await doors.resource(reader, "resources/list");
  expect(list).toMatchObject({
    result: {
      resources: expect.arrayContaining([expect.objectContaining({ name: canonicalName, uri })]),
    },
  });
  expect(JSON.stringify(list)).not.toContain(displayName);
  for (const { id } of hidden) expect(JSON.stringify(list)).not.toContain(id);
  for (const bearer of [owner.jwt, reader, other.jwt]) {
    const resource = await read(bearer);
    expect(resource).toEqual(
      dataOf(await doors.call("mcp", { bearer, procedure: "merchants.get", input: { id } })),
    );
    const name = bearer === other.jwt ? canonicalName : displayName;
    expect(resource).toMatchObject({
      id,
      displayName: name,
      privateName: bearer === other.jwt ? null : displayName,
      logo: { kind: "monogram", name },
    });
  }
});

test("[control:B18-HIDDEN] a missing read Scope or disabled get hides discovery and refuses a direct read", async () => {
  for (const bearer of [
    await doors.mintKey(owner, ["merchants.write"]),
    await doors.mintKey(owner, ["merchants.read"], ["merchants_get"]),
  ]) {
    expect(await doors.resource(bearer, "resources/templates/list")).toMatchObject({
      error: { code: -32601 },
    });
    expect(await doors.resource(bearer, "resources/list")).toMatchObject({
      error: { code: -32601 },
    });
    const denied = await doors.rpc(bearer, { method: "resources/read", params: { uri } });
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ requiredScope: "merchants.read" });
  }
  const noSearch = await doors.mintKey(owner, ["merchants.read"], ["merchants_search"]);
  expect(await doors.resource(noSearch, "resources/list")).toMatchObject({
    result: { resources: [] },
  });
  expect(await read(noSearch)).toMatchObject({ id, displayName });
});

test("unapproved, invalid, unknown and foreign IDs give the same missing resource error", async () => {
  for (const value of [
    ...hidden.map((row) => row.id),
    "not-an-id",
    crypto.randomUUID(),
    other.spaceId,
  ]) {
    const missing = `sumdoor://merchants/${value}`;
    const result = await doors.resource(reader, "resources/read", missing);
    expect(result).toMatchObject({ error: { code: -32602, data: { uri: missing } } });
    expect(result).not.toHaveProperty("result");
    expect(JSON.stringify(result)).not.toContain("Hidden proposal");
  }
});

test("a takedown suppresses the logo on the resource and tool", async () => {
  await admin.update(merchants).set({ takedown: true }).where(eq(merchants.id, id));
  try {
    const resource = await read(reader);
    expect(resource).toMatchObject({ displayName, logo: { kind: "monogram", takenDown: true } });
    expect(resource).toEqual(
      dataOf(
        await doors.call("mcp", { bearer: reader, procedure: "merchants.get", input: { id } }),
      ),
    );
  } finally {
    await admin.update(merchants).set({ takedown: false }).where(eq(merchants.id, id));
  }
});
