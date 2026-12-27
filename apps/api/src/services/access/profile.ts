import { countries, currencies, spaces, users } from "@sumdoor/db";
import { createServerTranslator, SOURCE_LOCALE } from "@sumdoor/i18n";
import { asc, eq, ne, sql } from "drizzle-orm";
import { z } from "zod";

import type { Transaction } from "../../trpc/context";
import type { DispatchHooks, TriggerAfterCommit } from "../../trpc/init";
import type { DomainEvent } from "../emission";
import { baseCurrencyRun, baseCurrencySwitchCounts } from "../fx/read-contracts";
import { accountCount } from "../ledger/read-contracts";
import { countryDefaults } from "../platform/read-contracts";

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
    baseCurrencyRun: z
      .object({
        id: z.guid(),
        to: CURRENCY_CODE,
        status: z.enum(["running", "failed"]),
        startedAt: z.string(),
      })
      .nullable(),
    homeCountry: z.string().nullable(),
  }),
});

export const SAVED_PROFILE = PROFILE.extend({ baseCurrencyRunId: z.uuid().nullable() });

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

export const PROFILE_REQUEST = PROFILE_UPDATE.extend({
  dryRun: z.boolean().optional().describe("Preview the effect without saving any field."),
});

export type ProfileUpdate = z.output<typeof PROFILE_UPDATE>;

const PROFILE_FIELD = PROFILE_UPDATE.keyof();
type ProfileField = z.output<typeof PROFILE_FIELD>;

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

export type ProfileRefusal = "unknown_country" | "unknown_currency" | "recompute_open";

type CurrencySwitch = { readonly from: string; readonly to: string };
type ProfileSave = {
  readonly before: Profile;
  readonly changes: ProfileUpdate;
  readonly recompute: CurrencySwitch | null;
};

type Owner = { readonly userId: string; readonly spaceId: string };

const profileRows = (db: Transaction, userId: string) =>
  db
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

type ProfileRow = Awaited<ReturnType<typeof profileRows>>[number];

async function profileOf(db: Transaction, row: ProfileRow | undefined): Promise<Profile> {
  if (row === undefined) throw new Error("profile: the principal's User has no row it can read");
  const { spaceId, baseCurrency, homeCountry, ...user } = row;
  const run = await baseCurrencyRun(db, spaceId);
  return { ...user, space: { id: spaceId, baseCurrency, homeCountry, baseCurrencyRun: run } };
}

export async function readProfile(db: Transaction, userId: string): Promise<Profile> {
  const [row] = await profileRows(db, userId);
  return profileOf(db, row);
}

async function lockProfile(db: Transaction, userId: string): Promise<Profile> {
  const [row] = await profileRows(db, userId).for("no key update");
  return profileOf(db, row);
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

// Source: B12 Contracts › Base currency switch — the Door (DS-171).
export async function prepareProfileSave(
  db: Transaction,
  owner: Owner,
  input: ProfileUpdate,
): Promise<{ ok: true; save: ProfileSave } | { ok: false; refusal: ProfileRefusal }> {
  const { baseCurrency: to, ...other } = input;
  if (input.homeCountry !== undefined && !(await isCountry(db, input.homeCountry))) {
    return { ok: false, refusal: "unknown_country" };
  }
  if (to !== undefined && !(await isCurrency(db, to))) {
    return { ok: false, refusal: "unknown_currency" };
  }
  const before = await lockProfile(db, owner.userId);
  const { id, baseCurrency: from, baseCurrencyRun: run } = before.space;
  const direct = { ok: true, save: { before, changes: input, recompute: null } } as const;
  if (to === undefined || (from === to && run === null)) return direct;
  if (from !== to || run?.status === "failed") {
    // A first Account insert holds FOR KEY SHARE on this Space until its transaction ends.
    await db.select({ id: spaces.id }).from(spaces).where(eq(spaces.id, id)).for("update");
  }
  if ((await accountCount(db, id)) === 0) return direct;
  if (run?.status === "running") return { ok: false, refusal: "recompute_open" };
  if (from === null) throw new Error("A Space with an Account needs a Base currency");
  return { ok: true, save: { before, changes: other, recompute: { from, to } } };
}

export async function switchEffect(db: Transaction, spaceId: string, { from, to }: CurrencySwitch) {
  const counts = await baseCurrencySwitchCounts(db, spaceId);
  const t = createServerTranslator({ locale: SOURCE_LOCALE, namespace: "settings" });
  const names = new Intl.DisplayNames(SOURCE_LOCALE, { type: "currency" });
  const target = names.of(to) ?? to;
  const effect =
    from === to
      ? t("general.repairEffect", { to: target, count: counts.rowsToSnapshot })
      : t("general.switchEffect", {
          from: names.of(from) ?? from,
          to: target,
          count: counts.rowsToSnapshot,
        });
  return [
    effect,
    t("general.lockedEffect", { count: counts.rowsLocked }),
    t("general.updatingEffect"),
  ].join(" ");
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

function profileUpdated(spaceId: string, fields: readonly ProfileField[]): DomainEvent {
  return { event: "profile.updated", keyParts: [spaceId], payload: { fields } };
}

const isSpaceField = (field: ProfileField) => field === "homeCountry" || field === "baseCurrency";

function changedFields({ space, ...user }: Profile, input: ProfileUpdate): ProfileField[] {
  const current = { ...user, homeCountry: space.homeCountry, baseCurrency: space.baseCurrency };
  return PROFILE_FIELD.options.filter(
    (field) => input[field] !== undefined && input[field] !== current[field],
  );
}

export async function updateProfile(
  db: Transaction,
  owner: Owner,
  { before, changes, recompute }: ProfileSave,
  triggerAfterCommit: TriggerAfterCommit,
) {
  const { homeCountry, baseCurrency, ...userFields } = changes;
  const changed = changedFields(before, changes);
  if (!changed.every(isSpaceField)) {
    await db.update(users).set(userFields).where(eq(users.id, owner.userId));
  }
  if (changed.some(isSpaceField)) {
    await db
      .update(spaces)
      .set({
        homeCountry,
        baseCurrency: changed.includes("baseCurrency") ? baseCurrency : undefined,
      })
      .where(eq(spaces.id, owner.spaceId));
  }
  const onboardedNow = await stampOnboarded(db, owner);
  const profile = await readProfile(db, owner.userId);
  const movedTo =
    before.onboardedAt !== null && changed.includes("homeCountry") ? homeCountry : undefined;
  const isNamed = (field: ProfileField) =>
    onboardedNow ? isSpaceField(field) : movedTo !== undefined && field === "homeCountry";
  const unnamed = changed.filter((field) => !isNamed(field));
  const events: DomainEvent[] = [
    ...(onboardedNow ? [spaceOnboarded(profile)] : []),
    ...(movedTo === undefined
      ? []
      : [homeCountryChanged(owner.spaceId, before.space.homeCountry, movedTo)]),
    ...(unnamed.length > 0 ? [profileUpdated(owner.spaceId, unnamed)] : []),
  ];
  if (recompute === null) {
    return { profile: { ...profile, baseCurrencyRunId: null }, events, switchDispatch: null };
  }

  const runId = crypto.randomUUID();
  const event: DomainEvent = {
    event: "profile.base_currency_changed",
    keyParts: [owner.spaceId, recompute.to],
    payload: recompute,
  };
  const trigger = (hooks: DispatchHooks) =>
    triggerAfterCommit(
      "ledger.recompute_base",
      { runId, spaceId: owner.spaceId, ...recompute },
      { idempotencyKey: `ledger.recompute_base:${runId}:${recompute.to}` },
      hooks,
    );
  return {
    profile: { ...profile, baseCurrencyRunId: runId },
    events,
    switchDispatch: { event, trigger },
  };
}

export async function readProfileOptions(db: Transaction): Promise<ProfileOptions> {
  const defaults = new Map((await countryDefaults(db)).map((row) => [row.code, row]));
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
    countries: countryRows.map(
      ({ code }) =>
        defaults.get(code) ?? {
          code,
          currencyDefault: null,
          localeDefault: null,
          timezoneDefault: null,
        },
    ),
    currencies: currencyRows,
  };
}
