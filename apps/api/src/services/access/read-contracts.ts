import { currencies, type Database, spaces, users } from "@sumdoor/db";
import type { Db } from "@sumdoor/db/queries/db";
import { notificationPreferences } from "@sumdoor/notifications/policy";
import { eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";

import type { SpacePrincipal } from "../../api/resolve-principal";
import { rlsContextStatement } from "../../api/roles";

export type McpInstructionProfile = {
  readonly locale: string | null;
  readonly timezone: string | null;
  readonly baseCurrency: string | null;
};

const INSTRUCTION_PROFILE_ROW = z.object({
  locale: z.string().nullable(),
  timezone: z.string().nullable(),
  base_currency: z.string().nullable(),
});

// Source: AGENTS.md §5–§6 (published Access read contract executed inside an RLS-bound transaction).
export async function readMcpInstructionContext(
  database: Database,
  principal: SpacePrincipal,
): Promise<McpInstructionProfile | null> {
  const [row] = await database.transaction(
    async (tx) => {
      await tx.execute(rlsContextStatement(principal));
      return tx.execute(sql`select u.locale, u.timezone, s.base_currency
        from public.users u
        join public.spaces s on s.owner_id = u.id
        where u.id = ${principal.userId} and s.id = ${principal.spaceId}`);
    },
    { accessMode: "read only" },
  );
  if (row === undefined) return null;
  const parsed = INSTRUCTION_PROFILE_ROW.safeParse(row);
  if (!parsed.success) return null;
  return {
    locale: parsed.data.locale,
    timezone: parsed.data.timezone,
    baseCurrency: parsed.data.base_currency,
  };
}

/** The home country of a Space: null before onboarding, or when the caller cannot see the Space (ADR 0012 D1). */
export async function homeCountry(db: Db, spaceId: string): Promise<string | null> {
  const [space] = await db
    .select({ homeCountry: spaces.homeCountry })
    .from(spaces)
    .where(eq(spaces.id, spaceId));
  return space?.homeCountry ?? null;
}

export async function notificationLocale(db: Db, spaceId: string) {
  const [row] = await db
    .select({ locale: users.locale })
    .from(users)
    .innerJoin(spaces, eq(spaces.ownerId, users.id))
    .where(eq(spaces.id, spaceId));
  return row?.locale ?? null;
}

export async function spaceTimeZones(db: Db, ids: string[]) {
  return db
    .select({ spaceId: spaces.id, timezone: users.timezone })
    .from(users)
    .innerJoin(spaces, eq(spaces.ownerId, users.id))
    .where(inArray(spaces.id, ids))
    .orderBy(spaces.id);
}

export async function timeZone(db: Db, spaceId: string): Promise<string | null> {
  const [row] = await spaceTimeZones(db, [spaceId]);
  return row?.timezone ?? null;
}

/** The Base currency of the Space with its exponent: null while unset, or when the caller cannot see the Space. */
export async function baseCurrency(
  db: Db,
  spaceId: string,
): Promise<{ readonly code: string; readonly exponent: number } | null> {
  const [row] = await db
    .select({ code: currencies.code, exponent: currencies.exponent })
    .from(spaces)
    .innerJoin(currencies, eq(currencies.code, spaces.baseCurrency))
    .where(eq(spaces.id, spaceId));
  return row ?? null;
}

export async function spaceOwnerId(db: Db, spaceId: string): Promise<string | null> {
  const [space] = await db
    .select({ ownerId: spaces.ownerId })
    .from(spaces)
    .where(eq(spaces.id, spaceId))
    .limit(1);
  return space?.ownerId ?? null;
}

export async function lockSpaceForNotificationChange(db: Db, spaceId: string) {
  const [space] = await db
    .select({ id: spaces.id })
    .from(spaces)
    .where(eq(spaces.id, spaceId))
    .for("key share");
  return space !== undefined;
}

export async function readNotificationPreferences(db: Db, spaceId: string) {
  const [row] = await db
    .select({
      preferences: sql<unknown>`coalesce(nullif(${spaces.settings} -> 'notifications', 'null'::jsonb), '{}'::jsonb)`,
    })
    .from(spaces)
    .where(eq(spaces.id, spaceId));
  if (row === undefined) return null;
  return notificationPreferences.parse(row.preferences);
}

export async function storedBaseCurrencyCode(
  db: Db,
  spaceId: string,
): Promise<string | null | undefined> {
  const [row] = await db
    .select({ baseCurrency: spaces.baseCurrency })
    .from(spaces)
    .where(eq(spaces.id, spaceId));
  return row?.baseCurrency;
}

export async function currentInboxAddress(
  db: Db,
  spaceId: string,
): Promise<{ readonly inboxSlug: string; readonly rotatedAt: Date | null } | null> {
  const [row] = await db
    .select({ inboxSlug: spaces.inboxSlug, rotatedAt: spaces.inboxSlugRotatedAt })
    .from(spaces)
    .where(eq(spaces.id, spaceId));
  if (!row) return null;
  return {
    inboxSlug: row.inboxSlug,
    rotatedAt: row.rotatedAt === null ? null : new Date(row.rotatedAt),
  };
}

export async function spaceForInboxSlug(db: Db, slug: string) {
  const current = slug.trim();
  if (!/^[0-9a-hjkmnp-tv-z]{10}$/i.test(current)) return null;
  const [space] = await db
    .select({ spaceId: spaces.id, inboxSlug: spaces.inboxSlug })
    .from(spaces)
    .where(eq(spaces.inboxSlug, current.toLowerCase()));
  return space ?? null;
}

const SANKEY_BASIS = z.enum(["accrual", "cash"]);

export async function sankeyBasis(db: Db, spaceId: string) {
  const [row] = await db
    .select({ basis: sql<unknown>`${spaces.settings} ->> 'sankey_basis'` })
    .from(spaces)
    .where(eq(spaces.id, spaceId));
  return SANKEY_BASIS.parse(row?.basis ?? "accrual");
}

export const detectionMode = z.enum(["suggest", "auto", "off"]);
export type DetectionMode = z.infer<typeof detectionMode>;

export async function recurringDetection(db: Db, spaceId: string) {
  const [row] = await db
    .select({
      mode: sql<unknown>`${spaces.settings} #>> '{recurring,detection}'`,
    })
    .from(spaces)
    .where(eq(spaces.id, spaceId));
  return row ? detectionMode.parse(row.mode ?? "suggest") : null;
}
