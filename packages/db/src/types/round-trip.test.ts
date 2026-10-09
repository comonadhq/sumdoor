// The column types through Postgres on the local stack (ADR 0003 D2–D3; B02/S4 gate): Drizzle →
// postgres.js → a temporary table → back. A value written by SQL past the JS limit must throw on read.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { eq, relations, sql } from "drizzle-orm";
import { integer, jsonb, pgTable } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/postgres-js";
import type postgres from "postgres";
import { connect } from "../test/database";
import { bytea } from "./bytea";
import { FxRateError, fxRate } from "./fx-rate";
import { jsonbValue } from "./jsonb";
import { MinorUnitsError, minorUnits } from "./minor-units";
import { SafeIntegerError, safeInteger } from "./safe-integer";

const probe = pgTable("money_probe", {
  id: integer("id").primaryKey(),
  amountMinor: minorUnits("amount_minor"),
  rowCount: safeInteger("row_count"),
  fxRate: fxRate("fx_rate"),
  doc: jsonbValue("doc"),
  blob: bytea("blob"),
});
// Drizzle's own jsonb column over the same table: the control that shows the trap jsonbValue removes.
const probeDrizzleJsonb = pgTable("money_probe", { id: integer("id"), doc: jsonb("doc") });

// A parent and child for Drizzle's relational queries (RQB v1), the child carrying a rate.
const rateParent = pgTable("rate_parent", { id: integer("id").primaryKey() });
const rateChild = pgTable("rate_child", {
  id: integer("id").primaryKey(),
  parentId: integer("parent_id"),
  fxRate: fxRate("fx_rate"),
});
const rateParentRelations = relations(rateParent, ({ many }) => ({ children: many(rateChild) }));
const rateChildRelations = relations(rateChild, ({ one }) => ({
  parent: one(rateParent, { fields: [rateChild.parentId], references: [rateParent.id] }),
}));
const relational = { rateParent, rateChild, rateParentRelations, rateChildRelations };

let client: postgres.Sql;
let db: ReturnType<typeof drizzle>;
let rdb: ReturnType<typeof drizzle<typeof relational>>;

beforeAll(async () => {
  client = await connect();
  db = drizzle({ client });
  rdb = drizzle({ client, schema: relational });
  await client`
    create temp table money_probe (
      id integer primary key,
      amount_minor bigint,
      row_count bigint,
      fx_rate numeric(20, 10),
      doc jsonb,
      blob bytea
    )
  `;
  await client`create temp table rate_parent (id integer primary key)`;
  await client`
    create temp table rate_child (id integer primary key, parent_id integer, fx_rate numeric(20, 10))
  `;
});

afterAll(async () => {
  await client?.end({ timeout: 5 });
});

const read = async (id: number) => {
  const rows = await db.select().from(probe).where(eq(probe.id, id));
  return rows[0];
};

/** Runs a query as a promise, so a throw while Drizzle builds it and a rejection read the same. */
const attempt = async (query: () => PromiseLike<unknown>) => {
  await query();
};

describe("minorUnits() through Postgres", () => {
  test("9007199254740991 round-trips as a JS number, never a BigInt", async () => {
    await db.insert(probe).values({ id: 1, amountMinor: Number.MAX_SAFE_INTEGER });
    const row = await read(1);
    expect(row?.amountMinor).toBe(9007199254740991);
    expect(typeof row?.amountMinor).toBe("number");
    expect(JSON.parse(JSON.stringify(row))).toEqual({ ...row });
  });

  test("negatives, zero and −(2^53 − 1) round-trip exactly", async () => {
    const amounts = [-Number.MAX_SAFE_INTEGER, -123456, -1, 0, 1, 1000, 123456789012];
    await db.insert(probe).values(amounts.map((amountMinor, i) => ({ id: 100 + i, amountMinor })));
    for (const [i, amount] of amounts.entries()) {
      expect((await read(100 + i))?.amountMinor).toBe(amount);
    }
  });

  test("2^53 written by SQL throws on read instead of rounding", async () => {
    await client`insert into money_probe (id, amount_minor) values (200, 9007199254740992), (201, -9007199254740992)`;
    await expect(read(200)).rejects.toThrow(MinorUnitsError);
    await expect(read(201)).rejects.toThrow(MinorUnitsError);
    const [raw] = await client`select amount_minor::text as v from money_probe where id = 200`;
    expect(raw?.v).toBe("9007199254740992");
  });

  test("2^53 and a non-integer are refused on write, before the query reaches Postgres", async () => {
    for (const [id, amountMinor] of [
      [300, 2 ** 53],
      [301, 1.5],
      [302, Number.NaN],
    ] as const) {
      await expect(attempt(() => db.insert(probe).values({ id, amountMinor }))).rejects.toThrow(
        MinorUnitsError,
      );
    }
    const [count] =
      await client`select count(*)::int as n from money_probe where id between 300 and 302`;
    expect(count?.n).toBe(0);
  });
});

describe("fxRate() through Postgres", () => {
  test("keeps all ten decimals, at the column's scale", async () => {
    const rates = ["0.0051234567", "9999999999.9999999999", "1", "1.25"];
    await db.insert(probe).values(rates.map((fxRate, i) => ({ id: 400 + i, fxRate })));
    const back = await Promise.all(rates.map((_, i) => read(400 + i)));
    expect(back.map((r) => r?.fxRate)).toEqual([
      "0.0051234567",
      "9999999999.9999999999",
      "1.0000000000",
      "1.2500000000",
    ]);
  });

  test("refuses an 11th decimal instead of letting Postgres round it", async () => {
    await expect(
      attempt(() => db.insert(probe).values({ id: 500, fxRate: "0.00512345675" })),
    ).rejects.toThrow(FxRateError);
    const [count] = await client`select count(*)::int as n from money_probe where id = 500`;
    expect(count?.n).toBe(0);
  });
});

describe("fxRate() through a relational nested read (Drizzle RQB v1, fx-rate.ts)", () => {
  beforeAll(async () => {
    await client`insert into rate_parent values (1)`;
    await client`insert into rate_child values (10, 1, 9999999999.9999999999)`;
  });

  test("a nested `with:` read throws FxRateError instead of handing back a rounded rate", async () => {
    // RQB v1 sends the child row through json_build_array and JSON.parse: the rate reaches fromDriver
    // as the number 10000000000. The top-level read of the same row keeps every digit.
    await expect(
      attempt(() => rdb.query.rateParent.findMany({ with: { children: true } })),
    ).rejects.toThrow(FxRateError);
    const [top] = await rdb.query.rateChild.findMany();
    expect(top?.fxRate).toBe("9999999999.9999999999");
  });

  test("positive control: the rate read as text through `extras` keeps every digit", async () => {
    const [parent] = await rdb.query.rateParent.findMany({
      with: {
        children: {
          columns: { fxRate: false },
          extras: (t, { sql }) => ({ fxRate: sql<string>`${t.fxRate}::text`.as("fx_rate_text") }),
        },
      },
    });
    expect(parent?.children).toEqual([{ id: 10, parentId: 1, fxRate: "9999999999.9999999999" }]);
  });
});

describe("safeInteger() through Postgres", () => {
  test("±(2^53 − 1) and zero round-trip as JS numbers; 2^53 throws on read and on write", async () => {
    const counts = [Number.MAX_SAFE_INTEGER, -Number.MAX_SAFE_INTEGER, 0, 42];
    await db.insert(probe).values(counts.map((rowCount, i) => ({ id: 900 + i, rowCount })));
    for (const [i, count] of counts.entries()) {
      const row = await read(900 + i);
      expect(row?.rowCount).toBe(count);
      expect(typeof row?.rowCount).toBe("number");
    }
    await client`insert into money_probe (id, row_count) values (910, 9007199254740992)`;
    await expect(read(910)).rejects.toThrow(SafeIntegerError);
    await expect(
      attempt(() => db.insert(probe).values({ id: 911, rowCount: 2 ** 53 })),
    ).rejects.toThrow(SafeIntegerError);
  });
});

describe("jsonbValue() and bytea() through Postgres", () => {
  test("a stored jsonb string stays a string (AGENTS.md §9), where Drizzle's jsonb() turns it into a number", async () => {
    await db.insert(probe).values({ id: 600, doc: "1968" });
    expect((await read(600))?.doc).toBe("1968");
    const [raw] = await client`select jsonb_typeof(doc) as t from money_probe where id = 600`;
    expect(raw?.t).toBe("string");
    const control = await db
      .select()
      .from(probeDrizzleJsonb)
      .where(sql`${probeDrizzleJsonb.id} = 600`);
    expect(control[0]?.doc).toBe(1968);
  });

  test("objects, arrays, numbers and booleans round-trip; a null is SQL NULL", async () => {
    const docs = [{ a: 1, b: ["x", null] }, [1, "2"], 3.5, false, null];
    await db.insert(probe).values(docs.map((doc, i) => ({ id: 700 + i, doc })));
    for (const [i, doc] of docs.entries()) expect((await read(700 + i))?.doc).toEqual(doc);
    const [raw] = await client`select doc is null as is_null from money_probe where id = 704`;
    expect(raw?.is_null).toBe(true);
  });

  test("bytes round-trip", async () => {
    const blob = new Uint8Array([0, 1, 127, 128, 255]);
    await db.insert(probe).values({ id: 800, blob });
    expect([...((await read(800))?.blob ?? [])]).toEqual([0, 1, 127, 128, 255]);
  });
});
