import { isDeepStrictEqual } from "node:util";

import { type RuleChange, ruleChangesFor, type RuleSkip } from "@sumdoor/categories";
import type { Db } from "@sumdoor/db/queries/db";
import { holdSpaceBaseCurrency } from "@sumdoor/db/queries/space_base_currency";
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

import { categoriesByIds, merchantDisplayNames } from "../enrichment/read-contracts";
import { confirmedMemberships } from "../recurring/read-contracts";
import { UNDO_STALE } from "./accounts";
import { derivedFlow } from "./classification";
import { storedSnapshot } from "./fx";
import {
  type ProjectedChange,
  projectRuleChanges,
  ruleCredits,
  ruleProjectionInputs,
} from "./rule-projection";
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
const inverse = z.strictObject({
  id: z.guid(),
  before: fields,
  after: fields,
  displayNameLocked: z.literal(true).optional(),
});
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
  {
    changes,
    ruleActions,
    runId,
    versions,
  }: {
    runId: string;
    changes: readonly ProjectedChange[];
    ruleActions?: RuleChange["actions"];
    versions?: readonly Row[];
  },
) {
  const ids = (versions ?? changes).map((row) => row.id).sort();
  const stale = () => ({
    runId,
    appliedIds: [],
    undo: null,
    skipped: ids.map((id) => ({ id, reason: "no_match" as const })),
  });
  if (changes.some((change) => change.actions.merchantId)) await holdSpaceBaseCurrency(db, spaceId);
  const rows = await lockedRows(db, spaceId, ids);
  if (versions && !isDeepStrictEqual(versions, rows)) return stale();
  if (rows.length !== ids.length) throw new Error("Missing Rule target");
  const expectedChanges = new Map(changes.map((change) => [change.id, change]));
  const categoryIds = new Set([
    ...changes.flatMap(({ actions }) => actions.categoryId ?? []),
    ...rows.flatMap((row) => row.categoryId ?? []),
    ...rows.flatMap((row) => row.splits.flatMap((part) => part.categoryId ?? [])),
  ]);
  const categories = await categoriesByIds(db, spaceId, [...categoryIds]);
  const defaults = new Map(categories.map((category) => [category.id, category.flowTypeDefault]));
  const applied: z.output<typeof inverse>[] = [];
  const skipped: RuleSkip[] = [];
  const eligible: RuleChange[] = [];
  const memberships = await confirmedMemberships(db, spaceId, ids);
  for (const row of rows) {
    const requested = expectedChanges.get(row.id);
    if (!requested) continue;
    const actions = { ...requested.actions };
    if (requested.derived) delete actions.flowType;
    else if ((actions.categoryId || actions.merchantId) && ruleActions)
      actions.flowType = ruleActions.flowType;
    if (!Object.keys(actions).length) continue;
    const change = ruleChangesFor(row, actions, defaults, memberships.get(row.id));
    if ("reason" in change) {
      skipped.push(change);
      continue;
    }
    eligible.push(change);
  }
  const inputs = await ruleProjectionInputs(db, spaceId, rows, eligible, memberships);
  if (versions && inputs.dependencies.length) return stale();
  const projected = await projectRuleChanges(db, spaceId, inputs, eligible, defaults);
  if (versions && !isDeepStrictEqual(projected, changes)) return stale();
  const rowById = new Map(rows.map((row) => [row.id, row]));
  for (const { id, derived } of projected) {
    const row = rowById.get(id);
    if (
      !row ||
      row.status !== "posted" ||
      !isDeepStrictEqual(derived, expectedChanges.get(id)?.derived)
    )
      return stale();
  }
  for (const { id, actions, splitFlows, derived } of projected) {
    const row = rowById.get(id);
    if (!row) throw new Error("Missing Rule target");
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
    applied.push({
      id,
      before: selected(row, after),
      after,
      ...(merchantId && row.lockedFields.includes("display_name")
        ? { displayNameLocked: true }
        : {}),
    });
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

function undoCredits(
  db: Db,
  spaceId: string,
  rows: readonly Row[],
  before: ReadonlyMap<string, Values>,
) {
  const merchants = new Map<string, string | null>();
  for (const row of rows) {
    const saved = before.get(row.id);
    if (saved?.merchantId !== undefined) merchants.set(row.id, saved.merchantId);
    else if (saved?.snapshot || saved?.kind) merchants.set(row.id, row.merchantId);
  }
  return ruleCredits(db, spaceId, rows, merchants);
}

function splitFlowsMatchUndo(
  projected: ProjectedChange["splitFlows"],
  saved: Values["splitFlows"],
  restoreStandardFlow: boolean,
) {
  if (!restoreStandardFlow || !saved) return isDeepStrictEqual(projected, saved);
  return (
    projected?.length === saved.length &&
    saved.every((part, index) => part.id === projected[index]?.id && part.flowType !== "transfer")
  );
}

async function refundsMatchUndo(
  db: Db,
  spaceId: string,
  locked: readonly Row[],
  before: ReadonlyMap<string, Values>,
) {
  const credits = await undoCredits(db, spaceId, locked, before);
  const ids = new Set(locked.map((row) => row.id));
  if (credits.dependent.some((row) => !ids.has(row.id))) return false;
  const versions = locked.map((row) => {
    const saved = before.get(row.id);
    return saved?.categoryId === undefined ? row : { ...row, categoryId: saved.categoryId };
  });
  const categories = await categoriesByIds(
    db,
    spaceId,
    versions.flatMap((row) => [
      ...(row.categoryId ? [row.categoryId] : []),
      ...row.splits.flatMap((part) => part.categoryId ?? []),
    ]),
  );
  const defaults = new Map(categories.map((category) => [category.id, category.flowTypeDefault]));
  const memberships = await confirmedMemberships(db, spaceId, [...ids]);
  const changes = await projectRuleChanges(
    db,
    spaceId,
    { ...credits, versions, memberships },
    [],
    defaults,
  );
  const projected = new Map(changes.map((change) => [change.id, change]));
  for (const row of locked) {
    const saved = before.get(row.id);
    const change = projected.get(row.id);
    if (!saved) {
      if (change) return false;
      continue;
    }
    if (!change && !saved.kind && !saved.snapshot && row.kind !== "refund") continue;
    if ((change?.derived?.kind ?? row.kind) !== (saved.kind ?? row.kind)) return false;
    const restoreStandardFlow =
      saved.kind === "standard" && (saved.flowType ?? row.flowType) !== "transfer";
    if (
      (!restoreStandardFlow &&
        (change?.actions.flowType ?? row.flowType) !== (saved.flowType ?? row.flowType)) ||
      !isDeepStrictEqual(
        change?.derived?.snapshot ?? storedSnapshot(row),
        saved.snapshot ?? storedSnapshot(row),
      ) ||
      !splitFlowsMatchUndo(change?.splitFlows, saved.splitFlows, restoreStandardFlow)
    )
      return false;
  }
  return true;
}

export async function checkRuleChanges(
  db: Db,
  spaceId: string,
  data: unknown,
  winners: ReadonlyMap<string, string> = new Map(),
) {
  const parsed = undo.safeParse(data);
  if (!parsed.success) return UNDO_STALE;
  const { rows } = parsed.data;
  const checkRefunds = rows.some(({ after }) => after.snapshot || after.merchantId !== undefined);
  const names = await merchantDisplayNames(db, spaceId, [...winners.values()]);
  const before = new Map<string, Values>();
  for (const change of rows) {
    const original = change.before.merchantId;
    const winner = original && winners.get(original);
    before.set(change.id, winner ? { ...change.before, merchantId: winner } : change.before);
  }
  const ids = new Set(before.keys());
  if (checkRefunds) {
    await holdSpaceBaseCurrency(db, spaceId);
    const targets = await ruleTransactionRows(db, spaceId, { ids: [...ids] });
    const credits = await undoCredits(db, spaceId, targets, before);
    for (const id of credits.creditIds) ids.add(id);
  }
  const locked = await lockedRows(db, spaceId, [...ids].sort());
  if (locked.length !== ids.size) return UNDO_STALE;
  const current = locked.filter((row) => before.has(row.id));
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
    const flowProtected =
      row.flowTypeOverride !== null ||
      row.lockedFields.includes("flow_type") ||
      row.lockedFields.includes("flow_type_override");
    if (change.after.kind === "refund" && !flowProtected) {
      const refundFlow = derivedFlow(row, null);
      if (
        row.flowType !== refundFlow ||
        (!row.splitsStale && row.splits.some((part) => part.flowType !== refundFlow))
      )
        return UNDO_STALE;
    }
    if (
      row.lockedFields.some(
        (key) => keys.includes(key) || (key === "tags" && change.after.tagIds),
      ) ||
      ((change.after.flowType || change.after.splitFlows) && flowProtected) ||
      (change.after.snapshot &&
        TRANSACTION_FX_SNAPSHOT_COLUMNS.some((key) => row.lockedFields.includes(key))) ||
      (change.after.splitFlows && row.splitsStale)
    )
      return UNDO_STALE;
    const restore = before.get(row.id);
    if (!restore) return UNDO_STALE;
    if (
      restore.merchantId &&
      restore.merchantId !== change.before.merchantId &&
      !change.displayNameLocked &&
      !row.lockedFields.includes("display_name")
    ) {
      const name = names.get(restore.merchantId);
      if (name === undefined) return UNDO_STALE;
      restore.displayName = name;
    }
    prepared.push({ row, before: restore });
  }
  if (checkRefunds && !(await refundsMatchUndo(db, spaceId, locked, before))) return UNDO_STALE;
  return { ok: true as const, prepared };
}
export async function restoreRuleChanges(
  db: Db,
  spaceId: string,
  prepared: readonly { row: Row; before: Values }[],
) {
  const changed: string[] = [];
  for (const { row, before } of prepared) {
    await write(db, spaceId, row, before);
    if (before.merchantId !== undefined && before.merchantId !== row.merchantId)
      changed.push(row.id);
  }
  return changed;
}
