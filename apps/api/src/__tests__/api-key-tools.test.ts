import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";

import { requireDefinition } from "@sumdoor/notifications/registry";
import { sql } from "drizzle-orm";
import { z } from "zod";

import { buildRegistry } from "../api/registry";
import { asService } from "../api/roles";
import { API_KEY_CREATE_RESULT, API_KEY_SUMMARY } from "../services/access/api-keys";
import { send } from "../services/notifications/send";
import { appRouter } from "../trpc/routers/_app";
import { dataOf, type FourDoors, openFourDoors, type Person, refusalOf } from "./four-doors";
import { asServiceRole, openDatabase } from "./harness";

const database = openDatabase();
let doors: FourDoors;
let owner: Person;

beforeAll(async () => {
  doors = await openFourDoors(database);
  owner = await doors.mintPerson("tool-owner", { baseCurrency: "EUR", homeCountry: "IE" });
});

afterAll(async () => {
  await owner.user.drop();
  await doors.close();
  await database.$client.end();
});

function portal(procedure: string, input?: Record<string, unknown>, bearer = owner.jwt) {
  return doors.call("trpc", { bearer, procedure: "developer.apiKeys." + procedure, input });
}

async function createKey(preset: "read" | "all") {
  const result = await portal("create", {
    name: "Monthly reports",
    scopes: [preset],
    expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  });
  return API_KEY_CREATE_RESULT.parse(dataOf(result));
}

async function listed(id: string) {
  const result = dataOf(await portal("list"));
  const listedKey = z
    .array(API_KEY_SUMMARY.strict())
    .parse(result)
    .find((key) => key.id === id);
  if (!listedKey) throw new Error("Missing key summary");
  return listedKey;
}

async function discovery(server: FourDoors, bearer: string) {
  const response = await server.rpc(bearer, { method: "tools/list" });
  const schema = z.object({ result: z.object({ tools: z.array(z.object({ name: z.string() })) }) });
  return schema
    .parse(await response.json())
    .result.tools.map((tool) => tool.name)
    .sort();
}

function callTool(server: FourDoors, bearer: string, name: string) {
  return server.rpc(bearer, { method: "tools/call", params: { name, arguments: {} } });
}

test("[control:KEY-edit] list, discovery and execution agree before, during and after a restriction", async () => {
  const { key, secret } = await createKey("read");
  const id = key.id;
  const state = async (hidden: boolean) => {
    expect(await listed(id)).toMatchObject({
      disabledTools: hidden ? ["profile_get"] : [],
      scopes: key.scopes,
      expiresAt: key.expiresAt,
    });
    expect((await discovery(doors, secret)).includes("profile_get")).toBe(!hidden);
    const response = await callTool(doors, secret, "profile_get");
    expect(response.status).toBe(hidden ? 403 : 200);
    if (hidden) expect(await response.json()).toMatchObject({ code: "FORBIDDEN" });
    else {
      const { result } = z
        .object({
          result: z.object({
            isError: z.boolean().optional(),
            content: z.tuple([z.object({ text: z.string() })]),
          }),
        })
        .parse(await response.json());
      expect(result.isError).toBeUndefined();
      expect(JSON.parse(result.content[0].text)).toMatchObject({ id: owner.user.id });
    }
  };
  await state(false);
  for (const disabledTools of [[" profile_get ", "profile_get"], ["profile_get"], []]) {
    const result = await portal("updateDisabledTools", { id, disabledTools });
    expect(result.ok).toBe(true);
    expect(API_KEY_SUMMARY.strict().parse(dataOf(result))).toEqual(await listed(id));
    await state(disabledTools.length > 0);
  }
  const audits = await asServiceRole(
    database,
    sql`select before, after from private.platform_audit
    where target_id = ${id} and door = 'developer.apiKeys.updateDisabledTools'`,
  );
  expect(audits).toHaveLength(2);
  expect(JSON.stringify(audits)).not.toContain(secret);
  expect([...audits]).toEqual(
    expect.arrayContaining([
      {
        before: { disabledTools: [] },
        after: {
          event: "api_key_tools_updated",
          actorUserId: owner.user.id,
          disabledTools: ["profile_get"],
        },
      },
      {
        before: { disabledTools: ["profile_get"] },
        after: { event: "api_key_tools_updated", actorUserId: owner.user.id, disabledTools: [] },
      },
    ]),
  );
});

test("[control:KEY-cache] another API process sees edits on its next MCP request", async () => {
  const peer = await openFourDoors(database);
  try {
    const { key, secret } = await createKey("read");
    expect(await discovery(peer, secret)).toContain("profile_get");
    for (const hidden of [true, false]) {
      dataOf(
        await portal("updateDisabledTools", {
          id: key.id,
          disabledTools: hidden ? ["profile_get"] : [],
        }),
      );
      expect((await discovery(peer, secret)).includes("profile_get")).toBe(!hidden);
      expect((await callTool(peer, secret, "profile_get")).status).toBe(hidden ? 403 : 200);
    }
  } finally {
    await peer.close();
  }
});

test("[control:KEY-presets] preset grants match every eligible Door and never grant administration", async () => {
  const registry = buildRegistry(appRouter);
  for (const preset of ["read", "all"] as const) {
    const { key, secret } = await createKey(preset);
    expect(
      key.scopes.some(
        (scope) =>
          scope.endsWith(".admin") || scope === "billing.write" || scope === "profile.delete",
      ),
    ).toBe(false);
    const expected: string[] = [];
    for (const door of registry) {
      const scope: string = door.scope;
      const allowed =
        !scope.endsWith(".admin") &&
        scope !== "billing.write" &&
        scope !== "profile.delete" &&
        (preset === "all" || door.type === "query");
      expect(key.scopes.includes(scope)).toBe(allowed);
      if (allowed && door.mcp) expected.push(door.mcp.tool);
    }
    expect(await discovery(doors, secret)).toEqual(expected.sort());
    if (preset === "read") {
      const denied = await callTool(doors, secret, "transactions_create");
      expect(denied.status).toBe(403);
      expect(await denied.json()).toMatchObject({
        code: "SCOPE_REQUIRED",
        requiredScope: "transactions.write",
      });
    }
  }
});

test("[control:KEY-refuse] invalid, foreign, expired and revoked edits change nothing", async () => {
  const { key, secret } = await createKey("read");
  const input = { id: key.id, disabledTools: ["profile_get"] };
  const edit = "updateDisabledTools";
  const unknown = ["profile_get", "unknown_tool"];
  const create = await portal("create", {
    name: "Invalid",
    scopes: ["read"],
    disabledTools: unknown,
  });
  const update = await portal(edit, { ...input, disabledTools: unknown });
  expect(refusalOf(update)).toEqual(refusalOf(create));
  expect(update).toMatchObject({ status: 400 });
  for (const invalid of [
    { id: key.id },
    { ...input, scopes: ["all"] },
    { ...input, disabledTools: [" "] },
  ]) {
    expect(await portal(edit, invalid)).toMatchObject({ status: 400 });
  }
  expect(await portal(edit, input, secret)).toMatchObject({ status: 403 });
  const other = await doors.mintPerson("other-key-owner", {
    baseCurrency: "CAD",
    homeCountry: "CA",
  });
  try {
    const foreign = await portal(edit, input, other.jwt);
    expect(foreign).toMatchObject({ status: 403 });
    expect(refusalOf(foreign)).toEqual(
      refusalOf(await portal(edit, { ...input, id: crypto.randomUUID() }, other.jwt)),
    );
    expect(JSON.stringify(foreign)).not.toContain(key.id);
    const [mismatch] = await asServiceRole(
      database,
      sql`insert into private.api_keys
      (user_id,space_id,name,hash,hint,scopes) values
      (${owner.user.id},${other.spaceId},'Mismatched owner',gen_random_uuid()::text,'0000','{profile.read}') returning id`,
    );
    const mismatchedId = z.uuid().parse(mismatch?.id);
    for (const bearer of [owner.jwt, other.jwt]) {
      expect(await portal(edit, { ...input, id: mismatchedId }, bearer)).toMatchObject({
        status: 403,
      });
      expect(JSON.stringify(dataOf(await portal("list", undefined, bearer)))).not.toContain(
        mismatchedId,
      );
    }
  } finally {
    await other.user.drop();
  }
  expect(await listed(key.id)).toEqual({ ...key, lastUsedAt: expect.any(String) });
  dataOf(await portal("revoke", { id: key.id }));
  expect(await portal(edit, input)).toMatchObject({ status: 403 });
  expect((await listed(key.id)).disabledTools).toEqual([]);
  const expired = await createKey("read");
  await asServiceRole(
    database,
    sql`update private.api_keys set expires_at = now() where id = ${expired.key.id}`,
  );
  expect(await portal(edit, { ...input, id: expired.key.id })).toMatchObject({ status: 403 });
  expect((await listed(expired.key.id)).disabledTools).toEqual([]);
});

test("[control:KEY-notice] one locked security email on create, none on edit or replay", async () => {
  expect(requireDefinition("api_key_created")).toMatchObject({
    class: "security",
    email: "locked_on",
    push: "off",
  });
  const person = await doors.mintPerson("key-notice", { homeCountry: "DE", baseCurrency: "EUR" });
  try {
    const { key, secret } = API_KEY_CREATE_RESULT.parse(
      dataOf(await portal("create", { name: "Private key name", scopes: ["read"] }, person.jwt)),
    );
    const outbox = () =>
      asServiceRole(
        database,
        sql`select d.id, d.channel, d.status, a.type from public.notification_deliveries d
       join public.activities a on d.activity_id = a.id where d.space_id = ${person.spaceId}`,
      );
    const profile = await doors.call("trpc", { procedure: "profile.get", bearer: person.jwt });
    const { email } = z.object({ email: z.email() }).parse(dataOf(profile));
    const pending = await outbox();
    expect([...pending]).toEqual([
      { id: expect.any(String), channel: "email", status: "pending", type: "api_key_created" },
    ]);
    const deliveryId = z.uuid().parse(pending[0]?.id);
    const deliver = () =>
      send(deliveryId, (run) => asService(database, "read write", run), {
        SUMDOOR_APP_URL: "https://app.example.test",
        SUMDOOR_API_URL: "https://api.example.test",
        RESEND_API_KEY: "test",
        SUMDOOR_EMAIL_LINK_SECRET: crypto.randomUUID(),
      });
    const network = spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ id: deliveryId }));
    try {
      await deliver();
      await deliver();
      expect(network).toHaveBeenCalledTimes(1);
      const body = String(network.mock.calls[0]?.[1]?.body);
      expect(JSON.parse(body)).toMatchObject({
        to: email,
        subject: "A new API key was created",
        headers: {},
      });
      for (const value of [
        "unsubscribe",
        key.name,
        key.prefix,
        secret,
        key.id,
        person.spaceId,
        person.user.id,
        deliveryId,
      ]) {
        expect(body.toLowerCase()).not.toContain(value.toLowerCase());
      }
    } finally {
      network.mockRestore();
    }
    dataOf(
      await portal(
        "updateDisabledTools",
        { id: key.id, disabledTools: ["profile_get"] },
        person.jwt,
      ),
    );
    expect([...(await outbox())]).toEqual([
      { id: deliveryId, channel: "email", status: "sent", type: "api_key_created" },
    ]);
    const edits = await asServiceRole(
      database,
      sql`select band,actor_id,payload from public.activities
      where space_id=${person.spaceId} and type='api_key_tools_updated'`,
    );
    expect([...edits]).toEqual([
      {
        band: "audit",
        actor_id: person.user.id,
        payload: { keyId: key.id, disabledTools: ["profile_get"] },
      },
    ]);
  } finally {
    await person.user.drop();
  }
});
