import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { categoryColour } from "@sumdoor/categories";
import type { Db } from "@sumdoor/db/queries/db";
import {
  inRole,
  openRoleTestDb,
  type RoleTestDb,
  type SeededPersonas,
} from "@sumdoor/db/test/roles";
import { sql } from "drizzle-orm";
import { z } from "zod";

import { loginAs } from "../../../__tests__/harness";
import { homeCountry } from "../../access/read-contracts";
import { createCategory } from "../categories";
import { categoriesByIds, categoryMappings } from "../read-contracts";

const TAX_PAYMENT = "GOVERNMENT_AND_NON_PROFIT_TAX_PAYMENT";

let database: RoleTestDb;
let tableOwner: RoleTestDb;
let personas: SeededPersonas;

beforeAll(async () => {
  database = await openRoleTestDb();
  tableOwner = await openRoleTestDb(loginAs("postgres", "postgres"));
  personas = await database.seededPersonas();
});
afterAll(async () => {
  await database?.close();
  await tableOwner?.close();
});

const asService = <T>(work: (db: Db) => Promise<T>) =>
  database.withRolledBackRole({ role: "sumdoor_service" }, work);

async function seeded(db: Db, slug: string): Promise<string> {
  const [row] = await db.execute(
    sql`select id from public.categories where slug = ${slug} and space_id is null`,
  );
  return z.object({ id: z.string() }).parse(row).id;
}

describe("categoryMappings", () => {
  test("a merged tax code reaches the parent only, and an unknown code is left out", async () => {
    await asService(async (db) => {
      const found = await categoryMappings(db, {
        provider: "plaid_pfc_v2",
        codes: [TAX_PAYMENT, "NOT_A_CODE", TAX_PAYMENT],
        country: "GB",
      });
      expect([...found]).toEqual([
        [TAX_PAYMENT, { categoryId: await seeded(db, "taxes"), match: "parent_only" }],
      ]);
    });
  });

  test("a code of one taxonomy is not found in another, and no code finds nothing", async () => {
    await asService(async (db) => {
      const batch = { provider: "saltedge_v6", country: null } as const;
      expect((await categoryMappings(db, { ...batch, codes: [TAX_PAYMENT] })).size).toBe(0);
      expect((await categoryMappings(db, { ...batch, codes: [] })).size).toBe(0);
    });
  });
});

describe("[control:B10-S5-MAPPING-COUNTRY] the market of a mapping", () => {
  test("the row of the home country wins, and any other country and none get the one for every market", async () => {
    const rows = await tableOwner.withRolledBackTransaction(async (db) => {
      const [everywhere, inBritain] = [await seeded(db, "taxes"), await seeded(db, "council-tax")];
      await db.execute(sql`insert into public.category_mappings
        (provider, provider_code, country, category_id, match)
        values ('ofx', 'S5-PROBE', 'GB', ${inBritain}, 'exact'),
          ('ofx', 'S5-PROBE', null, ${everywhere}, 'parent_only'),
          ('ofx', 'S5-GB-ONLY', 'GB', ${inBritain}, 'exact')`);
      const read = async (country: string | null) => {
        const codes = ["S5-PROBE", "S5-GB-ONLY"];
        return Object.fromEntries(await categoryMappings(db, { provider: "ofx", codes, country }));
      };
      return {
        expected: { everywhere, inBritain },
        read: [await read("GB"), await read("US"), await read(null)],
      };
    });
    const { everywhere, inBritain } = rows.expected;
    const every = { "S5-PROBE": { categoryId: everywhere, match: "parent_only" } } as const;
    expect(rows.read).toEqual([
      {
        "S5-PROBE": { categoryId: inBritain, match: "exact" },
        "S5-GB-ONLY": { categoryId: inBritain, match: "exact" },
      },
      every,
      every,
    ]);
  });
});

describe("categoriesByIds", () => {
  test("[control:B10-S5-BY-IDS] a role that RLS does not filter gets the Space's own and each global row, and no other Space's", async () => {
    const { owner, other } = personas;
    await database.withRolledBackRole(
      { role: "authenticated", userId: other.userId },
      async (db) => {
        const theirs = await createCategory(db, other.spaceId, { name: "Theirs" });
        if (!theirs.ok) throw new Error("the fixture was refused");
        await inRole(db, { role: "authenticated", userId: owner.userId }, async (tx) => {
          const own = await createCategory(tx, owner.spaceId, { name: "Own", colour: "chart-7" });
          if (!own.ok) throw new Error("the fixture was refused");
          await inRole(tx, { role: "sumdoor_service" }, async (service) => {
            const [visible] = await service.execute(
              sql`select count(*)::int as rows from public.categories where id = ${theirs.category.id}`,
            );
            expect(visible?.rows).toBe(1);
            const electricity = await seeded(service, "electricity-gas");
            const estimatedTax = await seeded(service, "estimated-tax");
            const found = await categoriesByIds(service, owner.spaceId, [
              estimatedTax,
              own.category.id,
              theirs.category.id,
              crypto.randomUUID(),
              electricity,
              electricity,
            ]);
            expect(new Map(found.map((category) => [category.id, category]))).toEqual(
              new Map([
                [
                  electricity,
                  {
                    id: electricity,
                    parentId: await seeded(service, "utilities"),
                    slug: "electricity-gas",
                    name: "Electricity & gas",
                    icon: "zap",
                    colour: categoryColour("electricity-gas"),
                    flowTypeDefault: "essential_regular",
                    system: false,
                    cadenceHint: null,
                    amountAgnostic: true,
                  },
                ],
                [
                  estimatedTax,
                  {
                    id: estimatedTax,
                    parentId: await seeded(service, "taxes"),
                    slug: "estimated-tax",
                    name: "Estimated tax",
                    icon: null,
                    colour: categoryColour("estimated-tax"),
                    flowTypeDefault: "essential_regular",
                    system: false,
                    cadenceHint: { months: ["01", "04", "06", "09"] },
                    amountAgnostic: false,
                  },
                ],
                [
                  own.category.id,
                  {
                    id: own.category.id,
                    parentId: null,
                    slug: "own",
                    name: "Own",
                    icon: null,
                    colour: "chart-7",
                    flowTypeDefault: null,
                    system: false,
                    cadenceHint: null,
                    amountAgnostic: false,
                  },
                ],
              ]),
            );
            expect(found).toHaveLength(3);
          });
        });
      },
    );
  });

  test("no id finds nothing", async () => {
    expect(await asService((db) => categoriesByIds(db, personas.owner.spaceId, []))).toEqual([]);
  });
});

describe("homeCountry (Access)", () => {
  test("gives the country of the Space, and null for a Space the caller cannot see", async () => {
    const { owner, other } = personas;
    const asOwner = (spaceId: string) =>
      database.withRolledBackRole({ role: "authenticated", userId: owner.userId }, (db) =>
        homeCountry(db, spaceId),
      );
    expect([await asOwner(owner.spaceId), await asOwner(other.spaceId)]).toEqual(["GB", null]);
    expect(await asService((db) => homeCountry(db, other.spaceId))).toBe("DE");
  });
});
