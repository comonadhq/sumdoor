import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { evaluateRule, matchesRule, ruleOrder } from "@sumdoor/categories";
import type { Db } from "@sumdoor/db/queries/db";
import {
  failRuleRun,
  findRun,
  lockRule,
  lockRuleOrder,
  markRuleDeleted,
  orderedRules,
  ruleIdExists,
  runWhere,
} from "@sumdoor/db/queries/rules";
import { ruleRuns, rules } from "@sumdoor/db/schema";
import { createServerTranslator, SOURCE_LOCALE } from "@sumdoor/i18n";
import { TRPCError } from "@trpc/server";
import { and, eq } from "drizzle-orm";
import type { z } from "zod";

import { doorError } from "../../api/errors";
import { type DomainEvent, emit } from "../emission";
import {
  projectRuleChanges,
  ruleCandidates,
  ruleProjectionInputs,
  type RuleWriter,
  similarTransactions,
} from "../ledger/read-contracts";
import { mergedMerchantWinners } from "../notifications/read-contracts";
import { appliedEvent, ruleEnvelope } from "./jobs/apply";
import { categoriesByIds } from "./read-contracts";
import {
  RULE,
  type RULE_APPLY,
  type RULE_CREATE,
  type RULE_PREVIEW,
  type RULE_UPDATE,
  type SavedRule,
} from "./rule-contract";
import { ruleReferences } from "./rule-references";

const forbidden = () => doorError({ code: "FORBIDDEN" });
const conflict = (reason: string) => doorError({ code: "CONFLICT", reason });
const digest = (input: unknown) => createHash("sha256").update(JSON.stringify(input)).digest("hex");

function definition(row: typeof rules.$inferSelect) {
  const { id, name, priority, active, effectiveFrom, conditions, actions } = row;
  return RULE.parse({ id, name, priority, active, effectiveFrom, conditions, actions });
}

async function resolveMerchants(db: Db, spaceId: string, saved: SavedRule[]) {
  const ids = new Set<string>();
  for (const { conditions, actions } of saved) {
    if (actions.merchantId) ids.add(actions.merchantId);
    for (const condition of conditions.all) {
      if (condition.field !== "merchantId") continue;
      for (const id of condition.values) ids.add(id);
    }
  }
  const winners = await mergedMerchantWinners(db, spaceId, [...ids]);
  if (!winners.size) return saved;
  const resolve = (id: string) => winners.get(id) ?? id;
  return saved.map(({ conditions, actions, ...rule }) => {
    const all = conditions.all.map((condition) =>
      condition.field === "merchantId"
        ? { ...condition, values: [...new Set(condition.values.map(resolve))] }
        : condition,
    );
    return RULE.parse({
      ...rule,
      conditions: { all },
      actions: actions.merchantId
        ? { ...actions, merchantId: resolve(actions.merchantId) }
        : actions,
    });
  });
}

async function currentRules(db: Db, spaceId: string) {
  return resolveMerchants(db, spaceId, (await orderedRules(db, spaceId)).map(definition));
}

export async function listRules(db: Db, spaceId: string, runId?: string) {
  const run = runId ? await findRun(db, spaceId, runId) : null;
  if (runId && !run) throw forbidden();
  return { rules: await currentRules(db, spaceId), run: run ?? null };
}

async function validate(db: Db, spaceId: string, rule: SavedRule) {
  const defaults = await ruleReferences(db, spaceId, rule);
  if (!defaults) throw forbidden();
  return defaults;
}

async function insert(db: Db, spaceId: string, rule: SavedRule) {
  const [created] = await db
    .insert(rules)
    .values({ ...rule, spaceId })
    .onConflictDoNothing()
    .returning({ id: rules.id });
  if (!created) throw conflict("draft_exists");
  return {
    event: "rule.created",
    keyParts: [rule.id],
    payload: { ruleId: rule.id },
    undo: null,
  } satisfies DomainEvent;
}
export async function createRule(db: Db, spaceId: string, input: z.output<typeof RULE_CREATE>) {
  await lockRuleOrder(db, spaceId);
  const rule = RULE.parse({ ...input, id: crypto.randomUUID(), active: input.active ?? true });
  await validate(db, spaceId, rule);
  return { rule, events: [await insert(db, spaceId, rule)] };
}
export async function updateRule(db: Db, spaceId: string, input: z.output<typeof RULE_UPDATE>) {
  const row = await lockRule(db, spaceId, input.id);
  if (!row || row.deletedAt !== null) throw forbidden();
  const previous = definition(row);
  const defined = Object.entries(input).filter(([, value]) => value !== undefined);
  const [rule] = await resolveMerchants(db, spaceId, [
    RULE.parse({ ...previous, ...Object.fromEntries(defined) }),
  ]);
  if (!rule) throw forbidden();
  const { id, ...patch } = rule;
  const fields = Object.keys(patch).filter(
    (key) => !isDeepStrictEqual(Reflect.get(previous, key), Reflect.get(patch, key)),
  );
  if (rule.active || fields.includes("conditions") || fields.includes("actions"))
    await validate(db, spaceId, rule);
  if (!fields.length) throw conflict("unchanged");
  await db
    .update(rules)
    .set(patch)
    .where(and(eq(rules.spaceId, spaceId), eq(rules.id, id)));
  const event: DomainEvent = {
    event: "rule.updated",
    keyParts: [id],
    payload: { ruleId: id, fields },
    undo: null,
  };
  return { rule, events: [event] };
}

export async function deleteRule(
  db: Db,
  spaceId: string,
  id: string,
  confirm: (effect: string, revision: string) => void,
): Promise<DomainEvent> {
  const row = await lockRule(db, spaceId, id);
  if (!row || row.deletedAt !== null) throw forbidden();
  const t = createServerTranslator({ locale: SOURCE_LOCALE, namespace: "rules" });
  confirm(t("deleteEffect", { name: row.name }), row.updatedAt);
  const deletion = await markRuleDeleted(db, spaceId, id);
  if (!deletion?.deletedAt) throw forbidden();
  return { event: "rule.deleted", keyParts: [id], payload: { ruleId: id }, undo: deletion };
}

async function preview(db: Db, spaceId: string, input: z.output<typeof RULE_PREVIEW>) {
  const ordered = await currentRules(db, spaceId);
  const { draft, transactionIds } = input;
  let requested = ordered.find((rule) => rule.id === input.ruleId);
  if (draft) {
    const { draftId, ...props } = draft;
    if (await ruleIdExists(db, spaceId, draftId)) throw conflict("draft_exists");
    requested = RULE.parse({ ...props, id: draftId, active: true });
    ordered.push(requested);
    ordered.sort(ruleOrder);
  }
  if (!requested) throw forbidden();
  if (!requested.active) throw conflict("inactive_rule");
  const defaults = await validate(db, spaceId, requested);
  const candidates = await ruleCandidates(db, spaceId, {
    effectiveFrom: requested.effectiveFrom,
    ids: transactionIds,
  });
  if (transactionIds && transactionIds.length !== candidates.length) throw forbidden();
  const targets = transactionIds
    ? candidates
    : candidates.filter((row) => matchesRule(requested, row));
  async function addSplitDefaults(rows: typeof targets) {
    const ids = rows.flatMap((row) => row.splits.flatMap((part) => part.categoryId ?? []));
    for (const category of await categoriesByIds(db, spaceId, ids))
      defaults.set(category.id, category.flowTypeDefault);
  }
  await addSplitDefaults(targets);
  const matches = evaluateRule(requested, ordered, targets, defaults);
  const inputs = await ruleProjectionInputs(db, spaceId, targets, matches.changes);
  const { versions, dependencies } = inputs;
  await addSplitDefaults(dependencies);
  const changes = await projectRuleChanges(db, spaceId, inputs, matches.changes, defaults);
  const changed = new Set(changes.map((change) => change.id));
  if (versions.some((row) => changed.has(row.id) && row.status !== "posted"))
    throw conflict("held_credit");
  const evaluated = {
    changes,
    affectedCount: changes.length,
    skipped: matches.skipped.filter((skip) => !changed.has(skip.id)),
  };
  const previewRevision = digest([
    spaceId,
    requested.id,
    ordered,
    targets,
    evaluated,
    ...dependencies,
  ]);
  return {
    versions,
    requested,
    targets: targets.map((row) => row.id),
    result: { ...evaluated, previewRevision },
  };
}
export async function previewRule(db: Db, spaceId: string, input: z.output<typeof RULE_PREVIEW>) {
  const { requested, result } = await preview(db, spaceId, input);
  if (!input.draft) return { ...result, ruleId: requested.id };
  const draft = { ...result, draftId: requested.id };
  if (!input.similarToTransactionId) return draft;
  const similar = await similarTransactions(db, spaceId, {
    transactionId: input.similarToTransactionId,
  });
  if (!similar) throw forbidden();
  return { ...draft, similarTransactions: similar };
}
export async function applyRule(db: Db, spaceId: string, input: z.output<typeof RULE_APPLY>) {
  await lockRuleOrder(db, spaceId);
  const { mutationId, previewRevision } = input;
  const requestHash = digest({
    ...input,
    transactionIds: input.transactionIds && [...input.transactionIds].sort(),
  });
  const [prior] = await db
    .select()
    .from(ruleRuns)
    .where(and(eq(ruleRuns.spaceId, spaceId), eq(ruleRuns.mutationId, mutationId)));
  const events: DomainEvent[] = [];
  if (prior) {
    if (prior.requestHash !== requestHash) throw conflict("mutation_reused");
    return { ruleId: prior.ruleId, runId: prior.id, events };
  }
  const { requested, targets, result } = await preview(db, spaceId, input);
  if (result.previewRevision !== previewRevision) throw conflict("stale_preview");
  const ruleId = requested.id;
  if (input.draft) events.push(await insert(db, spaceId, requested));
  const runId = crypto.randomUUID();
  await db.insert(ruleRuns).values({
    id: runId,
    spaceId,
    ruleId,
    mutationId,
    requestHash,
    previewRevision,
    targetIds: targets,
    status: "pending",
  });
  events.push({
    event: "rule.apply_requested",
    keyParts: [runId],
    payload: { ruleId, ruleRunId: runId },
    undo: null,
  });
  return { ruleId, runId, events };
}
export async function run(
  db: Db,
  { spaceId, ruleRunId }: { spaceId: string; ruleRunId: string },
  writer: RuleWriter,
) {
  await lockRuleOrder(db, spaceId);
  const current = await findRun(db, spaceId, ruleRunId, true);
  if (!current || current.status !== "running") throw forbidden();
  const checked = await db
    .transaction(async (tx) => {
      const { requested, result, versions } = await preview(tx, spaceId, {
        ruleId: current.ruleId,
        transactionIds: current.targetIds,
      });
      if (result.previewRevision !== current.previewRevision) throw conflict("stale_preview");
      const written = await writer(tx, spaceId, {
        runId: ruleRunId,
        changes: result.changes,
        ruleActions: requested.actions,
        versions,
      });
      if (
        written.skipped.length ||
        !isDeepStrictEqual(
          written.appliedIds,
          result.changes.map((change) => change.id),
        )
      )
        throw conflict("stale_preview");
      return { result, ...written };
    })
    .catch((error: unknown) => {
      if (error instanceof TRPCError && (error.code === "FORBIDDEN" || error.code === "CONFLICT"))
        return null;
      throw error;
    });
  if (!checked) {
    await failRuleRun(db, spaceId, ruleRunId, "stale_preview");
    return { ruleRunId, affectedCount: 0 };
  }
  const { result, undo, appliedIds } = checked;
  const actionCodes = [...new Set(result.changes.flatMap((change) => Object.keys(change.actions)))];
  const [completed] = await db
    .update(ruleRuns)
    .set({
      status: "completed",
      appliedIds,
      undo,
      actionCodes,
      affectedCount: appliedIds.length,
      skipped: result.skipped,
    })
    .where(runWhere(spaceId, ruleRunId))
    .returning();
  if (!completed) throw forbidden();
  await emit(db, ruleEnvelope(completed), [appliedEvent(completed)], () => {});
  return { ruleRunId, affectedCount: completed.affectedCount };
}
