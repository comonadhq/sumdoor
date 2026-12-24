import { countries, currencies, spaces, users } from "@sumdoor/db";
import { asc, eq, ne, sql } from "drizzle-orm";
import { z } from "zod";

import type { Transaction } from "../../trpc/context";
import type { DomainEvent } from "../emission";

// Source: B05 Contracts › `profile.get` / `profile.update` and › `profile.options`; DZ-77.
const NO_CURRENCY = "XXX";

const COUNTRY_CODE = z.string().regex(/^[A-Z]{2}$/, { error: "a country code is two capitals" });
const CURRENCY_CODE = z
  .string()
  .regex(/^[A-Z]{3}$/, { error: "a currency code is three capitals" })
  .refine((code) => code !== NO_CURRENCY, { error: `${NO_CURRENCY} is never a Base currency` });
const TEXT = z.string().min(1);

function isLocale(tag: string): boolean {
  try {
    return Intl.getCanonicalLocales(tag).length === 1;
  } catch {
    return false;
  }
}

const UTC_OFFSET = /^[+-]/;

function isTimeZone(name: string): boolean {
  try {
    const { timeZone } = new Intl.DateTimeFormat("en", { timeZone: name }).resolvedOptions();
    return !UTC_OFFSET.test(timeZone);
  } catch {
    return false;
  }
}

const LOCALE = TEXT.refine(isLocale, { error: "a locale is a BCP 47 tag" });
const TIME_ZONE = TEXT.refine(isTimeZone, { error: "a time zone is an IANA name" });

export const PROFILE = z.object({
  id: z.guid(),
  email: z.string().nullable(),
  fullName: z.string().nullable(),
  locale: z.string().nullable(),
  timezone: z.string().nullable(),
  dateFormat: z.string().nullable(),
  numberFormat: z.string().nullable(),
  onboardedAt: z.iso.datetime({ offset: true }).nullable(),
  space: z.object({
    id: z.guid(),
    baseCurrency: z.string().nullable(),
    homeCountry: z.string().nullable(),
  }),
});

export type Profile = z.output<typeof PROFILE>;

export const PROFILE_UPDATE = z.strictObject({
  fullName: TEXT.optional(),
  locale: LOCALE.optional(),
  timezone: TIME_ZONE.optional(),
  dateFormat: TEXT.optional(),
  numberFormat: TEXT.optional(),
  homeCountry: COUNTRY_CODE.optional(),
  baseCurrency: CURRENCY_CODE.optional(),
});

export type ProfileUpdate = z.output<typeof PROFILE_UPDATE>;

export const PROFILE_OPTIONS = z.object({
  countries: z.array(
    z.object({
      code: z.string(),
      currencyDefault: z.string().nullable(),
      localeDefault: z.string().nullable(),
      timezoneDefault: z.string().nullable(),
    }),
  ),
  currencies: z.array(z.object({ code: z.string(), exponent: z.number().int() })),
});

export type ProfileOptions = z.output<typeof PROFILE_OPTIONS>;

export type ProfileRefusal = "unknown_country" | "unknown_currency" | "base_currency_locked";

export type ProfileUpdated =
  | { readonly ok: true; readonly profile: Profile; readonly events: readonly DomainEvent[] }
  | { readonly ok: false; readonly refusal: ProfileRefusal };

export type LedgerReads = {
  readonly accountCount: (db: Transaction, spaceId: string) => Promise<number>;
};

type Owner = { readonly userId: string; readonly spaceId: string };

export async function readProfile(db: Transaction, userId: string): Promise<Profile> {
  const [row] = await db
    .select({
      id: users.id,
      email: users.email,
      fullName: users.fullName,
      locale: users.locale,
      timezone: users.timezone,
      dateFormat: users.dateFormat,
      numberFormat: users.numberFormat,
      onboardedAt: sql<string | null>`to_json(${users.onboardedAt}) #>> '{}'`,
      spaceId: spaces.id,
      baseCurrency: spaces.baseCurrency,
      homeCountry: spaces.homeCountry,
    })
    .from(users)
    .innerJoin(spaces, eq(spaces.ownerId, users.id))
    .where(eq(users.id, userId));
  if (row === undefined) throw new Error("profile: the principal's User has no row it can read");
  const { spaceId, baseCurrency, homeCountry, ...user } = row;
  return { ...user, space: { id: spaceId, baseCurrency, homeCountry } };
}

async function isCountry(db: Transaction, code: string): Promise<boolean> {
  const found = await db
    .select({ code: countries.code })
    .from(countries)
    .where(eq(countries.code, code));
  return found.length === 1;
}

async function isCurrency(db: Transaction, code: string): Promise<boolean> {
  const found = await db
    .select({ code: currencies.code })
    .from(currencies)
    .where(eq(currencies.code, code));
  return found.length === 1;
}

async function baseCurrencyOf(db: Transaction, spaceId: string): Promise<string | null> {
  const [space] = await db
    .select({ baseCurrency: spaces.baseCurrency })
    .from(spaces)
    .where(eq(spaces.id, spaceId));
  return space?.baseCurrency ?? null;
}

async function baseCurrencyRefusal(
  db: Transaction,
  owner: Owner,
  baseCurrency: string,
  ledger: LedgerReads,
): Promise<ProfileRefusal | null> {
  if ((await baseCurrencyOf(db, owner.spaceId)) === baseCurrency) return null;
  if (!(await isCurrency(db, baseCurrency))) return "unknown_currency";
  if ((await ledger.accountCount(db, owner.spaceId)) > 0) return "base_currency_locked";
  return null;
}

async function lockHomeCountry(db: Transaction, spaceId: string): Promise<string | null> {
  const [space] = await db
    .select({ homeCountry: spaces.homeCountry })
    .from(spaces)
    .where(eq(spaces.id, spaceId))
    .for("update");
  return space?.homeCountry ?? null;
}

async function isOnboarded(db: Transaction, userId: string): Promise<boolean> {
  const [user] = await db
    .select({ onboardedAt: users.onboardedAt })
    .from(users)
    .where(eq(users.id, userId));
  return user !== undefined && user.onboardedAt !== null;
}

async function stampOnboarded(db: Transaction, owner: Owner): Promise<boolean> {
  const stamped = await db.execute(sql`update public.users u set onboarded_at = now()
    where u.id = ${owner.userId} and u.onboarded_at is null
      and exists (select 1 from public.spaces s where s.id = ${owner.spaceId}
        and s.home_country is not null and s.base_currency is not null)
    returning u.id`);
  return stamped.length > 0;
}

function spaceOnboarded({ space }: Profile): DomainEvent {
  return {
    event: "space.onboarded",
    keyParts: [space.id],
    payload: { homeCountry: space.homeCountry, baseCurrency: space.baseCurrency },
  };
}

function homeCountryChanged(spaceId: string, from: string | null, to: string): DomainEvent {
  return {
    event: "profile.home_country_changed",
    keyParts: [spaceId, to],
    payload: { from, to },
  };
}

export async function updateProfile(
  db: Transaction,
  owner: Owner,
  input: ProfileUpdate,
  ledger: LedgerReads,
): Promise<ProfileUpdated> {
  const { homeCountry, baseCurrency, ...userFields } = input;
  if (homeCountry !== undefined && !(await isCountry(db, homeCountry))) {
    return { ok: false, refusal: "unknown_country" };
  }
  if (baseCurrency !== undefined) {
    const refusal = await baseCurrencyRefusal(db, owner, baseCurrency, ledger);
    if (refusal !== null) return { ok: false, refusal };
  }
  const writesSpace = homeCountry !== undefined || baseCurrency !== undefined;
  const previousCountry = writesSpace ? await lockHomeCountry(db, owner.spaceId) : null;
  const wasOnboarded = writesSpace && (await isOnboarded(db, owner.userId));
  if (Object.values(userFields).some((value) => value !== undefined)) {
    await db.update(users).set(userFields).where(eq(users.id, owner.userId));
  }
  if (writesSpace) {
    await db.update(spaces).set({ homeCountry, baseCurrency }).where(eq(spaces.id, owner.spaceId));
  }
  const onboardedNow = await stampOnboarded(db, owner);
  const profile = await readProfile(db, owner.userId);
  const countryMoved = homeCountry !== undefined && homeCountry !== previousCountry;
  const events = [
    ...(onboardedNow ? [spaceOnboarded(profile)] : []),
    ...(wasOnboarded && countryMoved
      ? [homeCountryChanged(owner.spaceId, previousCountry, homeCountry)]
      : []),
  ];
  return { ok: true, profile, events };
}

export async function readProfileOptions(db: Transaction): Promise<ProfileOptions> {
  const countryRows = await db
    .select({ code: countries.code })
    .from(countries)
    .orderBy(asc(countries.code));
  const currencyRows = await db
    .select({ code: currencies.code, exponent: currencies.exponent })
    .from(currencies)
    .where(ne(currencies.code, NO_CURRENCY))
    .orderBy(asc(currencies.code));
  return {
    countries: countryRows.map(({ code }) => ({
      code,
      currencyDefault: null,
      localeDefault: null,
      timezoneDefault: null,
    })),
    currencies: currencyRows,
  };
}
