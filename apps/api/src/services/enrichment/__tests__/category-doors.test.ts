import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { categoryColour } from "@sumdoor/categories";
import { sql } from "drizzle-orm";
import { z } from "zod";

import {
  categoryRowsOf,
  dataOf,
  DOORS,
  type FourDoors,
  openFourDoors,
  type Person,
  refusalOf,
} from "../../../__tests__/four-doors";
import { asServiceRole, openDatabase, userPrincipal } from "../../../__tests__/harness";
import { CONFIRM_TOKEN_HEADER } from "../../../api/confirm";
import { buildRegistry } from "../../../api/registry";
import { rlsContextStatement } from "../../../api/roles";
import { createApp } from "../../../app";
import { MAX_LIST_RESPONSE_CHARS } from "../../../mcp/limits";
import { appRouter } from "../../../trpc/routers/_app";
import { CATEGORIES_READ, CATEGORY, type Category } from "../categories";

const database = openDatabase();
const FORBIDDEN = { code: "FORBIDDEN" };
const NO_PARENT = {
  code: "BAD_REQUEST",
  reason: "parentId: no Category that this one can go under has this id",
};
const IN_USE = { code: "CONFLICT", reason: "category_in_use" };
const TAKEN = { code: "CONFLICT", reason: "category_exists" };

type Input = Readonly<Record<string, unknown>>;

let doors: FourDoors;
const people: Person[] = [];

async function person(label: string, homeCountry: string | null = "GB"): Promise<Person> {
  const home = homeCountry === null ? null : { homeCountry, baseCurrency: "GBP" };
  const minted = await doors.mintPerson(`categories-${label}`, home);
  people.push(minted);
  return minted;
}

beforeAll(async () => {
  doors = await openFourDoors(database);
});
afterAll(async () => {
  for (const { user } of people) await user.drop();
  await doors.close();
  await database.$client.end();
});

const onTrpc = (who: Person, procedure: string, input: Input = {}) =>
  doors.call("trpc", { bearer: who.jwt, procedure, input });

const created = async (who: Person, input: Input) =>
  CATEGORY.parse(dataOf(await onTrpc(who, "categories.create", input)));

const updated = async (who: Person, input: Input) =>
  CATEGORY.parse(dataOf(await onTrpc(who, "categories.update", input)));

const deleted = async (who: Person, id: string) =>
  dataOf(
    await doors.confirmed("trpc", {
      bearer: who.jwt,
      procedure: "categories.delete",
      input: { id },
    }),
  );

async function listed(who: Person, input: Input = {}): Promise<readonly Category[]> {
  const read = CATEGORIES_READ.parse(dataOf(await onTrpc(who, "categories.list", input)));
  return read.state === "ready" ? read.data : [];
}

async function seeded(slug: string): Promise<string> {
  const [row] = await asServiceRole(
    database,
    sql`select id from public.categories where slug = ${slug} and space_id is null`,
  );
  return z.object({ id: z.string() }).parse(row).id;
}

const LISTED = z.object({
  data: z.array(CATEGORY),
  meta: z.object({ truncated: z.literal(true), returnedItems: z.number() }).optional(),
});

describe("categories.list", () => {
  const namesIn = async (who: Person) => new Set((await listed(who)).map(({ name }) => name));

  test("offers the global tree of the home country, and only the untagged one with no country", async () => {
    const offers = async (label: string, country: string | null) => {
      const names = await namesIn(await person(label, country));
      return [names.has("Council tax"), names.has("Property tax"), names.has("Taxes")];
    };
    expect([
      await offers("gb", "GB"),
      await offers("us", "US"),
      await offers("jp", "JP"),
      await offers("none", null),
    ]).toEqual([
      [true, false, true],
      [false, true, true],
      [false, false, true],
      [false, false, true],
    ]);
  });

  test("a seeded Category reads its source label, its derived colour and no labels field", async () => {
    const who = await person("shape");
    const answer = dataOf(await onTrpc(who, "categories.list"));
    const telecom = (await listed(who)).find(({ slug }) => slug === "telecom");
    expect(telecom).toEqual({
      id: await seeded("telecom"),
      parentId: null,
      slug: "telecom",
      name: "Phone, internet & TV",
      icon: "router",
      colour: categoryColour("telecom"),
      colourChosen: false,
      flowTypeDefault: "essential_regular",
      system: false,
      seeded: true,
    });
    expect(JSON.stringify(answer)).not.toContain("labels");
  });

  test("an own Category under a seeded parent of another country brings that parent and its ancestors", async () => {
    const who = await person("foreign-parent");
    const parentId = await seeded("property-tax");
    const own = await created(who, { name: "Holiday home", parentId });
    const list = await listed(who);
    const at = (id: string) => list.findIndex((category) => category.id === id);
    expect(list[at(parentId)]?.name).toBe("Property tax");
    expect(at(await seeded("taxes"))).toBeLessThan(at(parentId));
    expect(at(parentId)).toBeLessThan(at(own.id));
    expect(list.filter(({ name }) => name === "HOA dues")).toEqual([]);
  });

  test("every Category follows its parent, once, and siblings go by name without regard to case", async () => {
    const who = await person("order");
    const top = await created(who, { name: "aaa top" });
    for (const name of ["b", "A", "c"]) await created(who, { name, parentId: top.id });
    const list = await listed(who);
    const seen = new Set<string>();
    for (const { id, parentId } of list) {
      expect(parentId === null || seen.has(parentId)).toBe(true);
      seen.add(id);
    }
    expect(seen.size).toBe(list.length);
    expect(list.slice(0, 4).map(({ name }) => name)).toEqual(["aaa top", "A", "b", "c"]);
  });

  test("[control:B10-S5-LIST-REACH] seeded splits the list in two, so MCP can read past its response limit", async () => {
    const who = await person("limit");
    const key = await doors.mintKey(who, ["all"]);
    expect(dataOf(await onTrpc(who, "categories.list", { seeded: false }))).toEqual({
      state: "empty",
    });
    for (let index = 0; index < 12; index += 1) {
      await created(who, { name: `Own Category number ${index}` });
    }
    const all = await listed(who);
    const parts = [await listed(who, { seeded: true }), await listed(who, { seeded: false })];
    expect(parts.map((part) => part.length)).toEqual([all.length - 12, 12]);
    expect(JSON.stringify({ state: "ready", data: all }).length).toBeGreaterThan(
      MAX_LIST_RESPONSE_CHARS,
    );
    for (const door of DOORS) {
      const read = async (own: boolean) =>
        dataOf(
          await doors.call(door, {
            bearer: key,
            procedure: "categories.list",
            input: { seeded: own },
          }),
        );
      expect([door, await read(true), await read(false)]).toEqual([
        door,
        { state: "ready", data: parts[0] },
        { state: "ready", data: parts[1] },
      ]);
    }
  });
});

test("past the MCP limit each part of the list is cut and says so, and REST gives it in full", async () => {
  const OWN = 120;
  const who = await person("own-limit");
  const key = await doors.mintKey(who, ["all"]);
  await database.transaction(async (tx) => {
    await tx.execute(rlsContextStatement(userPrincipal(who.user.id, who.spaceId)));
    await tx.execute(sql`insert into public.categories (space_id, name)
      select ${who.spaceId}, 'Own Category number ' || n from generate_series(1, ${OWN}::int) n`);
  });
  for (const slug of ["estimated-tax", "hoa-dues", "property-tax"]) {
    await created(who, { name: `Under ${slug}`, parentId: await seeded(slug) });
  }
  const listOver = async (door: "mcp" | "rest", isSeeded: boolean) =>
    LISTED.parse(
      dataOf(
        await doors.call(door, {
          bearer: key,
          procedure: "categories.list",
          input: { seeded: isSeeded },
        }),
      ),
    );
  for (const isSeeded of [true, false]) {
    const cut = await listOver("mcp", isSeeded);
    const full = await listOver("rest", isSeeded);
    expect(cut.meta).toEqual({ truncated: true, returnedItems: cut.data.length });
    expect(full.meta).toBeUndefined();
    expect(cut.data).toEqual(full.data.slice(0, cut.data.length));
    expect(cut.data.length).toBeLessThan(full.data.length);
    expect(cut.data.length).toBeGreaterThan(80);
  }
  const list = buildRegistry(appRouter).find(({ path }) => path === "categories.list");
  expect(list?.mcp?.description).toContain(
    "holds about 100 Categories, and a truncated part has no next page",
  );
});

describe("read-back on the four Doors", () => {
  test.each(DOORS)(
    "[control:B10-S5-READ-BACK] a create, an update and a delete over %s read back the same on every Door",
    async (writer) => {
      const who = await person(`readback-${writer}`);
      const key = await doors.mintKey(who, ["all"]);
      const readEverywhere = async (expected: Category[]) => {
        for (const door of DOORS) {
          const answer = dataOf(
            await doors.call(door, { bearer: key, procedure: "categories.list" }),
          );
          const { data } = z
            .object({ state: z.literal("ready"), data: z.array(CATEGORY) })
            .parse(answer);
          expect([door, data.filter((category) => !category.seeded)]).toEqual([door, expected]);
        }
      };
      const write = async (procedure: string, input: Input) =>
        dataOf(await doors.confirmed(writer, { bearer: key, procedure, input }));

      const parentId = await seeded("pets");
      const made = CATEGORY.parse(
        await write("categories.create", {
          name: "  Vet bills ",
          parentId,
          icon: "paw-print",
          colour: "chart-3",
          flowTypeDefault: "essential_regular",
        }),
      );
      expect(made).toEqual({
        id: made.id,
        parentId,
        slug: "vet-bills",
        name: "Vet bills",
        icon: "paw-print",
        colour: "chart-3",
        colourChosen: true,
        flowTypeDefault: "essential_regular",
        system: false,
        seeded: false,
      });
      await readEverywhere([made]);

      const changed = CATEGORY.parse(
        await write("categories.update", {
          id: made.id,
          name: "Vet",
          parentId: null,
          icon: null,
          colour: null,
          flowTypeDefault: null,
        }),
      );
      const expected = {
        ...made,
        name: "Vet",
        parentId: null,
        icon: null,
        colour: categoryColour("vet-bills"),
        colourChosen: false,
        flowTypeDefault: null,
      };
      expect(changed).toEqual(expected);
      await readEverywhere([expected]);

      expect(await write("categories.delete", { id: made.id })).toEqual({ id: made.id });
      await readEverywhere([]);
    },
  );

  test("the CLI flags write each field, clear the ones that take null and split the list", async () => {
    const who = await person("cli");
    const key = await doors.mintKey(who, ["all"]);
    const run = (command: string, ...values: string[]) =>
      doors.cli(key, ["--json", ...command.split(" "), ...values]);
    const pets = await seeded("pets");
    const made = CATEGORY.parse(
      JSON.parse(
        (
          await run(
            "categories create --name Vet --icon paw-print --colour chart-2 --flow-type-default essential_regular --parent-id",
            pets,
          )
        ).stdout,
      ),
    );
    expect(made).toMatchObject({
      name: "Vet",
      parentId: pets,
      icon: "paw-print",
      colour: "chart-2",
    });
    const cleared = await run(
      "categories update --no-parent-id --no-icon --no-colour --no-flow-type-default --id",
      made.id,
    );
    const top = {
      ...made,
      parentId: null,
      icon: null,
      colour: categoryColour("vet"),
      colourChosen: false,
      flowTypeDefault: null,
    };
    expect(JSON.parse(cleared.stdout)).toEqual(top);
    expect(JSON.parse((await run("categories list --seeded false")).stdout)).toEqual({
      state: "ready",
      data: [top],
    });

    const previewed = await run("--dry-run categories delete --id", made.id);
    expect(JSON.parse(previewed.stdout)).toEqual({
      dryRun: true,
      method: "DELETE",
      path: `/v1/categories/${made.id}`,
      effect: "Deletes the Category “Vet”. No other Category, Transaction or Split uses it.",
    });
    expect(await categoryRowsOf(database, who.spaceId)).toHaveLength(1);

    const declined = await run("categories delete --id", made.id);
    expect([declined.exitCode, declined.stdout]).toEqual([4, ""]);
    expect(await categoryRowsOf(database, who.spaceId)).toHaveLength(1);
    const done = await run("--yes categories delete --id", made.id);
    expect(JSON.parse(done.stdout)).toEqual({ id: made.id });
  });
});

describe("names and parents", () => {
  let who: Person;
  let other: Person;

  beforeAll(async () => {
    who = await person("rules");
    other = await person("rules-other");
  });

  test("a name taken under the same parent answers 409, and is free under another parent or beside a seeded one", async () => {
    const parentId = await seeded("pets");
    await created(who, { name: "Food", parentId });
    const top = await created(who, { name: "Food" });
    const second = await created(who, { name: "Toys" });
    await created(who, { name: "Pets" });
    for (const name of ["food", "  FOOD  ", "Food\t"]) {
      expect(refusalOf(await onTrpc(who, "categories.create", { name }))).toEqual(TAKEN);
      expect(refusalOf(await onTrpc(who, "categories.create", { name, parentId }))).toEqual(TAKEN);
      expect(refusalOf(await onTrpc(who, "categories.update", { id: second.id, name }))).toEqual(
        TAKEN,
      );
    }
    expect(refusalOf(await onTrpc(who, "categories.update", { id: top.id, parentId }))).toEqual(
      TAKEN,
    );
    expect((await updated(who, { id: top.id, name: "FOOD" })).name).toBe("FOOD");
  });

  test("a name in Greek letters only is accepted, and its slug is its id", async () => {
    const made = await created(who, { name: "Φαγητό" });
    expect(made).toMatchObject({ slug: made.id, name: "Φαγητό" });
  });

  test("a rename keeps the slug and the derived colour", async () => {
    const made = await created(who, { name: "First words" });
    expect(await updated(who, { id: made.id, name: "Other words" })).toEqual({
      ...made,
      name: "Other words",
    });
  });

  test("[control:B10-S5-ONE-400] a missing, foreign, own and descendant parentId answer one body on every Door", async () => {
    const root = await created(who, { name: "Root" });
    const child = await created(who, { name: "Child", parentId: root.id });
    const grandchild = await created(who, { name: "Grandchild", parentId: child.id });
    const foreign = await created(other, { name: "Foreign" });
    const key = await doors.mintKey(who, ["all"]);
    const before = await categoryRowsOf(database, who.spaceId);
    for (const door of DOORS) {
      const bodies = new Set<string>();
      const refuse = async (procedure: string, input: Input) => {
        const answer = await doors.call(door, { bearer: key, procedure, input, requestId: "same" });
        expect(refusalOf(answer)).toEqual(NO_PARENT);
        bodies.add(
          answer.ok ? "" : answer.text.replace(/"requestId":"[^"]+"/, "").replace(procedure, ""),
        );
      };
      for (const parentId of [crypto.randomUUID(), foreign.id, root.id, child.id, grandchild.id]) {
        await refuse("categories.update", { id: root.id, parentId });
      }
      for (const parentId of [crypto.randomUUID(), foreign.id]) {
        await refuse("categories.create", { name: "New", parentId });
      }
      expect([door, bodies.size]).toEqual([door, 1]);
    }
    expect(await categoryRowsOf(database, who.spaceId)).toEqual(before);
  });

  test.each([
    ["a blank name", { name: " \t" }, /^name: /],
    ["a name of invisible characters", { name: "\u200b" }, /^name: /],
    ["a name with a NUL character", { name: "a\u0000b" }, /^name: /],
    ["a name with a terminal escape", { name: "a\u001b[2J" }, /^name: /],
    ["a name with half a surrogate pair", { name: "a\ud800" }, /^name: /],
    [
      "a name the index cannot hold",
      { name: Array.from({ length: 400 }, () => crypto.randomUUID()).join("") },
      /^name: the name is too long$/,
    ],
    ["an icon that is no lucide name", { icon: "<svg>" }, /^icon: /],
    ["a hex colour", { colour: "#ff0000" }, /^colour: /],
    ["a Flow type that is no Category default", { flowTypeDefault: "transfer" }, /^flowType/],
    ["system", { system: true }, /system/],
    ["a slug", { slug: "mine" }, /slug/],
  ])("refuses %s with 400 and writes nothing", async (_case, fields, reason) => {
    const { id } = await created(who, { name: `Target ${crypto.randomUUID()}` });
    const before = await categoryRowsOf(database, who.spaceId);
    for (const [procedure, input] of [
      ["categories.create", { name: "Refused", ...fields }],
      ["categories.update", { id, ...fields }],
    ] as const) {
      expect(refusalOf(await onTrpc(who, procedure, input))).toEqual({
        code: "BAD_REQUEST",
        reason: expect.stringMatching(reason),
      });
    }
    expect(await categoryRowsOf(database, who.spaceId)).toEqual(before);
  });

  test("an update that names no field answers 400", async () => {
    const { id } = await created(who, { name: "No field" });
    expect(refusalOf(await onTrpc(who, "categories.update", { id }))).toEqual({
      code: "BAD_REQUEST",
      reason: expect.stringContaining("name at least one of"),
    });
  });
});

describe("categories.delete", () => {
  let who: Person;
  let key: string;

  beforeAll(async () => {
    who = await person("delete");
    key = await doors.mintKey(who, ["all"]);
  });

  test.each(DOORS)(
    "[control:B10-S5-CONFIRM] over %s the first call deletes nothing and states the effect",
    async (door) => {
      const { id } = await created(who, { name: `Tea & "cake" ${door}` });
      const answer = await doors.call(door, {
        bearer: key,
        procedure: "categories.delete",
        input: { id },
      });
      expect(refusalOf(answer)).toEqual({
        code: "CONFIRM_REQUIRED",
        reason: `Deletes the Category “Tea & "cake" ${door}”. No other Category, Transaction or Split uses it.`,
      });
      if (door === "trpc" || door === "rest") {
        expect(answer).toMatchObject({
          status: 412,
          confirmToken: expect.stringMatching(/^sumdoor_cfm_/),
        });
      }
      expect((await listed(who, { seeded: false })).map((row) => row.id)).toContain(id);
    },
  );

  test("a token of one Category deletes no other one", async () => {
    const [first, second] = [
      await created(who, { name: "First" }),
      await created(who, { name: "Second" }),
    ];
    const call = { bearer: key, procedure: "categories.delete" };
    const asked = await doors.call("rest", { ...call, input: { id: first.id } });
    const confirmToken = asked.ok ? undefined : asked.confirmToken;
    const replayed = await doors.call("rest", { ...call, input: { id: second.id }, confirmToken });
    expect(refusalOf(replayed).code).toBe("CONFIRM_REQUIRED");
    const ids = (await listed(who, { seeded: false })).map((row) => row.id);
    expect(ids).toEqual(expect.arrayContaining([first.id, second.id]));
  });

  test("[control:B10-S5-IN-USE] a Category that a child, a Transaction or a Split names answers 409 on the first call", async () => {
    const [withChild, withTransaction, withSplit] = [
      await created(who, { name: "With child" }),
      await created(who, { name: "With Transaction" }),
      await created(who, { name: "With Split" }),
    ];
    await created(who, { name: "Child", parentId: withChild.id });
    const accountId = crypto.randomUUID();
    const transactionId = crypto.randomUUID();
    await asServiceRole(
      database,
      sql`insert into public.accounts (id, space_id, name, kind, classification, currency)
        values (${accountId}, ${who.spaceId}, 'Current', 'checking', 'asset', 'GBP')`,
    );
    await asServiceRole(
      database,
      sql`insert into public.transactions
        (id, space_id, account_id, booked_date, amount_minor, currency, status, category_id)
        values (${transactionId}, ${who.spaceId}, ${accountId}, '2026-05-01', -100, 'GBP', 'posted',
          ${withTransaction.id})`,
    );
    await asServiceRole(
      database,
      sql`insert into public.transaction_splits
        (space_id, transaction_id, amount_minor, currency, category_id)
        values (${who.spaceId}, ${transactionId}, -40, 'GBP', ${withSplit.id}),
          (${who.spaceId}, ${transactionId}, -60, 'GBP', null)`,
    );
    const before = await categoryRowsOf(database, who.spaceId);
    for (const { id } of [withChild, withTransaction, withSplit]) {
      for (const door of DOORS) {
        const answer = await doors.call(door, {
          bearer: key,
          procedure: "categories.delete",
          input: { id },
        });
        expect([door, refusalOf(answer)]).toEqual([door, IN_USE]);
      }
    }
    expect(await categoryRowsOf(database, who.spaceId)).toEqual(before);
  });

  test("a Category put to use after the token was minted stays, and the replay answers 409", async () => {
    const target = await created(who, { name: "Late use" });
    const call = { bearer: key, procedure: "categories.delete", input: { id: target.id } };
    const asked = await doors.call("rest", call);
    await created(who, { name: "Late child", parentId: target.id });
    const confirmToken = asked.ok ? undefined : asked.confirmToken;
    expect(refusalOf(await doors.call("rest", { ...call, confirmToken }))).toEqual(IN_USE);
    expect((await listed(who)).map(({ id }) => id)).toContain(target.id);
  });

  test("a deleted Category answers the 403 of a missing row", async () => {
    const { id } = await created(who, { name: "Gone" });
    expect(await deleted(who, id)).toEqual({ id });
    expect(refusalOf(await onTrpc(who, "categories.delete", { id }))).toEqual(FORBIDDEN);
  });

  test("a cross-origin browser REST delete completes the 412, preflight and replay exchange", async () => {
    const origin = "http://localhost:3511";
    const { id } = await created(who, { name: "Cors delete" });
    const app = createApp({
      database,
      env: {
        INTERNAL_API_KEY: "cors-test-internal-key",
        SUPABASE_URL: "http://127.0.0.1:1",
        SUMDOOR_CORS_ORIGINS: origin,
        SUMDOOR_ENCRYPTION_KEY: "cors-test-encryption-key-0123456789abcdef",
      },
      router: appRouter,
      onToolCalled: () => {},
    });

    const disallowed = await app.request(`/v1/categories/${id}`, {
      method: "DELETE",
      headers: {
        Origin: "https://app.sumdoor.com.example.com",
        Authorization: `Bearer ${key}`,
      },
    });
    expect(disallowed.status).toBe(412);
    expect(disallowed.headers.get("access-control-allow-origin")).toBeNull();
    expect(disallowed.headers.get("access-control-allow-credentials")).toBeNull();
    expect(disallowed.headers.get("access-control-expose-headers")).toBeNull();

    const first = await app.request(`/v1/categories/${id}`, {
      method: "DELETE",
      headers: {
        Origin: origin,
        Authorization: `Bearer ${key}`,
      },
    });
    const confirmToken = first.headers.get(CONFIRM_TOKEN_HEADER);
    expect(first.status).toBe(412);
    expect(confirmToken).toMatch(/^sumdoor_cfm_/);
    expect(first.headers.get("access-control-allow-origin")).toBe(origin);
    expect(first.headers.get("access-control-allow-credentials")).toBe("true");
    expect(
      (first.headers.get("access-control-expose-headers") ?? "")
        .split(",")
        .map((header) => header.trim()),
    ).toContain(CONFIRM_TOKEN_HEADER);

    const preflight = await app.request(`/v1/categories/${id}`, {
      method: "OPTIONS",
      headers: {
        Origin: origin,
        "Access-Control-Request-Method": "DELETE",
        "Access-Control-Request-Headers": "authorization, sumdoor-confirm-token",
      },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe(origin);
    expect(preflight.headers.get("access-control-allow-credentials")).toBe("true");
    expect(
      (preflight.headers.get("access-control-allow-headers") ?? "")
        .split(",")
        .map((header) => header.trim()),
    ).toContain(CONFIRM_TOKEN_HEADER);
    expect(
      (preflight.headers.get("access-control-allow-methods") ?? "")
        .split(",")
        .map((method) => method.trim()),
    ).toContain("DELETE");

    const replay = await app.request(`/v1/categories/${id}`, {
      method: "DELETE",
      headers: {
        Origin: origin,
        Authorization: `Bearer ${key}`,
        [CONFIRM_TOKEN_HEADER]: confirmToken ?? "",
      },
    });
    expect(replay.status).toBe(200);
    expect(replay.headers.get("access-control-allow-origin")).toBe(origin);
    expect(replay.headers.get("access-control-allow-credentials")).toBe("true");
    expect(await replay.json()).toEqual({ id });
    expect((await listed(who, { seeded: false })).map((row) => row.id)).not.toContain(id);
  });

  test("GET /trpc/categories.list preserves Vary tokens and request id across Origin cases", async () => {
    const allowedOrigin = "http://localhost:3511";
    const app = createApp({
      database,
      env: {
        INTERNAL_API_KEY: "cors-test-internal-key",
        SUPABASE_URL: "http://127.0.0.1:1",
        SUMDOOR_CORS_ORIGINS: allowedOrigin,
        SUMDOOR_ENCRYPTION_KEY: "cors-test-encryption-key-0123456789abcdef",
      },
      router: appRouter,
      onToolCalled: () => {},
    });

    const cases = [
      { label: "no-origin", origin: undefined, allowed: false },
      { label: "disallowed-origin", origin: "https://app.sumdoor.com.example.com", allowed: false },
      { label: "allowed-origin", origin: allowedOrigin, allowed: true },
    ] as const;
    const acceptCases = [
      { label: "default", accept: undefined, status: 200 },
      { label: "jsonl", accept: "application/jsonl", status: 400 },
    ] as const;

    for (const acceptCase of acceptCases) {
      for (const entry of cases) {
        const requestId = `req-${entry.label}-${acceptCase.label}`;
        const headers: Record<string, string> = {
          Authorization: `Bearer ${key}`,
          "x-request-id": requestId,
        };
        if (entry.origin !== undefined) headers.Origin = entry.origin;
        if (acceptCase.accept !== undefined) headers.Accept = acceptCase.accept;

        const res = await app.request("/trpc/categories.list", { headers });
        expect(res.status).toBe(acceptCase.status);
        expect(res.headers.get("x-request-id")).toBe(requestId);

        const vary = (res.headers.get("vary") ?? "")
          .split(",")
          .map((token) => token.trim())
          .filter((token) => token !== "");
        expect(vary).toEqual(["trpc-accept", "accept", "Origin"]);
        expect(vary.filter((token) => token.toLowerCase() === "origin")).toHaveLength(1);

        if (entry.allowed) {
          expect(res.headers.get("access-control-allow-origin")).toBe(allowedOrigin);
          expect(res.headers.get("access-control-allow-credentials")).toBe("true");
          expect(res.headers.get("access-control-expose-headers")).toBe(CONFIRM_TOKEN_HEADER);
        } else {
          expect(res.headers.get("access-control-allow-origin")).toBeNull();
          expect(res.headers.get("access-control-allow-credentials")).toBeNull();
          expect(res.headers.get("access-control-expose-headers")).toBeNull();
        }
      }
    }
  });
});
