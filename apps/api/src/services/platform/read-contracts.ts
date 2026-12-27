import type { Db } from "@sumdoor/db/queries/db";
import { accountKindLabels as accountKindLabelsTable, countryProfiles } from "@sumdoor/db/schema";
import type { AccountKind } from "@sumdoor/db/vocabularies";
import { ACCOUNT_KINDS } from "@sumdoor/db/vocabularies";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";

export type CountryDefaults = {
  readonly code: string;
  readonly currencyDefault: string;
  readonly localeDefault: string;
  readonly timezoneDefault: string;
};

export type AccountKindLabels = {
  readonly kind: AccountKind;
  readonly labels: Readonly<Record<string, string>>;
};

const KIND_LABELS = z.array(
  z.object({ kind: z.enum(ACCOUNT_KINDS), labels: z.record(z.string(), z.string()) }),
);

/** The onboarding defaults of each country with a profile (ADR 0012 D1). */
export async function countryDefaults(db: Db): Promise<readonly CountryDefaults[]> {
  return db
    .select({
      code: countryProfiles.code,
      currencyDefault: countryProfiles.currencyDefault,
      localeDefault: countryProfiles.localeDefault,
      timezoneDefault: countryProfiles.timezoneDefault,
    })
    .from(countryProfiles)
    .orderBy(asc(countryProfiles.code));
}

/** The names of each Account kind in one market, keyed by copy locale (ADR 0012 D1). */
export async function accountKindLabels(
  db: Db,
  countryCode: string,
): Promise<readonly AccountKindLabels[]> {
  const rows = await db
    .select({ kind: accountKindLabelsTable.kind, labels: accountKindLabelsTable.labels })
    .from(accountKindLabelsTable)
    .where(eq(accountKindLabelsTable.countryCode, countryCode))
    .orderBy(asc(accountKindLabelsTable.kind));
  return KIND_LABELS.parse(rows);
}
