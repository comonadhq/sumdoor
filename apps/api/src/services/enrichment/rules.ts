import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { evaluateRule, matchesRule, ruleOrder } from "@sumdoor/categories";
import type { Db } from "@sumdoor/db/queries/db";
import {
  failRuleRun,
  findRun,
  lockRuleOrder,
  orderedRules,
  ruleIdExists,
  runWhere,
} from "@sumdoor/db/queries/rules";
import { ruleRuns, rules } from "@sumdoor/db/schema";
import { TRPCError } from "@trpc/server";
import { and, eq, isNull } from "drizzle-orm";
import type { z } from "zod";

import { doorError } from "../../api/errors";
import { type DomainEvent, emit } from "../emission";
import {
  projectRuleChanges,
  ruleCandidates,
  ruleProjectionInputs,
  ruleReferencesExist,
  type RuleWriter,
  similarTransactions,
} from "../ledger/read-contracts";
import { approvedMerchantsByIds } from "../platform/read-contracts";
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

const forbidden = () => doorError({ code: "FORBIDDEN" });
const conflict = (reason: string) => doorError({ code: "CONFLICT", reason });
const digest = (input: unknown) => createHash("sha256").update(JSON.stringify(input)).digest("hex");

function definition(row: typeof rules.$inferSelect) {
  const { id, name, priority, active, effectiveFrom, conditions, actions } = row;
  return RULE.parse({ id, name, priority, active, effectiveFrom, conditions, actions });
}
export async function listRules(db: Db, spaceId: string, runId?: string) {
  const run = runId ? await findRun(db, spaceId, runId) : null;
  if (runId && !run) throw forbidden();
  return { rules: (await orderedRules(db, spaceId)).map(definition), run: run ?? null };
}

async function validate(db: Db, spaceId: string, { conditions, actions }: SavedRule) {
  const refs = (field: string, ...extra: (string | undefined)[]) => [
    ...new Set([
      ...conditions.all.flatMap((condition) =>
        condition.field === field && "values" in condition ? condition.values : [],
      ),
      ...extra.flatMap((id) => id ?? []),
    ]),
  ];
  const merchants = refs("merchantId", actions.merchantId);
  const categories = refs("categoryId", actions.categoryId);
  const tags = refs("tagId", ...(actions.addTagIds ?? []), ...(actions.removeTagIds ?? []));
  const resolved = await categoriesByIds(db, spaceId, categories);
  if (
    resolved.length !== categories.length ||
    (await approvedMerchantsByIds(db, merchants)).length !== merchants.length ||
    !(await ruleReferencesExist(db, spaceId, refs("accountId"), tags))
  )
    throw forbidden();
  return new Map(resolved.map((category) => [category.id, category.flowTypeDefault]));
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
  await lockRuleOrder(db, spaceId);
  const [row] = await db
    .select()
    .from(rules)
    .where(and(eq(rules.spaceId, spaceId), eq(rules.id, input.id), isNull(rules.deletedAt)))
    .for("update");
  if (!row) throw forbidden();
  const previous = definition(row);
  const defined = Object.entries(input).filter(([, value]) => value !== undefined);
  const rule = RULE.parse({ ...previous, ...Object.fromEntries(defined) });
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

async function preview(db: Db, spaceId: string, input: z.output<typeof RULE_PREVIEW>) {
  const ordered = (await orderedRules(db, spaceId)).map(definition);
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
