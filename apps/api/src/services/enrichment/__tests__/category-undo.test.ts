import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import type { Db } from "@sumdoor/db/queries/db";
import { sql } from "drizzle-orm";
import { z } from "zod";

import {
  categoryRowsOf,
  dataOf,
  type FourDoors,
  openFourDoors,
  type Person,
  refusalOf,
} from "../../../__tests__/four-doors";
import { asServiceRole, openDatabase, userPrincipal } from "../../../__tests__/harness";
import { rlsContextStatement } from "../../../api/roles";
import {
  CATEGORY,
  undoCategoryCreated,
  undoCategoryDeleted,
  undoCategoryUpdated,
  updateCategory,
} from "../categories";

const database = openDatabase();
const HOME = { homeCountry: "GB", baseCurrency: "GBP" };
const STALE = { ok: false, refusal: { code: "CONFLICT", reason: "undo_stale" } } as const;

const ACTIVITY = z.object({
  type: z.string(),
  band: z.string(),
  priority: z.number(),
  actorKind: z.string(),
  actorId: z.string(),
  door: z.string(),
  payload: z.record(z.string(), z.unknown()),
  undo: z.unknown(),
});

let doors: FourDoors;
let who: Person;
let other: Person;

beforeAll(async () => {
  doors = await openFourDoors(database);
  [who, other] = [
    await doors.mintPerson("categories-undo", HOME),
    await doors.mintPerson("categories-undo-other", HOME),
  ];
});
afterAll(async () => {
  await who.user.drop();
  await other.user.drop();
  await doors.close();
  await database.$client.end();
});

async function run(verb: string, input: Readonly<Record<string, unknown>>) {
  const requestId = crypto.randomUUID();
  const data = dataOf(
    await doors.confirmed("trpc", {
      bearer: who.jwt,
      procedure: `categories.${verb}`,
      input,
      requestId,
    }),
  );
  return { data, activities: await activitiesOf(requestId) };
}

async function activitiesOf(requestId: string) {
  const rows = await asServiceRole(
    database,
    sql`select type, band, priority, actor_kind as "actorKind", actor_id as "actorId", door,
        payload, undo
      from public.activities
      where space_id = ${who.spaceId} and correlation_id = ${requestId}`,
  );
  return rows.map((row) => ACTIVITY.parse(row));
}

async function create(input: Readonly<Record<string, unknown>>) {
  const { data, activities } = await run("create", input);
  return { made: CATEGORY.parse(data), undo: activities[0]?.undo };
}

const asUser = <T>(work: (db: Db) => Promise<T>, person = who): Promise<T> =>
  database.transaction(async (tx) => {
    await tx.execute(rlsContextStatement(userPrincipal(person.user.id, person.spaceId)));
    return work(tx);
  });

const storedRow = async (id: string) =>
  (await categoryRowsOf(database, who.spaceId)).find(
    (row) => z.object({ id: z.string() }).parse(row).id === id,
  );

describe("every mutation leaves one audit-band Activity after commit (I13)", () => {
  test("[control:B10-S5-AUDIT] each carries the actor, the Door and its undo", async () => {
    const audit = {
      band: "audit",
      priority: 4,
      actorKind: "user",
      actorId: who.user.id,
      door: "trpc",
    };
    const parent = CATEGORY.parse((await run("create", { name: "Parent" })).data);
    const createdRun = await run("create", {
      name: "Audit",
      parentId: parent.id,
      colour: "chart-5",
    });
    const { id } = CATEGORY.parse(createdRun.data);
    expect(createdRun.activities).toEqual([
      {
        ...audit,
        type: "category_created",
        payload: { categoryId: id, parentId: parent.id },
        undo: {
          op: "category.delete",
          categoryId: id,
          afterDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
      },
    ]);

    const change = { id, name: "Renamed", icon: "leaf", colour: "chart-5" };
    expect((await run("update", change)).activities).toEqual([
      {
        ...audit,
        type: "category_updated",
        payload: { categoryId: id, fields: ["name", "icon"] },
        undo: {
          op: "category.update",
          categoryId: id,
          before: { name: "Audit", icon: null },
          after: { name: "Renamed", icon: "leaf" },
        },
      },
    ]);
    expect((await run("update", change)).activities).toEqual([]);

    expect((await run("delete", { id })).activities).toEqual([
      {
        ...audit,
        type: "category_deleted",
        payload: { categoryId: id },
        undo: {
          op: "category.restore",
          category: {
            id,
            slug: "audit",
            name: "Renamed",
            parentId: parent.id,
            icon: "leaf",
            colour: "chart-5",
            flowTypeDefault: null,
          },
        },
      },
    ]);
  });

  test("a refused create and an unconfirmed delete leave none", async () => {
    const { made } = await create({ name: "Taken" });
    for (const [verb, input] of [
      ["create", { name: "taken" }],
      ["delete", { id: made.id }],
    ] as const) {
      const requestId = crypto.randomUUID();
      const answer = await doors.call("trpc", {
        bearer: who.jwt,
        procedure: `categories.${verb}`,
        input,
        requestId,
      });
      expect(answer.ok).toBe(false);
      expect(await activitiesOf(requestId)).toEqual([]);
    }
  });

  test("an API key on MCP is an agent on its own Door", async () => {
    const key = await doors.mintKey(who, ["categories.write"]);
    const requestId = crypto.randomUUID();
    dataOf(
      await doors.call("mcp", {
        bearer: key,
        procedure: "categories.create",
        input: { name: "By an agent" },
        requestId,
      }),
    );
    expect(await activitiesOf(requestId)).toMatchObject([
      { type: "category_created", actorKind: "agent", actorId: who.user.id, door: "mcp" },
    ]);
  });
});

describe("the inverse operations [control:B10-S5-UNDO]", () => {
  test("[control:B15-CATEGORY] a stale rollup permits deletion and Undo of category.created", async () => {
    const first = await create({ name: "Delete with rollup" });
    const second = await create({ name: "Undo with rollup" });
    for (const { made } of [first, second])
      await asServiceRole(
        database,
        sql`insert into public.rollups_monthly
        (space_id, month, basis, currency, category_id, flow_type, income_minor, expense_minor, count, source_revision)
        values (${who.spaceId}, '2026-10-01', 'cash', 'GBP', ${made.id}, 'fees_interest', 0, 10, 1, 'stale')`,
      );
    expect((await run("delete", { id: first.made.id })).data).toEqual({ id: first.made.id });
    expect(await asUser((db) => undoCategoryCreated(db, who.spaceId, second.undo))).toMatchObject({
      ok: true,
    });
    for (const { made } of [first, second]) expect(await storedRow(made.id)).toBeUndefined();
  });

  test("a create is undone by a delete, which a child refuses", async () => {
    const { made, undo } = await create({ name: "Undo create" });
    const child = await create({ name: "Child", parentId: made.id });
    expect(await asUser((db) => undoCategoryCreated(db, who.spaceId, undo))).toEqual({
      ok: false,
      refusal: { code: "CONFLICT", reason: "category_in_use" },
    });
    await asUser((db) => undoCategoryCreated(db, who.spaceId, child.undo));
    expect(await asUser((db) => undoCategoryCreated(db, who.spaceId, undo))).toMatchObject({
      ok: true,
      events: [{ event: "category.deleted", undo: null }],
    });
    expect(await storedRow(made.id)).toBeUndefined();
    expect(await asUser((db) => undoCategoryCreated(db, who.spaceId, undo))).toEqual(STALE);
  });

  test("an update is undone while its fields still hold what it wrote, and restores a null", async () => {
    const { made } = await create({ name: "Undo update", icon: "leaf" });
    const before = await storedRow(made.id);
    const { activities } = await run("update", { id: made.id, name: "New", icon: null });
    const undo = activities[0]?.undo;

    await run("update", { id: made.id, colour: "chart-1" });
    await run("update", { id: made.id, name: "Newer" });
    const moved = await storedRow(made.id);
    expect(await asUser((db) => undoCategoryUpdated(db, who.spaceId, undo))).toEqual(STALE);
    expect(await storedRow(made.id)).toEqual(moved);

    await run("update", { id: made.id, name: "New" });
    expect(await asUser((db) => undoCategoryUpdated(db, who.spaceId, undo))).toMatchObject({
      ok: true,
      category: { name: "Undo update", icon: "leaf", colour: "chart-1" },
      events: [{ event: "category.updated", payload: { fields: ["name", "icon"] }, undo: null }],
    });
    await run("update", { id: made.id, colour: null });
    expect(await storedRow(made.id)).toEqual(before);
  });

  test("an update whose earlier parent is gone is stale, and one whose earlier name is taken answers category_exists", async () => {
    const parent = await create({ name: "Old parent" });
    const { made } = await create({ name: "Moved", parentId: parent.made.id });
    const move = await run("update", { id: made.id, parentId: null });
    await run("delete", { id: parent.made.id });
    expect(
      await asUser((db) => undoCategoryUpdated(db, who.spaceId, move.activities[0]?.undo)),
    ).toEqual(STALE);

    const rename = await run("update", { id: made.id, name: "Moved again" });
    await create({ name: "Moved" });
    expect(
      await asUser((db) => undoCategoryUpdated(db, who.spaceId, rename.activities[0]?.undo)),
    ).toEqual({ ok: false, refusal: { code: "CONFLICT", reason: "category_exists" } });
  });

  test("an update of a Category that is gone is stale", async () => {
    const { made } = await create({ name: "Updated then deleted" });
    const { activities } = await run("update", { id: made.id, icon: "leaf" });
    await run("delete", { id: made.id });
    expect(await asUser((db) => undoCategoryUpdated(db, who.spaceId, activities[0]?.undo))).toEqual(
      STALE,
    );
  });

  test("a delete is undone by the same row, slug and derived colour included, and once only", async () => {
    const { made } = await create({ name: "Before rename", flowTypeDefault: "fees_interest" });
    await run("update", { id: made.id, name: "Undo delete" });
    const before = await storedRow(made.id);
    const { activities } = await run("delete", { id: made.id });
    const undo = activities[0]?.undo;
    const restore = () => asUser((db) => undoCategoryDeleted(db, who.spaceId, undo));
    expect(await restore()).toMatchObject({
      ok: true,
      category: { id: made.id, slug: "before-rename", colour: made.colour, colourChosen: false },
      events: [{ event: "category.created", undo: null }],
    });
    expect(await storedRow(made.id)).toEqual(before);
    expect(await restore()).toEqual(STALE);
  });

  test("a delete whose parent is gone since is stale", async () => {
    const parent = await create({ name: "Short-lived" });
    const { made } = await create({ name: "Orphan", parentId: parent.made.id });
    const { activities } = await run("delete", { id: made.id });
    await run("delete", { id: parent.made.id });
    expect(await asUser((db) => undoCategoryDeleted(db, who.spaceId, activities[0]?.undo))).toEqual(
      STALE,
    );
  });

  test("an undo of another Space is stale and changes nothing", async () => {
    const { made, undo } = await create({ name: "Not yours" });
    const { activities } = await run("update", { id: made.id, name: "Still not yours" });
    const before = await storedRow(made.id);
    expect(await asUser((db) => undoCategoryCreated(db, other.spaceId, undo), other)).toEqual(
      STALE,
    );
    expect(
      await asUser((db) => undoCategoryUpdated(db, other.spaceId, activities[0]?.undo), other),
    ).toEqual(STALE);
    expect(await storedRow(made.id)).toEqual(before);
  });

  test("a refused write leaves the caller's transaction usable", async () => {
    const { made } = await create({ name: "Savepoint" });
    const again = await asUser(async (db) => {
      const restore = {
        op: "category.restore",
        category: {
          id: made.id,
          slug: made.slug,
          name: made.name,
          parentId: null,
          icon: null,
          colour: null,
          flowTypeDefault: null,
        },
      };
      const refused = await undoCategoryDeleted(db, who.spaceId, restore);
      const [row] = await db.execute(sql`select 1 as alive`);
      return [refused, row?.alive];
    });
    expect(again).toEqual([STALE, 1]);
  });
});

test("a delete and a new child at the same time never leave a child without its parent", async () => {
  const { made } = await create({ name: "Contended" });
  const call = { bearer: who.jwt, procedure: "categories.delete", input: { id: made.id } };
  const asked = await doors.call("trpc", call);
  const confirmToken = asked.ok ? undefined : asked.confirmToken;
  const [removal, child] = await Promise.all([
    doors.call("trpc", { ...call, confirmToken }),
    doors.call("trpc", {
      bearer: who.jwt,
      procedure: "categories.create",
      input: { name: "Late", parentId: made.id },
    }),
  ]);
  expect([removal.ok, child.ok].filter(Boolean)).toHaveLength(1);
  expect(removal.ok ? refusalOf(child).code : refusalOf(removal).reason).toBe(
    removal.ok ? "BAD_REQUEST" : "category_in_use",
  );
});

describe("two writes of one tree at the same time never deadlock", () => {
  const NO_PARENT = {
    code: "BAD_REQUEST",
    reason: "parentId: no Category that this one can go under has this id",
  } as const;
  const write = (verb: string, input: Readonly<Record<string, unknown>>) =>
    doors.call("trpc", { bearer: who.jwt, procedure: `categories.${verb}`, input });
  const madeUnder = async (name: string, parentId: string | null = null) =>
    (await create({ name: `${name} ${crypto.randomUUID()}`, parentId })).made.id;

  const untilOneWaits = async () => {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const [row] = await database.execute(
        sql`select exists (select 1 from pg_locks where not granted) as waits`,
      );
      if (row?.waits === true) return;
      await Bun.sleep(10);
    }
    throw new Error("no transaction waits for a lock");
  };

  async function moveWhile<T>(
    id: string,
    move: { readonly parentId: string; readonly name?: string },
    start: () => Promise<T>,
  ) {
    const { moved, other } = await asUser(async (db) => {
      await updateCategory(db, who.spaceId, id, { icon: "leaf" });
      const started = start();
      await untilOneWaits();
      return { moved: await updateCategory(db, who.spaceId, id, move), other: { started } };
    });
    return { moved, other: await other.started };
  }

  test("of two opposite moves the first is kept, and the second answers the 400 of a cycle", async () => {
    const [left, right] = [await madeUnder("Left"), await madeUnder("Right")];
    const { moved, other } = await moveWhile(left, { parentId: right }, () =>
      write("update", { id: right, parentId: left }),
    );
    expect(moved).toMatchObject({ ok: true, category: { id: left, parentId: right } });
    expect(refusalOf(other)).toEqual(NO_PARENT);
  });

  test("a delete of a parent waits for the move of one child under another, and is refused", async () => {
    const parent = await madeUnder("Parent");
    const [child, sibling] = [await madeUnder("Child", parent), await madeUnder("Sibling", parent)];
    const { moved, other } = await moveWhile(child, { parentId: sibling }, () =>
      write("delete", { id: parent }),
    );
    expect(moved).toMatchObject({ ok: true, category: { id: child, parentId: sibling } });
    expect(refusalOf(other)).toEqual({ code: "CONFLICT", reason: "category_in_use" });
  });

  test("the undo of a move waits for the opposite move, and is then stale", async () => {
    const right = await madeUnder("Right");
    const left = await madeUnder("Left", right);
    const { activities } = await run("update", { id: left, parentId: null });
    const { moved, other } = await moveWhile(right, { parentId: left }, () =>
      asUser((db) => undoCategoryUpdated(db, who.spaceId, activities[0]?.undo)),
    );
    expect(moved).toMatchObject({ ok: true, category: { id: right, parentId: left } });
    expect(other).toEqual(STALE);
  });

  test("a create waits for the move of an ancestor under its parent with its name, and is kept", async () => {
    const ancestor = await madeUnder("Ancestor");
    const parentId = await madeUnder("Parent", ancestor);
    const { moved, other } = await moveWhile(ancestor, { parentId, name: "Same" }, () =>
      write("create", { name: "Same", parentId }),
    );
    expect(moved).toEqual({ ok: false, refusal: NO_PARENT });
    expect(CATEGORY.parse(dataOf(other)).parentId).toBe(parentId);
  });
});
