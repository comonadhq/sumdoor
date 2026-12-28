import type { Db } from "@sumdoor/db/queries/db";
import { categories } from "@sumdoor/db/schema";
import { CATEGORY_COLOURS, CATEGORY_FLOW_TYPE_DEFAULTS } from "@sumdoor/db/vocabularies";
import { SOURCE_LOCALE } from "@sumdoor/i18n/locales";
import { createServerTranslator } from "@sumdoor/i18n/runtime";
import type { Read } from "@sumdoor/permissions/read";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";

import type { DoorError } from "../../api/errors";
import { type DatabaseRefusal, databaseRefusalOf } from "../../api/sqlstate";
import { homeCountry } from "../access/read-contracts";
import { referencesCategory } from "../ledger/read-contracts";
import {
  CREATION_DIGEST,
  creationDigest,
  type DomainEvent,
  type JsonObject,
} from "../notifications/events";
import { hasRowActivity } from "../notifications/read-contracts";
import { CATEGORY_COLUMNS, categoryName, type CategoryRow, shownColour } from "./category-row";

const VISIBLE_CHARACTER = /[^\s\p{Cc}\p{Cf}\p{Cs}]/u;
const CONTROL_OR_LONE_SURROGATE = /[\p{Cc}\p{Cs}]/u;

const isStorableName = (name: string) =>
  VISIBLE_CHARACTER.test(name) && !CONTROL_OR_LONE_SURROGATE.test(name);

const NAME = z.string().trim().refine(isStorableName, {
  error: "a name is text with a visible character and no control character",
});
const CATEGORY_ID = z.guid().toLowerCase();
const ICON = z
  .string()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, { error: "an icon is the name of a lucide icon" });
const COLOUR = z.enum(CATEGORY_COLOURS);
const FLOW_TYPE_DEFAULT = z.enum(CATEGORY_FLOW_TYPE_DEFAULTS);

export const CATEGORY = z.object({
  id: z.guid(),
  parentId: z.guid().nullable(),
  slug: z.string(),
  name: z.string(),
  icon: z.string().nullable(),
  colour: COLOUR,
  colourChosen: z.boolean(),
  flowTypeDefault: FLOW_TYPE_DEFAULT.nullable(),
  system: z.boolean(),
  seeded: z.boolean(),
});

export type Category = z.output<typeof CATEGORY>;

export const CATEGORIES_READ = z.discriminatedUnion("state", [
  z.object({ state: z.literal("ready"), data: z.array(CATEGORY) }),
  z.object({ state: z.literal("empty") }),
]) satisfies z.ZodType<Read<Category[]>>;

export const CATEGORY_LIST = z.object({ seeded: z.boolean().optional() }).default({});

export const CATEGORY_ROW = z.object({ id: CATEGORY_ID });

const DETAILS = {
  parentId: CATEGORY_ID.nullable().optional(),
  icon: ICON.nullable().optional(),
  colour: COLOUR.nullable().optional(),
  flowTypeDefault: FLOW_TYPE_DEFAULT.nullable().optional(),
};

export const CATEGORY_CREATE = z.strictObject({ name: NAME, ...DETAILS });

const CATEGORY_CHANGES = z.strictObject({ name: NAME.optional(), ...DETAILS });

type CategoryChanges = z.output<typeof CATEGORY_CHANGES>;

const CHANGE_FIELD = CATEGORY_CHANGES.keyof();

type ChangeField = z.output<typeof CHANGE_FIELD>;

export const CATEGORY_UPDATE = CATEGORY_CHANGES.extend({ id: CATEGORY_ID }).refine(
  (input) => CHANGE_FIELD.options.some((field) => input[field] !== undefined),
  { error: `name at least one of ${CHANGE_FIELD.options.join(", ")}` },
);

const STORED_VALUES = z.strictObject({
  name: z.string(),
  parentId: z.guid().nullable(),
  icon: z.string().nullable(),
  colour: COLOUR.nullable(),
  flowTypeDefault: FLOW_TYPE_DEFAULT.nullable(),
});

const UNDO_OF_CREATE = z.strictObject({
  op: z.literal("category.delete"),
  categoryId: z.guid(),
  afterDigest: CREATION_DIGEST.optional(),
});

const UNDO_OF_UPDATE = z.strictObject({
  op: z.literal("category.update"),
  categoryId: z.guid(),
  before: STORED_VALUES.partial(),
  after: STORED_VALUES.partial(),
});

const UNDO_OF_DELETE = z.strictObject({
  op: z.literal("category.restore"),
  category: STORED_VALUES.extend({ id: z.guid(), slug: z.string() }),
});

const CATEGORY_PAYLOAD = z.object({ categoryId: z.guid() });

export const CATEGORY_CREATED_UNDO = z
  .object({
    undo: UNDO_OF_CREATE,
    payload: CATEGORY_PAYLOAD.extend({ parentId: z.guid().nullable() }),
  })
  .refine(({ undo, payload }) => undo.categoryId === payload.categoryId);

export const CATEGORY_UPDATED_UNDO = z
  .object({
    undo: UNDO_OF_UPDATE,
    payload: CATEGORY_PAYLOAD.extend({ fields: z.array(CHANGE_FIELD).min(1) }),
  })
  .refine(
    ({ undo, payload }) =>
      undo.categoryId === payload.categoryId &&
      CHANGE_FIELD.options.every((field) =>
        payload.fields.includes(field)
          ? undo.before[field] !== undefined &&
            undo.after[field] !== undefined &&
            undo.before[field] !== undo.after[field]
          : undo.before[field] === undefined && undo.after[field] === undefined,
      ),
  );

export const CATEGORY_DELETED_UNDO = z
  .object({
    undo: UNDO_OF_DELETE,
    payload: CATEGORY_PAYLOAD,
  })
  .refine(({ undo, payload }) => undo.category.id === payload.categoryId);

type Refused = { readonly ok: false; readonly refusal: DoorError };

export type CategoryWritten =
  | { readonly ok: true; readonly category: Category; readonly events: readonly DomainEvent[] }
  | Refused;

export type CategoryDeleted =
  { readonly ok: true; readonly effect: string; readonly events: readonly DomainEvent[] } | Refused;

const refused = (refusal: DoorError): Refused => ({ ok: false, refusal });

const NO_ROW = refused({ code: "FORBIDDEN" });
const UNDO_STALE: DoorError = { code: "CONFLICT", reason: "undo_stale" };
const IN_USE: DoorError = { code: "CONFLICT", reason: "category_in_use" };
const NAME_TAKEN: DoorError = { code: "CONFLICT", reason: "category_exists" };
const NO_PARENT: DoorError = {
  code: "BAD_REQUEST",
  reason: "parentId: no Category that this one can go under has this id",
};
const LONG_NAME: DoorError = { code: "BAD_REQUEST", reason: "name: the name is too long" };

const FOREIGN_KEY_VIOLATION = "23503";
const UNIQUE_VIOLATION = "23505";
const CHECK_VIOLATION = "23514";
const PROGRAM_LIMIT_EXCEEDED = "54000";

// Source: 30_categories.sql. private.categories_lineage() raises 23514 with no constraint name.
function refusalOfWrite({ sqlstate, constraint }: DatabaseRefusal): DoorError | null {
  switch (sqlstate) {
    case FOREIGN_KEY_VIOLATION:
      return constraint === "categories_parent_id_fkey" ? NO_PARENT : null;
    case CHECK_VIOLATION:
      return constraint === null ? NO_PARENT : null;
    case UNIQUE_VIOLATION:
      if (constraint === "categories_pkey") return UNDO_STALE;
      return constraint === "categories_space_parent_name_key" ? NAME_TAKEN : null;
    case PROGRAM_LIMIT_EXCEEDED:
      return LONG_NAME;
    default:
      return null;
  }
}

async function refusalIn(
  db: Db,
  write: (savepoint: Db) => Promise<unknown>,
  refusalOf: (refusal: DatabaseRefusal) => DoorError | null,
): Promise<DoorError | null> {
  try {
    await db.transaction(write);
    return null;
  } catch (error) {
    const raised = databaseRefusalOf(error);
    const refusal = raised === null ? null : refusalOf(raised);
    if (refusal === null) throw error;
    return refusal;
  }
}

function categoryOf(row: CategoryRow): Category {
  return {
    id: row.id,
    parentId: row.parentId,
    slug: row.slug,
    name: categoryName(row),
    icon: row.icon,
    colour: shownColour(row),
    colourChosen: row.colour !== null,
    flowTypeDefault: row.flowTypeDefault,
    system: row.system,
    seeded: row.spaceId === null,
  };
}

type TreeRow = CategoryRow & { readonly countryCodes: readonly string[] };

function offeredIn(country: string | null, rows: readonly TreeRow[]): readonly TreeRow[] {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const offered = new Set<TreeRow>();
  const isOffered = ({ spaceId, countryCodes }: TreeRow) =>
    spaceId !== null ||
    countryCodes.length === 0 ||
    (country !== null && countryCodes.includes(country));
  for (const row of rows.filter(isOffered)) {
    let at: TreeRow | undefined = row;
    while (at !== undefined && !offered.has(at)) {
      offered.add(at);
      at = at.parentId === null ? undefined : byId.get(at.parentId);
    }
  }
  return [...offered];
}

function byNameThenId(a: Category, b: Category): number {
  const [left, right] = [a.name.toLowerCase(), b.name.toLowerCase()];
  if (left !== right) return left < right ? -1 : 1;
  return a.id < b.id ? -1 : 1;
}

function parentsFirst(tree: readonly Category[]): Category[] {
  const childrenOf = new Map<string | null, Category[]>();
  for (const category of [...tree].sort(byNameThenId)) {
    const siblings = childrenOf.get(category.parentId) ?? [];
    childrenOf.set(category.parentId, [...siblings, category]);
  }
  const under = (parentId: string | null): Category[] =>
    (childrenOf.get(parentId) ?? []).flatMap((category) => [category, ...under(category.id)]);
  return under(null);
}

const ownRow = (spaceId: string, id: string) =>
  and(eq(categories.id, id), eq(categories.spaceId, spaceId));

const visibleTo = (spaceId: string) =>
  or(isNull(categories.spaceId), eq(categories.spaceId, spaceId));

export async function readCategories(
  db: Db,
  spaceId: string,
  { seeded }: z.output<typeof CATEGORY_LIST>,
): Promise<z.output<typeof CATEGORIES_READ>> {
  const country = await homeCountry(db, spaceId);
  const rows = await db
    .select({ ...CATEGORY_COLUMNS, countryCodes: categories.countryCodes })
    .from(categories)
    .where(visibleTo(spaceId));
  const tree = parentsFirst(offeredIn(country, rows).map(categoryOf));
  const data = seeded === undefined ? tree : tree.filter((row) => row.seeded === seeded);
  return data.length === 0 ? { state: "empty" } : { state: "ready", data };
}

export async function spaceOfCategory(
  db: Db,
  { id }: z.output<typeof CATEGORY_ROW>,
): Promise<string | undefined> {
  const [row] = await db
    .select({ spaceId: categories.spaceId })
    .from(categories)
    .where(eq(categories.id, id));
  return row?.spaceId ?? undefined;
}

type OwnRow = CategoryRow & { readonly name: string };

async function lockCategoryTree(db: Db, spaceId: string): Promise<void> {
  const key = `categories:${spaceId}`;
  await db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
}

async function lockCategory(db: Db, spaceId: string, id: string): Promise<OwnRow | null> {
  await lockCategoryTree(db, spaceId);
  const [row] = await db
    .select(CATEGORY_COLUMNS)
    .from(categories)
    .where(ownRow(spaceId, id))
    .for("update");
  return row === undefined ? null : { ...row, name: categoryName(row) };
}

type StoredValues = z.output<typeof STORED_VALUES>;

async function insertCategory(
  db: Db,
  spaceId: string,
  id: string,
  { slug, ...values }: StoredValues & { readonly slug: string | null },
): Promise<CategoryWritten> {
  await lockCategoryTree(db, spaceId);
  const refusal = await refusalIn(
    db,
    (savepoint) =>
      savepoint.execute(sql`insert into public.categories
        (id, space_id, parent_id, slug, name, icon, colour, flow_type_default)
        values (${id}, ${spaceId}, ${values.parentId}, ${slug}, ${values.name}, ${values.icon},
          ${values.colour}, ${values.flowTypeDefault})`),
    refusalOfWrite,
  );
  if (refusal !== null) return refused(refusal);
  const row = await lockCategory(db, spaceId, id);
  if (row === null) throw new Error(`category ${id}: the row just written cannot be read`);
  return {
    ok: true,
    category: categoryOf(row),
    events: [
      {
        event: "category.created",
        keyParts: [id],
        payload: { categoryId: id, parentId: row.parentId },
        undo: { op: "category.delete", categoryId: id, afterDigest: creationDigest(row) },
      },
    ],
  };
}

export async function createCategory(
  db: Db,
  spaceId: string,
  input: z.output<typeof CATEGORY_CREATE>,
): Promise<CategoryWritten> {
  return insertCategory(db, spaceId, crypto.randomUUID(), {
    name: input.name,
    parentId: input.parentId ?? null,
    icon: input.icon ?? null,
    colour: input.colour ?? null,
    flowTypeDefault: input.flowTypeDefault ?? null,
    slug: null,
  });
}

const differing = (stored: OwnRow, values: CategoryChanges): readonly ChangeField[] =>
  CHANGE_FIELD.options.filter(
    (field) => values[field] !== undefined && values[field] !== stored[field],
  );

const valuesOf = (fields: readonly ChangeField[], source: CategoryChanges): JsonObject =>
  Object.fromEntries(fields.map((field) => [field, source[field] ?? null]));

export async function updateCategory(
  db: Db,
  spaceId: string,
  id: string,
  changes: CategoryChanges,
): Promise<CategoryWritten> {
  const stored = await lockCategory(db, spaceId, id);
  if (stored === null) return NO_ROW;
  const fields = differing(stored, changes);
  if (fields.length === 0) return { ok: true, category: categoryOf(stored), events: [] };
  const refusal = await refusalIn(
    db,
    (savepoint) => savepoint.update(categories).set(changes).where(ownRow(spaceId, id)),
    refusalOfWrite,
  );
  if (refusal !== null) return refused(refusal);
  const written = await lockCategory(db, spaceId, id);
  if (written === null) throw new Error(`category ${id}: the row just written cannot be read`);
  return {
    ok: true,
    category: categoryOf(written),
    events: [
      {
        event: "category.updated",
        keyParts: [id],
        payload: { categoryId: id, fields },
        undo: {
          op: "category.update",
          categoryId: id,
          before: valuesOf(fields, stored),
          after: valuesOf(fields, written),
        },
      },
    ],
  };
}

function deleteEffect(name: string): string {
  const t = createServerTranslator({ locale: SOURCE_LOCALE, namespace: "categories" });
  return t("deleteEffect", { name });
}

export async function deleteCategory(
  db: Db,
  spaceId: string,
  id: string,
): Promise<CategoryDeleted> {
  const stored = await lockCategory(db, spaceId, id);
  if (stored === null) return NO_ROW;
  const refusal = await refusalIn(
    db,
    (savepoint) => savepoint.delete(categories).where(ownRow(spaceId, id)),
    ({ sqlstate }) => (sqlstate === FOREIGN_KEY_VIOLATION ? IN_USE : null),
  );
  if (refusal !== null) return refused(refusal);
  const { slug, name, parentId, icon, colour, flowTypeDefault } = stored;
  return {
    ok: true,
    effect: deleteEffect(name),
    events: [
      {
        event: "category.deleted",
        keyParts: [id],
        payload: { categoryId: id },
        undo: {
          op: "category.restore",
          category: { id, slug, name, parentId, icon, colour, flowTypeDefault },
        },
      },
    ],
  };
}

const STALE_FOR_UNDO: ReadonlySet<DoorError["code"]> = new Set(["FORBIDDEN", "BAD_REQUEST"]);

function asUndo<Written extends { readonly ok: true; readonly events: readonly DomainEvent[] }>(
  written: Written | Refused,
) {
  if (!written.ok) {
    return STALE_FOR_UNDO.has(written.refusal.code) ? refused(UNDO_STALE) : written;
  }
  return { ...written, events: written.events.map((event) => ({ ...event, undo: null })) };
}

export async function undoCategoryCreated(db: Db, spaceId: string, undo: unknown) {
  const { categoryId } = UNDO_OF_CREATE.parse(undo);
  return asUndo(await deleteCategory(db, spaceId, categoryId));
}

export async function undoCategoryUpdated(db: Db, spaceId: string, undo: unknown) {
  const { categoryId, before, after } = UNDO_OF_UPDATE.parse(undo);
  const stored = await lockCategory(db, spaceId, categoryId);
  if (stored === null || differing(stored, after).length > 0) return refused(UNDO_STALE);
  return asUndo(await updateCategory(db, spaceId, categoryId, before));
}

export async function undoCategoryDeleted(db: Db, spaceId: string, undo: unknown) {
  const { id, ...values } = UNDO_OF_DELETE.parse(undo).category;
  return asUndo(await insertCategory(db, spaceId, id, values));
}

const ready = { ok: true, prepared: null } as const;
const stale = refused(UNDO_STALE);

export async function checkCategoryCreated(
  db: Db,
  spaceId: string,
  { undo, payload }: z.output<typeof CATEGORY_CREATED_UNDO>,
) {
  const { categoryId, afterDigest } = undo;
  const stored = await lockCategory(db, spaceId, categoryId);
  if (!stored || stored.parentId !== payload.parentId) return stale;
  if (
    afterDigest === undefined
      ? await hasRowActivity(db, spaceId, categoryId, ["category_updated", "category_deleted"])
      : creationDigest(stored) !== afterDigest
  )
    return stale;
  const [child] = await db
    .select({ id: categories.id })
    .from(categories)
    .where(and(eq(categories.spaceId, spaceId), eq(categories.parentId, categoryId)))
    .limit(1);
  if (child || (await referencesCategory(db, spaceId, categoryId))) return stale;
  return ready;
}

async function canRestore(
  db: Db,
  spaceId: string,
  id: string,
  name: string,
  parentId: string | null,
) {
  if (parentId !== null) {
    const [lineage] = await db.execute(sql`with recursive ancestors as (
      select id, parent_id from public.categories where id = ${parentId} and (space_id = ${spaceId} or space_id is null)
      union
      select c.id, c.parent_id from public.categories c join ancestors a on c.id = a.parent_id
    ) select count(*) > 0 and not bool_or(id = ${id}) as valid from ancestors`);
    if (lineage?.valid !== true) return false;
  }
  const [taken] = await db
    .select({ id: categories.id })
    .from(categories)
    .where(
      and(
        eq(categories.spaceId, spaceId),
        sql`${categories.id} <> ${id}`,
        sql`${categories.parentId} is not distinct from ${parentId}`,
        sql`lower(btrim(${categories.name})) = lower(btrim(${name}))`,
      ),
    )
    .limit(1);
  return !taken;
}

export async function checkCategoryUpdated(
  db: Db,
  spaceId: string,
  { undo }: z.output<typeof CATEGORY_UPDATED_UNDO>,
) {
  const { categoryId, before, after } = undo;
  const row = await lockCategory(db, spaceId, categoryId);
  if (!row || differing(row, after).length > 0) return stale;
  const parentId = before.parentId === undefined ? row.parentId : before.parentId;
  return (await canRestore(db, spaceId, categoryId, before.name ?? row.name, parentId))
    ? ready
    : stale;
}

export async function checkCategoryDeleted(
  db: Db,
  spaceId: string,
  { undo }: z.output<typeof CATEGORY_DELETED_UNDO>,
) {
  const { id, name, parentId } = undo.category;
  await lockCategoryTree(db, spaceId);
  const [existing] = await db
    .select({ id: categories.id })
    .from(categories)
    .where(eq(categories.id, id));
  if (existing || !(await canRestore(db, spaceId, id, name, parentId))) return stale;
  return ready;
}

export function categoryInverse<T extends { ok: true }>(written: T | Refused) {
  return written.ok ? written : stale;
}
