// The column types through Postgres on the local stack (ADR 0003 D2–D3; B02/S4 gate): Drizzle →
// postgres.js → a temporary table → back. A value written by SQL past the JS limit must throw on read.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { eq, getTableColumns, inArray, relations, sql } from "drizzle-orm";
import {
  boolean,
  char,
  date,
  doublePrecision,
  inet,
  integer,
  jsonb,
  numeric,
  pgTable,
  real,
  smallint,
  text,
  timestamp,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/postgres-js";
import type postgres from "postgres";

import { connect } from "../test/database";
import { deriveOwnerDatabaseUrl } from "../test/owner";
import { bytea, ByteaError, byteaFromDriver } from "./bytea";
import { fxRate, FxRateError } from "./fx-rate";
import { jsonbValue } from "./jsonb";
import { minorUnits, MinorUnitsError } from "./minor-units";
import { safeInteger, SafeIntegerError } from "./safe-integer";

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

// Two text[] columns as a derived file declares them: one typed with a vocabulary, one plain.
const arrayProbe = pgTable("array_probe", {
  id: integer("id").primaryKey(),
  scopes: text("scopes").array(),
  capabilities: text("capabilities", { enum: ["governance", "support"] }).array(),
});

// One array column for each of the 14 element types an array derives with, built as a derived file
// builds it (tooling/stack/derive-schema.ts `builderCall`; derive-schema.test.ts renders the same 14).
const elementProbe = pgTable("element_probe", {
  id: integer("id").primaryKey(),
  uuids: uuid("uuids").array(),
  texts: text("texts").array(),
  flags: boolean("flags").array(),
  smalls: smallint("smalls").array(),
  ints: integer("ints").array(),
  days: date("days").array(),
  inets: inet("inets").array(),
  reals: real("reals").array(),
  doubles: doublePrecision("doubles").array(),
  stamps: timestamp("stamps", { withTimezone: true, mode: "string" }).array(),
  plains: timestamp("plains", { mode: "string" }).array(),
  chars: char("chars", { length: 3 }).array(),
  names: varchar("names", { length: 12 }).array(),
  amounts: numeric("amounts", { precision: 12, scale: 4 }).array(),
});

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
// The same pair with the child carrying bytes.
const blobParent = pgTable("blob_parent", { id: integer("id").primaryKey() });
const blobChild = pgTable("blob_child", {
  id: integer("id").primaryKey(),
  parentId: integer("parent_id"),
  blob: bytea("blob"),
});
const blobParentRelations = relations(blobParent, ({ many }) => ({ children: many(blobChild) }));
const blobChildRelations = relations(blobChild, ({ one }) => ({
  parent: one(blobParent, { fields: [blobChild.parentId], references: [blobParent.id] }),
}));
const relational = {
  rateParent,
  rateChild,
  rateParentRelations,
  rateChildRelations,
  blobParent,
  blobChild,
  blobParentRelations,
  blobChildRelations,
};

let client: postgres.Sql;
let db: ReturnType<typeof drizzle>;
let rdb: ReturnType<typeof drizzle<typeof relational>>;

beforeAll(async () => {
  client = await connect(deriveOwnerDatabaseUrl());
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
  await client`
    create temp table array_probe (id integer primary key, scopes text[], capabilities text[])
  `;
  await client`
    create temp table element_probe (
      id integer primary key,
      uuids uuid[],
      texts text[],
      flags boolean[],
      smalls smallint[],
      ints integer[],
      days date[],
      inets inet[],
      reals real[],
      doubles double precision[],
      stamps timestamptz[],
      plains timestamp[],
      chars char(3)[],
      names varchar(12)[],
      amounts numeric(12, 4)[]
    )
  `;
  await client`create temp table rate_parent (id integer primary key)`;
  await client`
    create temp table rate_child (id integer primary key, parent_id integer, fx_rate numeric(20, 10))
  `;
  await client`create temp table blob_parent (id integer primary key)`;
  await client`create temp table blob_child (id integer primary key, parent_id integer, blob bytea)`;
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

/**
 * The error a query is refused with. A refusal is matched by its class and its message, because each
 * type refuses for more than one reason and the two bigint types share their guards.
 */
const refusal = async (query: () => PromiseLike<unknown>): Promise<Error> => {
  try {
    await query();
  } catch (e) {
    if (e instanceof Error) return e;
    throw e;
  }
  throw new Error("expected a refusal, and the query ran");
};

/** The error a synchronous conversion is refused with. */
const refusalOf = (run: () => unknown): Error => {
  try {
    run();
  } catch (e) {
    if (e instanceof Error) return e;
    throw e;
  }
  throw new Error("expected a refusal, and the value was accepted");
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

  test("2^53 written by SQL throws on read", async () => {
    await client`insert into money_probe (id, amount_minor) values (200, 9007199254740992), (201, -9007199254740992)`;
    for (const [id, text] of [
      [200, "9007199254740992"],
      [201, "-9007199254740992"],
    ] as const) {
      const error = await refusal(() => read(id));
      expect(error).toBeInstanceOf(MinorUnitsError);
      expect(error.message).toBe(
        `minorUnits: ${text} is outside ±(2^53 − 1) and cannot be read as an exact number (ADR 0003 D2)`,
      );
    }
    const [raw] = await client`select amount_minor::text as v from money_probe where id = 200`;
    expect(raw?.v).toBe("9007199254740992");
  });

  test("2^53 and a non-integer are refused on write, before the query reaches Postgres", async () => {
    for (const [id, amountMinor] of [
      [300, 2 ** 53],
      [301, 1.5],
      [302, Number.NaN],
    ] as const) {
      const error = await refusal(() =>
        attempt(() => db.insert(probe).values({ id, amountMinor })),
      );
      expect(error).toBeInstanceOf(MinorUnitsError);
      expect(error.message).toBe(
        `minorUnits: ${amountMinor} is not an integer amount within ±(2^53 − 1) (ADR 0003 D2)`,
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
    const error = await refusal(() =>
      attempt(() => db.insert(probe).values({ id: 500, fxRate: "0.00512345675" })),
    );
    expect(error).toBeInstanceOf(FxRateError);
    expect(error.message).toBe(
      'fxRate: "0.00512345675" is not a decimal string with at most 10 integer digits and 10 decimals (ADR 0003 D3)',
    );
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
    // In RQB v1 the child row goes through json_build_array and JSON.parse: the rate reaches fromDriver
    // as the number 10000000000. The top-level read of the same row keeps every digit.
    const error = await refusal(() =>
      attempt(() => rdb.query.rateParent.findMany({ with: { children: true } })),
    );
    expect(error).toBeInstanceOf(FxRateError);
    // The message carries what reached fromDriver: a JS number that has already lost its digits.
    expect(error.message).toBe("fxRate: 10000000000 is not a decimal rate");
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
    const onRead = await refusal(() => read(910));
    expect(onRead).toBeInstanceOf(SafeIntegerError);
    expect(onRead).not.toBeInstanceOf(MinorUnitsError);
    expect(onRead.message).toStartWith("safeInteger: 9007199254740992 is outside ±(2^53 − 1)");
    const onWrite = await refusal(() =>
      attempt(() => db.insert(probe).values({ id: 911, rowCount: 2 ** 53 })),
    );
    expect(onWrite).toBeInstanceOf(SafeIntegerError);
    expect(onWrite.message).toStartWith("safeInteger: 9007199254740992 is not an integer value");
    const [count] = await client`select count(*)::int as n from money_probe where id = 911`;
    expect(count?.n).toBe(0);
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

  test("a view into a larger buffer writes its own bytes, not the buffer's", async () => {
    const whole = new Uint8Array([9, 9, 9, 0, 1, 255, 7, 7]);
    await db.insert(probe).values({ id: 801, blob: whole.subarray(3, 6) });
    expect([...((await read(801))?.blob ?? [])]).toEqual([0, 1, 255]);
    const [raw] = await client`select octet_length(blob) as n from money_probe where id = 801`;
    expect(raw?.n).toBe(3);
  });
});

describe("bytea() through a relational nested read (Drizzle RQB v1, bytea.ts)", () => {
  const BYTES = [0, 1, 127, 128, 255];

  beforeAll(async () => {
    await client`insert into blob_parent values (1)`;
    await rdb.insert(blobChild).values([
      { id: 10, parentId: 1, blob: new Uint8Array(BYTES) },
      { id: 11, parentId: 1, blob: new Uint8Array() },
      { id: 12, parentId: 1, blob: null },
    ]);
  });

  test("a nested `with:` read hands back the bytes the top-level read does", async () => {
    // In RQB v1 the child row goes through json_build_array and JSON.parse: the bytes reach fromDriver
    // as the hex text Postgres prints, where `new Uint8Array(text)` would be an empty array.
    const [arrived] =
      await client`select json_build_array(blob) as j from blob_child where id = 10`;
    expect(arrived?.j).toEqual(["\\x00017f80ff"]);
    const [parent] = await rdb.query.blobParent.findMany({
      with: { children: { orderBy: (child, { asc }) => asc(child.id) } },
    });
    const nested = (parent?.children ?? []).map((child) => child.blob && [...child.blob]);
    expect(nested).toEqual([BYTES, [], null]);
    expect(parent?.children[0]?.blob).toBeInstanceOf(Uint8Array);
    const top = await rdb.query.blobChild.findMany({ orderBy: (child, { asc }) => asc(child.id) });
    expect(top.map((child) => child.blob && [...child.blob])).toEqual(nested);
  });

  test("what is neither bytes nor that hex text throws ByteaError, and the message does not carry it", () => {
    // None is the hex text Postgres prints for a bytea; `bytea_output = escape` prints the first.
    const texts = ["\\000\\001\\177", "\\x0", "\\x0g", "\\X00", "00ff", " \\x00", ""];
    for (const text of texts) {
      const error = refusalOf(() => byteaFromDriver(text));
      expect(error).toBeInstanceOf(ByteaError);
      expect(error.name).toBe("ByteaError");
      expect(error.message).toBe(
        `bytea: a string of ${text.length} characters is neither bytes nor Postgres's hex text (\\x…)`,
      );
    }
    // A number was read as a length: five zero bytes.
    for (const [value, type] of [
      [5, "number"],
      [{ 0: 1, length: 1 }, "object"],
      [true, "boolean"],
    ] as const) {
      const error = refusalOf(() => byteaFromDriver(value));
      expect(error).toBeInstanceOf(ByteaError);
      expect(error.message).toBe(
        `bytea: a value of type ${type} is neither bytes nor Postgres's hex text (\\x…)`,
      );
    }
    // Positive control: bytes, and the hex text of the same bytes.
    expect([...byteaFromDriver(Buffer.from(BYTES))]).toEqual(BYTES);
    expect([...byteaFromDriver("\\x00017f80ff")]).toEqual(BYTES);
    expect([...byteaFromDriver("\\x")]).toEqual([]);
  });

  test("hex text of 3,000,000 bytes is decoded whole, by the function and through a nested read", async () => {
    // Matched as a repeated pair, valid hex text stopped matching between 1.6 and 2.1 million bytes
    // on bun 1.4.2, by platform and by whether the pairs were captured (bytea.ts gives the four
    // sizes measured), and was refused as "neither bytes nor Postgres's hex text". SIZE is past all
    // four.
    const SIZE = 3_000_000;
    const decoded = byteaFromDriver(`\\x${"ab".repeat(SIZE)}`);
    expect([decoded.length, decoded.every((byte) => byte === 0xab)]).toEqual([SIZE, true]);
    // An odd number of digits is still refused, at that size too.
    const odd = refusalOf(() => byteaFromDriver(`\\x${"ab".repeat(SIZE)}a`));
    expect(odd).toBeInstanceOf(ByteaError);
    await client`insert into blob_parent values (2)`;
    await client`insert into blob_child values (20, 2, decode(repeat('ab', ${SIZE}), 'hex'))`;
    try {
      const [parent] = await rdb.query.blobParent.findMany({
        where: (row, { eq: equals }) => equals(row.id, 2),
        with: { children: true },
      });
      const blob = parent?.children[0]?.blob;
      expect([blob?.length, blob?.every((byte) => byte === 0xab)]).toEqual([SIZE, true]);
    } finally {
      // The test above reads every child row: leave the table as that test's rows.
      await client`delete from blob_child where id = 20`;
      await client`delete from blob_parent where id = 2`;
    }
  });
});

// What Postgres holds for an array column and what then arrives (B02's session log, S3 → S4): `text[]`
// fixes neither the number of dimensions nor NOT NULL elements, so unless a CHECK reads the elements
// a row can hold more than the derived element type says. Measured on postgres 3.4.9 and drizzle-orm
// 0.45.3: postgres.js's array parser has no case for an unquoted NULL element, so it arrives as the
// string "NULL" — the same value a stored 'NULL' string gives — and a value of more dimensions arrives
// nested. The note a derived file with an array column carries in its header says so; this pins it.
describe("a text[] column through Postgres: what the derived element type does not promise", () => {
  test("a NULL element arrives as the string \"NULL\", as a stored 'NULL' string does", async () => {
    await client`
      insert into array_probe (id, scopes) values
        (1, array['transactions.read', null]), (2, array['NULL']), (3, array[null]::text[])
    `;
    const rows = await db
      .select()
      .from(arrayProbe)
      .where(inArray(arrayProbe.id, [1, 2, 3]));
    const scopes: (string[] | null)[] = rows.sort((a, b) => a.id - b.id).map((r) => r.scopes);
    expect(scopes).toEqual([["transactions.read", "NULL"], ["NULL"], ["NULL"]]);
    const [raw] = await client`
      select (scopes)[2] is null as second_is_null, cardinality(scopes) as n from array_probe where id = 1
    `;
    expect(raw).toEqual({ second_is_null: true, n: 2 });
  });

  test("a two-dimensional value arrives nested in an array typed with a vocabulary", async () => {
    await client`insert into array_probe (id, capabilities) values (4, array[['governance', 'support']])`;
    const [row] = await db.select().from(arrayProbe).where(eq(arrayProbe.id, 4));
    // Typed as the derived column is, and read as what arrived.
    const capabilities: ("governance" | "support")[] | null | undefined = row?.capabilities;
    const arrived: unknown = capabilities;
    expect(arrived).toEqual([["governance", "support"]]);
  });
});

// A NULL element and two dimensions for every element type an array derives with, read by a core
// select. A NULL element reaches the element's reader as the text NULL — neither postgres.js's array
// parser nor Drizzle's, which reads the text of a date, timestamp or numeric array itself, has a case
// for it — so what arrives follows what the element is read as: the string "NULL" where it is read
// as a string, NaN where it is read as a number, and false in a boolean[], a valid value of the
// derived type, which no test for the string would see. A nested array reaches that reader as its
// inner arrays, and what arrives follows what the reader does with a value that is not a string: ten
// of the 14 hand it back, so the value arrives nested; the date and timestamp readers throw on it;
// numeric's turns it into one comma-joined string. So "arrives nested", true of a text[], is not
// true of every element type. The note in a derived file's header says both; this pins them, on
// postgres 3.4.9 and drizzle-orm 0.45.3.
describe("an array column of each element type through Postgres: a NULL element and two dimensions", () => {
  test('a NULL element arrives as the string "NULL" among strings, as NaN among numbers and as false among booleans', async () => {
    await client`
      insert into element_probe values (
        1,
        array['00000000-0000-0000-0000-000000000001'::uuid, null],
        array['x', null],
        array[true, null],
        array[2::smallint, null],
        array[1, null],
        array['2026-10-10'::date, null],
        array['10.0.0.1'::inet, null],
        array[1.5::real, null],
        array[2.5::double precision, null],
        array['2026-10-10 00:00:00+00'::timestamptz, null],
        array['2026-10-10 00:00:00'::timestamp, null],
        array['GBP'::char(3), null],
        array['a'::varchar(12), null],
        array[3.25::numeric(12, 4), null]
      )
    `;
    const [row] = await db.select().from(elementProbe).where(eq(elementProbe.id, 1));
    // The second element of each column, the one SQL holds as NULL.
    const second = Object.fromEntries(
      Object.entries(row ?? {}).map(([key, value]) => [
        key,
        Array.isArray(value) ? value[1] : value,
      ]),
    );
    expect(second).toEqual({
      id: 1,
      uuids: "NULL",
      texts: "NULL",
      flags: false,
      smalls: Number.NaN,
      ints: Number.NaN,
      days: "NULL",
      inets: "NULL",
      reals: Number.NaN,
      doubles: Number.NaN,
      stamps: "NULL",
      plains: "NULL",
      chars: "NULL",
      names: "NULL",
      amounts: "NULL",
    });
    // Positive control: the first element of each is the value SQL holds, read as its derived type.
    expect([row?.flags?.[0], row?.ints?.[0], row?.doubles?.[0], row?.amounts?.[0]]).toEqual([
      true,
      1,
      2.5,
      "3.2500",
    ]);
    const [raw] = await client`
      select count(*)::int as columns, count(*) filter (where value -> 1 = 'null'::jsonb)::int as null_second
      from element_probe, jsonb_each(to_jsonb(element_probe) - 'id') where id = 1
    `;
    expect(raw).toEqual({ columns: 14, null_second: 14 });
  });

  test("a two-dimensional value arrives nested in ten element types, makes the read of a date or timestamp array throw, and comes back joined from a numeric array", async () => {
    await client`
      insert into element_probe values (
        2,
        array[array['00000000-0000-0000-0000-000000000001'::uuid, '00000000-0000-0000-0000-000000000002'::uuid]],
        array[array['a', 'b']],
        array[array[true, false]],
        array[array[1::smallint, 2::smallint]],
        array[array[1, 2], array[3, 4]],
        array[array['2026-10-10'::date, '2026-10-11'::date]],
        array[array['10.0.0.1'::inet, '10.0.0.2'::inet]],
        array[array[1.5::real, 2.5::real]],
        array[array[1.5::double precision, 2.5::double precision]],
        array[array['2026-10-10 00:00:00+00'::timestamptz, '2026-10-11 00:00:00+00'::timestamptz]],
        array[array['2026-10-10 00:00:00'::timestamp, '2026-10-11 00:00:00'::timestamp]],
        array[array['GBP'::char(3), 'EUR'::char(3)]],
        array[array['a'::varchar(12), 'b'::varchar(12)]],
        array[array[1.25::numeric(12, 4), 2.5::numeric(12, 4)]]
      )
    `;
    // Each column is typed `<element>[] | null` by its builder and read here as what arrived. One
    // column to a query: a read that throws would take the other thirteen with it.
    const arrived: Record<string, unknown> = {};
    for (const [key, column] of Object.entries(getTableColumns(elementProbe))) {
      if (key === "id") continue;
      try {
        const [row] = await db
          .select({ value: column })
          .from(elementProbe)
          .where(eq(elementProbe.id, 2));
        arrived[key] = row?.value;
      } catch (e) {
        // The engine's wording varies; the method the reader called on the inner array does not.
        arrived[key] =
          e instanceof Error ? `${e.name}: ${/toISOString/.exec(e.message)?.[0] ?? e.message}` : e;
      }
    }
    expect(arrived).toEqual({
      uuids: [["00000000-0000-0000-0000-000000000001", "00000000-0000-0000-0000-000000000002"]],
      texts: [["a", "b"]],
      flags: [[true, false]],
      smalls: [[1, 2]],
      ints: [
        [1, 2],
        [3, 4],
      ],
      days: "TypeError: toISOString",
      inets: [["10.0.0.1", "10.0.0.2"]],
      reals: [[1.5, 2.5]],
      doubles: [[1.5, 2.5]],
      stamps: "TypeError: toISOString",
      plains: "TypeError: toISOString",
      chars: [["GBP", "EUR"]],
      names: [["a", "b"]],
      amounts: ["1.2500,2.5000"],
    });
    // Positive control: SQL holds two dimensions in each of the 14, the three that throw included.
    const [raw] = await client`
      select count(*)::int as columns, count(*) filter (where jsonb_typeof(value -> 0) = 'array')::int as nested
      from element_probe, jsonb_each(to_jsonb(element_probe) - 'id') where id = 2
    `;
    expect(raw).toEqual({ columns: 14, nested: 14 });
  });
});
