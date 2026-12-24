import { afterAll, beforeAll, describe, expect, test } from "bun:test";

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
import { asServiceRole, openDatabase } from "../../../__tests__/harness";
import { CATEGORIES_READ, CATEGORY, type Category } from "../categories";

const database = openDatabase();
const FORBIDDEN = { code: "FORBIDDEN" };

type Input = Readonly<Record<string, unknown>>;

let doors: FourDoors;
const people: Person[] = [];

async function person(label: string, homeCountry: string | null = "GB"): Promise<Person> {
  const minted = await doors.mintPerson(`categories-${label}`, { onboarded: homeCountry !== null });
  people.push(minted);
  if (homeCountry !== null) {
    dataOf(await onTrpc(minted, "profile.update", { homeCountry }));
  }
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

const seededRow = async (id: string) =>
  asServiceRole(database, sql`select to_jsonb(c) as row from public.categories c where id = ${id}`);

describe("owner, other User and read-only key on every Door", () => {
  let owner: Person;
  let other: Person;
  let ownerKey: string;
  let otherKey: string;
  let readKey: string;
  let theirs: Category;

  beforeAll(async () => {
    owner = await person("persona-owner");
    other = await person("persona-other", "DE");
    ownerKey = await doors.mintKey(owner, ["all"]);
    otherKey = await doors.mintKey(other, ["all"]);
    readKey = await doors.mintKey(owner, ["read"]);
    await created(owner, { name: "Mine" });
    theirs = await created(other, { name: "Theirs" });
  });

  test.each(DOORS)("%s lists each User's own Categories only", async (door) => {
    const own = async (bearer: string) => {
      const answer = await doors.call(door, { bearer, procedure: "categories.list" });
      const read = CATEGORIES_READ.parse(dataOf(answer));
      const rows = read.state === "ready" ? read.data : [];
      return rows.flatMap(({ name, seeded: isSeeded }) => (isSeeded ? [] : [name]));
    };
    expect([await own(ownerKey), await own(readKey), await own(otherKey)]).toEqual([
      ["Mine"],
      ["Mine"],
      ["Theirs"],
    ]);
  });

  test.each(DOORS)(
    "[control:B10-S5-ONE-403] %s answers one 403 body for a missing, a foreign and a seeded Category",
    async (door) => {
      const global = await seeded("groceries");
      const before = [
        await categoryRowsOf(database, owner.spaceId),
        await categoryRowsOf(database, other.spaceId),
        await seededRow(global),
      ];
      for (const [procedure, change] of [
        ["categories.update", { name: "Taken" }],
        ["categories.delete", {}],
      ] as const) {
        const bodies = new Set<string>();
        for (const id of [crypto.randomUUID(), theirs.id, global, await seeded("cash")]) {
          const answer = await doors.confirmed(door, {
            bearer: ownerKey,
            procedure,
            input: { id, ...change },
          });
          expect(refusalOf(answer)).toEqual(FORBIDDEN);
          bodies.add(answer.ok ? "" : answer.text.replace(/"requestId":"[^"]+"/, ""));
        }
        expect([door, procedure, bodies.size]).toEqual([door, procedure, 1]);
      }
      expect([
        await categoryRowsOf(database, owner.spaceId),
        await categoryRowsOf(database, other.spaceId),
        await seededRow(global),
      ]).toEqual(before);
    },
  );

  test.each(DOORS)("%s refuses each mutation of a read-only key by its Scope", async (door) => {
    const before = await categoryRowsOf(database, owner.spaceId);
    for (const [procedure, input] of [
      ["categories.create", { name: "New" }],
      ["categories.update", { id: theirs.id, name: "New" }],
      ["categories.delete", { id: theirs.id }],
    ] as const) {
      expect(refusalOf(await doors.call(door, { bearer: readKey, procedure, input }))).toEqual({
        code: "SCOPE_REQUIRED",
        requiredScope: "categories.write",
      });
    }
    expect(await categoryRowsOf(database, owner.spaceId)).toEqual(before);
  });

  test("before onboarding the list reads and a create answers 409", async () => {
    const early = await person("persona-early", null);
    expect((await listed(early)).length).toBeGreaterThan(0);
    expect(refusalOf(await onTrpc(early, "categories.create", { name: "Early" }))).toEqual({
      code: "CONFLICT",
      reason: "onboarding_incomplete",
    });
  });
});
