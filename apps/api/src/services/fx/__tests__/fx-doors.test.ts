import { afterAll, afterEach, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import { createHash } from "node:crypto";

import { EXIT_CODES } from "@sumdoor/cli";
import { sql } from "drizzle-orm";

import {
  asServiceRole,
  keepPatReadLastUsed,
  openDatabase,
  OWNER_ID,
  SEED_PAT_READ,
  serveJwks,
  spaceIdOf,
  type TestJwks,
  withPinnedDay,
} from "../../../__tests__/harness";
import { snapshotTools } from "../../../mcp/tools-snapshot";
import { snapshotDocument } from "../../../rest/openapi-snapshot";
import { type Call, DOORS, type FourFxDoors, openFourFxDoors } from "./four-fx-doors";

// Source: SEEDED_TODAY of packages/supabase/src/index.ts, a Saturday that carries the rates of Friday.
const SEEDED_TODAY = "2026-10-31";
const BEFORE_ALL_RATES = "1990-01-01";
const NO_PIN = "";
const NOTICE = "Source: European Central Bank (ECB) euro foreign exchange reference rates";
const CALCULATED = "A rate that does not start from EUR is calculated from these euro rates";
const NO_RATE = { state: "not_available", reason: "missing_rate" };

const database = openDatabase();
const keyIds: string[] = [];

let jwks: TestJwks;
let doors: FourFxDoors;
let ownerJwt: string;
let restorePatRead: () => Promise<unknown>;

async function mintOwnerKey(scopes: readonly string[], disabledTools: readonly string[] = []) {
  const id = crypto.randomUUID();
  const token = `sumdoor_pat_fx_${id.replaceAll("-", "")}`;
  const hash = createHash("sha256").update(token).digest("hex");
  keyIds.push(id);
  await asServiceRole(
    database,
    sql`insert into private.api_keys
      (id, user_id, space_id, name, hash, prefix, hint, scopes, disabled_tools)
      select ${id}, ${OWNER_ID}, ${await spaceIdOf(database, OWNER_ID)}, ${`fx-${id}`}, ${hash},
        'sumdoor_pat_', '0000',
        array(select jsonb_array_elements_text(${JSON.stringify(scopes)}::jsonb)),
        array(select jsonb_array_elements_text(${JSON.stringify(disabledTools)}::jsonb))`,
  );
  return token;
}

beforeAll(async () => {
  restorePatRead = await keepPatReadLastUsed(database);
  jwks = await serveJwks();
  ownerJwt = await jwks.sign(OWNER_ID);
  doors = openFourFxDoors(database, jwks.supabaseUrl);
});

afterEach(() => {
  setSystemTime();
});

afterAll(async () => {
  doors.close();
  for (const id of keyIds) {
    await asServiceRole(database, sql`delete from private.api_keys where id = ${id}`);
  }
  await restorePatRead();
  await jwks.stop();
  await database.$client.end();
});

const answersOfOwner = (call: Omit<Call, "bearer">) =>
  Promise.all(
    DOORS.map((door) =>
      doors.call(door, { ...call, bearer: door === "trpc" ? ownerJwt : SEED_PAT_READ }),
    ),
  );

const onEachDoor = <T>(answer: T): T[] => DOORS.map(() => answer);

describe("[control:B12-S4-READ-BACK] the owner reads one answer on the four Doors (REVIEW.md §4.3)", () => {
  test("a rate, its day and its source", async () => {
    const input = { base: "GBP", quote: "EUR", date: "2026-04-05" };
    expect(await answersOfOwner({ procedure: "fx.ratesGet", input })).toEqual(
      onEachDoor({
        data: {
          state: "ready",
          data: { ...input, rateDate: "2026-04-05", rate: "1.1460923980", source: "ecb" },
        },
      }),
    );
  });

  test.each([
    [123_457, "JPY", "GBP", 58_563, "0.0047435577"],
    [-1999, "USD", "GBP", -1513, "0.7570759219"],
  ])(
    "%d %s in %s on Easter Sunday is %d",
    async (amountMinor, currency, to, convertedMinor, rate) => {
      const input = { amountMinor, currency, to, date: "2026-04-05" };
      expect(await answersOfOwner({ procedure: "fx.ratesConvert", input })).toEqual(
        onEachDoor({
          data: {
            state: "ready",
            data: {
              amountMinor: convertedMinor,
              currency: to,
              rate,
              rateDate: "2026-04-05",
              source: "ecb",
            },
          },
        }),
      );
    },
  );

  test("a call with no date reads the pinned day", async () => {
    await withPinnedDay(SEEDED_TODAY, async () => {
      const pair = { base: "EUR", quote: "GBP" };
      const rate = { rate: "0.8338000000", rateDate: SEEDED_TODAY, source: "ecb" };
      expect(await answersOfOwner({ procedure: "fx.ratesGet", input: pair })).toEqual(
        onEachDoor({ data: { state: "ready", data: { ...pair, date: SEEDED_TODAY, ...rate } } }),
      );
      const amount = { amountMinor: 2500, currency: "EUR", to: "GBP" };
      expect(await answersOfOwner({ procedure: "fx.ratesConvert", input: amount })).toEqual(
        onEachDoor({
          data: { state: "ready", data: { amountMinor: 2084, currency: "GBP", ...rate } },
        }),
      );
    });
  });

  test("a call with no date and no pinned day reads today in the time zone of the owner, not in UTC", async () => {
    setSystemTime(new Date("2026-07-15T23:30:00Z"));
    await withPinnedDay(NO_PIN, async () => {
      const day = "2026-07-16";
      const pair = { base: "EUR", quote: "GBP" };
      const rate = { rate: "0.8487300000", rateDate: day, source: "ecb" };
      expect(await answersOfOwner({ procedure: "fx.ratesGet", input: pair })).toEqual(
        onEachDoor({ data: { state: "ready", data: { ...pair, date: day, ...rate } } }),
      );
      const amount = { amountMinor: 2500, currency: "EUR", to: "GBP" };
      expect(await answersOfOwner({ procedure: "fx.ratesConvert", input: amount })).toEqual(
        onEachDoor({
          data: { state: "ready", data: { amountMinor: 2122, currency: "GBP", ...rate } },
        }),
      );
    });
  });

  test("a day after the last stored rate gives the day of that rate, not the day asked", async () => {
    const date = "2026-11-15";
    const rate = { rate: "0.8338000000", rateDate: SEEDED_TODAY, source: "ecb" };
    const pair = { base: "EUR", quote: "GBP", date };
    expect(await answersOfOwner({ procedure: "fx.ratesGet", input: pair })).toEqual(
      onEachDoor({ data: { state: "ready", data: { ...pair, ...rate } } }),
    );
    const amount = { amountMinor: 2500, currency: "EUR", to: "GBP", date };
    expect(await answersOfOwner({ procedure: "fx.ratesConvert", input: amount })).toEqual(
      onEachDoor({
        data: { state: "ready", data: { amountMinor: 2084, currency: "GBP", ...rate } },
      }),
    );
  });

  test("a currency into itself keeps its amount at rate 1 where no rate is stored", async () => {
    const input = { amountMinor: 1234, currency: "GBP", to: "GBP", date: BEFORE_ALL_RATES };
    expect(await answersOfOwner({ procedure: "fx.ratesConvert", input })).toEqual(
      onEachDoor({
        data: {
          state: "ready",
          data: {
            amountMinor: 1234,
            currency: "GBP",
            rate: "1.0000000000",
            rateDate: BEFORE_ALL_RATES,
            source: "ecb",
          },
        },
      }),
    );
  });
});

describe("[control:B12-S4-MISSING] a missing rate on the four Doors", () => {
  test.each([
    ["a day before the first rate", "GBP", "EUR", BEFORE_ALL_RATES],
    ["a currency that the ECB does not publish", "BHD", "GBP", SEEDED_TODAY],
    ["XXX, which currencies holds", "XXX", "XXX", SEEDED_TODAY],
  ])("I10_missing_rate_blocks: %s gives no figure", async (_name, from, to, date) => {
    const rate = { base: from, quote: to, date };
    const amount = { amountMinor: 1000, currency: from, to, date };
    expect(await answersOfOwner({ procedure: "fx.ratesGet", input: rate })).toEqual(
      onEachDoor({ data: NO_RATE }),
    );
    expect(await answersOfOwner({ procedure: "fx.ratesConvert", input: amount })).toEqual(
      onEachDoor({ data: NO_RATE }),
    );
  });
});

describe("[control:B12-S4-REFUSED-INPUT] an input that no Door can answer", () => {
  test.each([
    ["fx.ratesGet", { base: "HRK", quote: "GBP" }, "base: unknown currency"],
    ["fx.ratesGet", { base: "GBP", quote: "HRK" }, "quote: unknown currency"],
    ["fx.ratesGet", { base: "gbp", quote: "EUR" }, "base: a currency code is three capitals"],
    [
      "fx.ratesGet",
      { base: "GBP", quote: "EUR", date: "0000-01-01" },
      "date: a date starts at year 1",
    ],
    [
      "fx.ratesConvert",
      { amountMinor: 1, currency: "HRK", to: "GBP" },
      "currency: unknown currency",
    ],
    ["fx.ratesConvert", { amountMinor: 1, currency: "GBP", to: "HRK" }, "to: unknown currency"],
    [
      "fx.ratesConvert",
      { amountMinor: Number.MAX_SAFE_INTEGER, currency: "GBP", to: "JPY", date: SEEDED_TODAY },
      "amountMinor: the converted amount is too large",
    ],
  ] as const)("%s refuses %j with 400", async (procedure, input, reason) => {
    const [trpc, rest, mcp, cli] = await answersOfOwner({ procedure, input });
    const refusal = { code: "BAD_REQUEST", reason };
    expect([trpc, rest, cli]).toMatchObject([
      { status: 400, refusal },
      { status: 400, refusal },
      { status: 400, refusal },
    ]);
    expect(mcp).toMatchObject({ refusal });
  });

  test("a fraction of a minor unit and an unknown field answer 400 on REST", async () => {
    const amount = { currency: "GBP", to: "EUR" };
    for (const input of [
      { ...amount, amountMinor: 10.5 },
      { ...amount, amountMinor: 10, day: SEEDED_TODAY },
    ]) {
      expect(
        await doors.call("rest", { bearer: SEED_PAT_READ, procedure: "fx.ratesConvert", input }),
      ).toMatchObject({ status: 400, refusal: { code: "BAD_REQUEST" } });
    }
  });
});

const CALLS = [
  { procedure: "fx.ratesGet", input: { base: "GBP", quote: "EUR" } },
  { procedure: "fx.ratesConvert", input: { amountMinor: 1, currency: "GBP", to: "EUR" } },
] as const;

describe("[control:B12-S4-PERSONAS] who can read a rate (REVIEW.md §2.2)", () => {
  test("DENY a key without reports.read · 403 names the Scope on the four Doors, and no tool is listed", async () => {
    const bearer = await mintOwnerKey(["profile.read"]);
    const refused = {
      status: 403,
      refusal: { code: "SCOPE_REQUIRED", requiredScope: "reports.read" },
    };
    for (const call of CALLS) {
      expect(await Promise.all(DOORS.map((door) => doors.call(door, { ...call, bearer })))).toEqual(
        onEachDoor(refused),
      );
    }
    expect(await doors.tools(bearer)).toEqual(["profile_get", "profile_options", "onboarding_get"]);
  });

  test("DENY no bearer · 401 on tRPC, REST and MCP, and the CLI stops with the auth exit code", async () => {
    for (const call of CALLS) {
      for (const door of ["trpc", "rest", "mcp"] as const) {
        expect(await doors.call(door, { ...call, bearer: null })).toMatchObject({
          status: 401,
          refusal: { code: "UNAUTHORIZED" },
        });
      }
    }
    const signedOut = await doors.cli(null, ["fx", "rates-get", "--base", "GBP", "--quote", "EUR"]);
    expect([signedOut.exitCode, signedOut.stdout]).toEqual([EXIT_CODES.AUTH, ""]);
  });

  test("a tool in disabled_tools is absent from tools/list, and a call of it answers 403", async () => {
    const bearer = await mintOwnerKey(["reports.read"], ["fx_rates_convert"]);
    expect(await doors.tools(bearer)).toEqual([
      "reports_sankey",
      "reports_cash_flow",
      "reports_spending_by_category",
      "reports_fixed_vs_variable",
      "reports_savings_rate",
      "reports_fees_and_interest",
      "reports_net_worth",
      "fx_rates_get",
    ]);
    expect(await doors.call("mcp", { ...CALLS[1], bearer })).toMatchObject({
      status: 403,
      refusal: { code: "FORBIDDEN" },
    });
  });
});

describe("[control:B12-S4-ATTRIBUTION] the ECB is named as the source (NOTICE.md §2.3)", () => {
  const RATE = ["fx", "rates-get", "--base", "GBP", "--quote", "EUR"];

  test("each tool description names it, and OpenAPI names it on each source field", () => {
    const tools = snapshotTools().filter(({ operationId }) => operationId.startsWith("fx."));
    expect(tools.map(({ name }) => name)).toEqual(["fx_rates_get", "fx_rates_convert"]);
    for (const { description } of tools) expect(description).toEndWith(`${NOTICE}. ${CALCULATED}.`);
    const { paths } = snapshotDocument();
    for (const path of ["/v1/fx/rates", "/v1/fx/convert"]) {
      expect(JSON.stringify(paths[path]?.get?.responses["200"])).toContain(
        `"description":"${NOTICE}. ${CALCULATED}."`,
      );
    }
  });

  test("the table of a rate and of a conversion ends with it, and the help names it", async () => {
    const onEasterSunday = ["--date", "2026-04-05"];
    const amount = ["fx", "rates-convert", "--amount-minor", "-1999", "--currency", "USD"];
    const rate = await doors.cli(SEED_PAT_READ, ["--table", ...RATE, ...onEasterSunday]);
    const converted = await doors.cli(
      SEED_PAT_READ,
      ["--table", ...amount, "--to", "GBP"].concat(onEasterSunday),
    );
    for (const { exitCode, stdout } of [rate, converted]) {
      expect(exitCode).toBe(EXIT_CODES.OK);
      expect(stdout).toEndWith(`\n\n${NOTICE}\n${CALCULATED}\n`);
    }
    expect(rate.stdout).toMatch(/^rate +1\.1460923980 *$/m);
    expect(converted.stdout).toMatch(/^amountMinor +-1513 *$/m);
    for (const verb of ["rates-get", "rates-convert"]) {
      const help = await doors.cli(null, ["fx", verb, "--help"]);
      expect(help.stdout.replace(/\s+/g, " ")).toContain(`${NOTICE}. ${CALCULATED}`);
    }
  });

  test("the table of a missing rate gives no figure and no source", async () => {
    const { exitCode, stdout } = await doors.cli(SEED_PAT_READ, [
      "--table",
      ...RATE,
      "--date",
      BEFORE_ALL_RATES,
    ]);
    expect(exitCode).toBe(EXIT_CODES.OK);
    expect(stdout).toBe("not_available\n");
  });
});
