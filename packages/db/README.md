# @sumdoor/db

**What:** the Drizzle side of the database — the money and column types, the shared vocabularies and a schema **derived** from the SQL in `packages/supabase/supabase/schemas/`. **Why:** SQL is the schema's only source (D22, ADR 0003 D5); TypeScript reads it, never writes it. **How:** `bun run schema:derive` regenerates `src/schema/`, and `bun run schema:drift` fails while the SQL and these files disagree.

## Layout

| Path | What | Who edits it |
|---|---|---|
| `src/types/minor-units.ts` | `minorUnits()`: money, `<name>_minor bigint` ⇄ JS `number`; throws outside ±(2^53 − 1), on read and on write, so no `BigInt` crosses a door (ADR 0003 D2) | spine |
| `src/types/safe-integer.ts` | `safeInteger()`: every other `bigint` (a count, B24's `gateway_cost_micro_usd`) with the same guards under a name that is not money | spine |
| `src/types/exact-integer.ts` | the guards both share | spine |
| `src/types/fx-rate.ts` | `fxRate()`: `numeric(20,10)` ⇄ decimal string; a write with an 11th decimal or an 11th integer digit is refused rather than rounded (ADR 0003 D3). It throws inside a relational nested read (`with:`), which Drizzle 0.45 sends through JSON — read a rate there with `extras` and `::text` (below) | spine |
| `src/types/jsonb.ts` | `jsonbValue()`: returns the value postgres.js parsed, so a stored jsonb string stays a string (AGENTS.md §9) | spine |
| `src/types/bytea.ts` | `bytea()`: Drizzle 0.45 has none. It reads bytes from a core select and, inside a relational nested read (`with:`), the hex text Postgres prints for them; anything else throws `ByteaError` (below) | spine |
| `src/vocabularies.ts` | the value sets SQL CHECKs enforce, one block-comment section per lane, append-only (programme §3 rule 5); `vocabularies.test.ts` compares every tuple with its CHECK, values and order | each lane, inside its section |
| `src/schema/*.ts` | derived: one file per `schemas/NN_<name>.sql` that creates a `public` table, every `private` table in `private.ts`; a file with an array column says above it what the element type does not promise (below) | `bun run schema:derive` only |
| `src/queries/*.ts` | Space-scoped query functions taking `(db: Db, spaceId, …)`, the shared `Db` handle (`queries/db.ts`) and returned-event type (`queries/events.ts`), imported via `@sumdoor/db/queries/<name>` with no barrel and no query in the root export | each lane, one file per domain slice |
| `src/client.ts` | `createDatabase(url)`: the Drizzle client over the derived schema, on postgres.js with `max: 8`. It opens no connection at import. It refuses an unset, blank or non-Postgres `DATABASE_URL`, and the message never holds the URL (DS-134) | spine |
| `src/retry.ts` | `withReconnect(run)`: runs `run` one more time when the first attempt lost its connection (`CONNECTION_CLOSED`, `57P01` or `ECONNRESET`, also on a `cause`). The caller wraps only work that is safe to run two times (DS-134) | spine |
| `drizzle.config.ts` | `drizzle-kit pull` settings; refuses `generate`, `migrate`, `push`, `drop`, `export` and `up` | spine |

## Changing the schema

1. Write the SQL: the declarative file in your band and its hand-written migration (sessions.md §4 step 1); apply it to your stack.
2. A new CHECK that lists text values (`in (…)`, `<@ array[…]`, `= '…'`) gets a tuple in your lane's section of `src/vocabularies.ts`, registered on its `schema.table.column` — the derived column is then typed with it. The column is `text` (REVIEW.md §2.1) or `varchar(n)`, or `text[]` or `varchar(n)[]`; the derivation refuses a tuple on any other type, a `char(n)` and a `text[][]` included, and a list Postgres prints with no quoted value (`n in (1, 2)`) is not a vocabulary and needs none.
3. `bun run schema:derive`, then `bun run schema:drift` — both checks at 0. Commit the derived files with the SQL.

The derivation keeps tables, columns, types, nullability, primary keys and defaults — what Drizzle needs to type and build queries. Policies, constraints, indexes and foreign keys stay in SQL. Money columns are `<name>_minor bigint` and derive as `minorUnits()`; any other `bigint` derives as `safeInteger()`; a `*_minor` column of any other type is refused, and so is a `bigint` identity column, because Drizzle 0.45.3 gives a custom type no identity builder (an `integer` or `smallint` identity derives as Drizzle's own). An array of `bigint`, `numeric(20,10)`, `jsonb` or `bytea` is refused too: `minorUnits()`, `safeInteger()`, `fxRate()`, `jsonbValue()` and `bytea()` are each built and tested for a single value; an array of any other type the derivation has a builder for derives as that builder with `.array()`. `schema:derive` and `schema:drift` refuse a stack whose applied migrations differ from `migrations/` — a version, a file name or a statement, whitespace and a final semicolon aside — so after editing an applied migration, `supabase db reset` first. The tests of `packages/db` need the local stack: `DATABASE_URL` when the environment sets it, under `bun run test` too (`turbo.json` passes it through turbo's strict mode), else the default stack's `sumdoor_api` login. On a lane, `stack:new` links `packages/db/.env` to the root `.env`, so the tests use the lane's `DATABASE_URL` (RUNBOOK §stack:new). Without a database the database-backed files fail, naming the stack, and pass nothing.

## What an array column's type does not promise

`text[]` fixes neither the number of dimensions nor NOT NULL elements, so a derived `string[]` is less than SQL admits wherever no CHECK refuses the rest. Measured on postgres 3.4.9 and drizzle-orm 0.45.3, by a core select (`src/types/round-trip.test.ts`): a NULL element arrives as the string `"NULL"`, the value a stored `'NULL'` string gives, and a two-dimensional value arrives nested. An array of another element type follows what its element is read as: a NULL element arrives as the string `"NULL"` among strings (a `uuid[]`, a `date[]`, a `numeric(p, s)[]`), as `NaN` among numbers (`smallint[]`, `integer[]`, `real[]`, `double precision[]`) and as `false` in a `boolean[]`, which is a valid value of the derived type. A two-dimensional value arrives nested in ten of the 14 element types an array derives with; the read of a nested `date[]`, `timestamp[]` or `timestamptz[]` throws, and a nested `numeric(p, s)[]` comes back with each inner array as one comma-joined string. In v0, `platform_admin.capabilities`' CHECK refuses a NULL element and still admits a repeated element and two dimensions; no CHECK reads the elements of `api_keys.scopes`, `api_keys.disabled_tools`, the three OAuth `scopes`, `oauth_clients.redirect_uris` or `spaces.flags`. The Block that writes such a column adds the CHECK or narrows what its door reads (DS-111).

## Reading a rate through a relation

Drizzle 0.45's relational queries build a nested `with:` relation with `json_build_array`, which is read through `JSON.parse`, so a `numeric(20,10)` arrives as a JS number that has already lost digits; `fxRate()` throws `FxRateError` there instead of returning a rounded rate. Leave the column out and select its text:

```ts
db.query.accounts.findMany({
  with: {
    transactions: {
      columns: { fxRate: false },
      extras: (t, { sql }) => ({ fxRate: sql<string>`${t.fxRate}::text`.as("fx_rate_text") }),
    },
  },
});
```

A core `select()` and a top-level `findMany()` read the column as it is. Re-measure on the Drizzle 1.0 upgrade (RQB v2); `src/types/round-trip.test.ts` holds both cases.

A `bytea` on that path arrives as the hex text Postgres prints for it (`\x00ff`), which holds every byte: `bytea()` decodes it to the bytes a top-level read gives, and throws `ByteaError` for text in any other form and for a number. The message names the type and length that arrived, never the content.
