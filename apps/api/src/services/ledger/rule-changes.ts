import { isDeepStrictEqual } from "node:util";

import { type RuleChange, ruleChangesFor, type RuleSkip } from "@sumdoor/categories";
import type { Db } from "@sumdoor/db/queries/db";
import { replaceTransactionSplits } from "@sumdoor/db/queries/splits";
import { addTransactionTags, removeTransactionTags } from "@sumdoor/db/queries/tags";
import {
  lockVisibleTransactionsByIds,
  ruleTransactionRows,
  TRANSACTION_FX_SNAPSHOT_COLUMNS,
  type UpdateTransactionNonFingerprintPatch,
  updateTransactions,
} from "@sumdoor/db/queries/transactions";
import {
  FLOW_TYPES,
  TRANSACTION_KINDS,
  TRANSACTION_MERCHANT_SOURCES,
} from "@sumdoor/db/vocabularies";
import { USER_CONFIDENCE } from "@sumdoor/merchants";
import { z } from "zod";

import { categoriesByIds } from "../enrichment/read-contracts";
import { UNDO_STALE } from "./accounts";
import { storedSnapshot } from "./fx";
import { type ProjectedChange, projectRuleChanges } from "./rule-projection";
import { RULE_SNAPSHOT } from "./rule-result";

const fields = z.strictObject({
  kind: z.enum(TRANSACTION_KINDS).optional(),
  snapshot: RULE_SNAPSHOT.optional(),
  splitFlows: z
    .array(z.object({ id: z.guid(), flowType: z.enum(FLOW_TYPES).nullable() }))
    .optional(),
  displayName: z.string().nullable().optional(),
  categoryId: z.guid().nullable().optional(),
  flowType: z.enum(FLOW_TYPES).optional(),
  merchantId: z.guid().nullable().optional(),
  merchantSource: z.enum(TRANSACTION_MERCHANT_SOURCES).nullable().optional(),
  merchantConfidence: z.int().nullable().optional(),
  tagIds: z.array(z.guid()).optional(),
});
const inverse = z.strictObject({ id: z.guid(), before: fields, after: fields });
const undo = z.object({ rows: z.array(inverse).min(1) });
type Values = z.output<typeof fields>;
type Row = Awaited<ReturnType<typeof ruleTransactionRows>>[number];

function selected(row: Row, shape: Values): Values {
  const { splitFlows, snapshot, ...columns } = shape;
  const selected = fields.parse(
    Object.fromEntries(Object.keys(columns).map((key) => [key, Reflect.get(row, key)])),
  );
  if (snapshot) selected.snapshot = storedSnapshot(row);
  if (splitFlows)
    selected.splitFlows = row.splits
      .filter((part) => splitFlows.some((other) => other.id === part.id))
      .map(({ id, flowType }) => ({ id, flowType }));
  return selected;
}
async function lockedRows(db: Db, spaceId: string, ids: string[]) {
  const [first, ...rest] = ids;
  if (!first) return [];
  const locked = await lockVisibleTransactionsByIds(db, spaceId, [first, ...rest]);
  if (!locked.ok) return [];
  return ruleTransactionRows(db, spaceId, { ids });
}

async function write(db: Db, spaceId: string, row: Row, values: Values) {
  const { tagIds, splitFlows, snapshot, ...columns } = values;
  const patch: UpdateTransactionNonFingerprintPatch = Object.fromEntries(
    Object.entries(columns).filter(([, value]) => value !== undefined),
  );
  if (splitFlows) {
    const replacements = row.splits.map((part) => {
      const update = splitFlows.find((changed) => changed.id === part.id);
      return update ? { ...part, flowType: update.flowType } : part;
    });
    if (!(await replaceTransactionSplits(db, spaceId, row.id, replacements)))
      throw new Error("Missing Rule Split");
  }
  if (snapshot || Object.keys(patch).length) {
    const saved = await updateTransactions(db, spaceId, {
      ids: [row.id],
      actor: "system",
      patch: snapshot ? { ...patch, ...snapshot } : patch,
    });
    if (!saved.ok) throw new Error("Rule target unavailable");
  }
  if (tagIds) {
    const add = tagIds.filter((id) => !row.tagIds.includes(id));
    const remove = row.tagIds.filter((id) => !tagIds.includes(id));
    if (add.length && !(await addTransactionTags(db, spaceId, [row.id], add)).ok)
      throw new Error("Rule Tag unavailable");
    if (remove.length && !(await removeTransactionTags(db, spaceId, [row.id], remove)).ok)
      throw new Error("Rule Tag unavailable");
  }
}

export async function applyRuleChanges(
  db: Db,
  spaceId: string,
  { changes, runId }: { runId: string; changes: readonly ProjectedChange[] },
) {
  const ids = changes.map((change) => change.id);
  const rows = await lockedRows(db, spaceId, ids);
  if (rows.length !== ids.length) throw new Error("Missing Rule target");
  const byId = new Map(changes.map((change) => [change.id, change.actions]));
  const categoryIds = new Set([
    ...changes.flatMap(({ actions }) => actions.categoryId ?? []),
    ...rows.flatMap((row) => row.splits.flatMap((part) => part.categoryId ?? [])),
  ]);
  const categories = await categoriesByIds(db, spaceId, [...categoryIds]);
  const defaults = new Map(categories.map((category) => [category.id, category.flowTypeDefault]));
  const applied: z.output<typeof inverse>[] = [];
  const skipped: RuleSkip[] = [];
  const eligible: RuleChange[] = [];
  for (const row of rows) {
    const requested = byId.get(row.id);
    if (!requested) throw new Error("Missing Rule action");
    const change = ruleChangesFor(row, requested, defaults);
    if ("reason" in change) {
      skipped.push(change);
      continue;
    }
    eligible.push(change);
  }
  const projected = await projectRuleChanges(db, spaceId, rows, eligible, defaults);
  const expectedChanges = new Map(changes.map((change) => [change.id, change]));
  const rowById = new Map(rows.map((row) => [row.id, row]));
  for (const { id, actions, splitFlows, derived } of projected) {
    const row = rowById.get(id);
    if (!row) throw new Error("Missing Rule target");
    if (!isDeepStrictEqual(derived, expectedChanges.get(id)?.derived)) {
      skipped.push({ id, reason: "no_match" });
      continue;
    }
    const { addTagIds, removeTagIds, merchantId, ...patch } = actions;
    const after: Values = { ...patch };
    if (derived) {
      if (derived.kind !== row.kind) after.kind = derived.kind;
      if (!isDeepStrictEqual(derived.snapshot, storedSnapshot(row)))
        after.snapshot = derived.snapshot;
    }
    if (splitFlows) after.splitFlows = splitFlows;
    if (merchantId)
      Object.assign(after, {
        merchantId,
        merchantSource: "user",
        merchantConfidence: USER_CONFIDENCE,
      });
    if (addTagIds || removeTagIds)
      after.tagIds = [
        ...row.tagIds.filter((tag) => !removeTagIds?.includes(tag)),
        ...(addTagIds ?? []),
      ].sort();
    await write(db, spaceId, row, after);
    applied.push({ id, before: selected(row, after), after });
  }
  const appliedIds = applied.map(({ id }) => id);
  const saved = await lockedRows(db, spaceId, appliedIds);
  if (saved.length !== applied.length) throw new Error("Missing Rule write");
  for (const [i, row] of saved.entries()) {
    const expected = applied[i];
    if (
      !expected ||
      expected.id !== row.id ||
      !isDeepStrictEqual(expected.after, selected(row, expected.after))
    )
      throw new Error("Rule write conflict");
  }
  return { runId, appliedIds, skipped, undo: applied.length ? { rows: applied } : null };
}

export async function checkRuleChanges(db: Db, spaceId: string, data: unknown) {
  const parsed = undo.safeParse(data);
  if (!parsed.success) return UNDO_STALE;
  const { rows } = parsed.data;
  const current = await lockedRows(
    db,
    spaceId,
    rows.map((row) => row.id),
  );
  if (current.length !== rows.length) return UNDO_STALE;
  const prepared = [];
  for (const [index, row] of current.entries()) {
    const change = rows[index];
    if (
      !change ||
      row.id !== change.id ||
      row.status !== "posted" ||
      !isDeepStrictEqual(selected(row, change.after), change.after)
    )
      return UNDO_STALE;
    const keys = Object.keys(change.after).map((key) =>
      key.replace(/[A-Z]/g, (c) => "_" + c.toLowerCase()),
    );
    if (
      row.lockedFields.some(
        (key) => keys.includes(key) || (key === "tags" && change.after.tagIds),
      ) ||
      ((change.after.flowType || change.after.splitFlows) &&
        (row.flowTypeOverride !== null ||
          row.lockedFields.includes("flow_type") ||
          row.lockedFields.includes("flow_type_override"))) ||
      (change.after.snapshot &&
        TRANSACTION_FX_SNAPSHOT_COLUMNS.some((key) => row.lockedFields.includes(key))) ||
      (change.after.splitFlows && row.splitsStale)
    )
      return UNDO_STALE;
    prepared.push({ row, before: change.before });
  }
  return { ok: true as const, prepared };
}
export async function restoreRuleChanges(
  db: Db,
  spaceId: string,
  prepared: readonly { row: Row; before: Values }[],
) {
  for (const { row, before } of prepared) await write(db, spaceId, row, before);
}
