import { failRuleRun } from "@sumdoor/db/queries/rules";
import { TASK_PAYLOADS } from "@sumdoor/jobs";
import { z } from "zod";

import { afterMutation, recordMutation } from "../../api/after-mutation";
import { asService } from "../../api/roles";
import {
  RULE,
  RULE_APPLY,
  RULE_CREATE,
  RULE_ID,
  RULE_LIST,
  RULE_PREVIEW,
  RULE_PREVIEW_RESULT,
  RULE_REQUEST,
  RULE_UPDATE,
  RULES_RESULT,
} from "../../services/enrichment/rule-contract";
import {
  applyRule,
  createRule,
  deleteRule,
  listRules,
  previewRule,
  run,
  updateRule,
} from "../../services/enrichment/rules";
import { applyRuleChanges } from "../../services/ledger/rule-changes";
import { internalProcedure, publicProcedure, router, spaceProcedure } from "../init";

const applying = publicProcedure
  .use(async ({ ctx, next }) => {
    let failed: { spaceId: string; ruleRunId: string } | undefined;
    try {
      return await next({
        ctx: {
          dispatchFailed: (ids: { spaceId: string; ruleRunId: string }) => {
            failed = ids;
          },
        },
      });
    } finally {
      if (failed) {
        const { spaceId, ruleRunId } = failed;
        await asService(ctx.database, "read write", (db) =>
          failRuleRun(db, spaceId, ruleRunId, "dispatch_failed"),
        );
      }
    }
  })
  .concat(spaceProcedure);

export const rulesRouter = router({
  list: spaceProcedure
    .meta({
      scope: "rules.read",
      rest: { method: "GET", path: "/rules", summary: "List Rules" },
      mcp: {
        tool: "rules_list",
        title: "List Rules",
        description: "Read Rules in evaluation order and optionally a run by runId.",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
    })
    .input(RULE_LIST)
    .output(RULES_RESULT)
    .query(async ({ ctx, input }) =>
      RULES_RESULT.parse(await listRules(ctx.db, ctx.principal.spaceId, input.runId)),
    ),
  create: spaceProcedure
    .meta({
      scope: "rules.write",
      rest: { method: "POST", path: "/rules", summary: "Create a Rule" },
      mcp: {
        tool: "rules_create",
        title: "Create a Rule",
        description: "Save a Rule without changing Transactions.",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
      },
    })
    .input(RULE_CREATE)
    .output(RULE)
    .mutation(async ({ ctx, input }) => {
      const { rule, events } = await createRule(ctx.db, ctx.principal.spaceId, input);
      afterMutation(ctx, events);
      return rule;
    }),
  update: spaceProcedure
    .meta({
      scope: "rules.write",
      rest: { method: "PATCH", path: "/rules/{id}", summary: "Update a Rule" },
      mcp: {
        tool: "rules_update",
        title: "Update a Rule",
        description: "Change the definition, priority or active state of a Rule.",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
      },
    })
    .input(RULE_UPDATE)
    .output(RULE)
    .mutation(async ({ ctx, input }) => {
      const { rule, events } = await updateRule(ctx.db, ctx.principal.spaceId, input);
      afterMutation(ctx, events);
      return rule;
    }),
  delete: spaceProcedure
    .meta({
      scope: "rules.write",
      rest: { method: "DELETE", path: "/rules/{id}", summary: "Delete a Rule" },
      mcp: {
        tool: "rules_delete",
        title: "Delete a Rule",
        description:
          "Remove a Rule from evaluation and keep its run history. Review the effect, then repeat with the confirmToken to delete.",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        confirm: true,
      },
    })
    .input(RULE_ID)
    .output(RULE_ID)
    .mutation(async ({ ctx, input }) => {
      const event = await deleteRule(
        ctx.db,
        ctx.principal.spaceId,
        input.id,
        ctx.confirmation.confirm,
      );
      afterMutation(ctx, [event]);
      return input;
    }),
  preview: spaceProcedure
    .meta({
      scope: "rules.read",
      rest: { method: "POST", path: "/rules/preview", summary: "Preview a Rule" },
      mcp: {
        tool: "rules_preview",
        title: "Preview a Rule",
        description:
          "Supply either ruleId or a draft with draftId. Preview changes and skips for transactionIds or all matches. Use similarToTransactionId with a draft to find candidates without selecting them.",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
    })
    .input(RULE_PREVIEW)
    .output(RULE_PREVIEW_RESULT)
    .query(async ({ ctx, input }) =>
      RULE_PREVIEW_RESULT.parse(await previewRule(ctx.db, ctx.principal.spaceId, input)),
    ),
  applyRule: applying
    .meta({
      scope: "rules.write",
      rest: { method: "POST", path: "/rules/apply", summary: "Apply a previewed Rule" },
      mcp: {
        tool: "rules_apply_rule",
        title: "Apply a Rule",
        description:
          "Apply ruleId or create and apply a draft with exact transactionIds. Supply previewRevision and mutationId, then read the run with rules_list.",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
      },
    })
    .input(RULE_APPLY)
    .output(RULE_REQUEST)
    .mutation(async ({ ctx, input }) => {
      const { spaceId } = ctx.principal;
      const { ruleId, runId, events } = await applyRule(ctx.db, spaceId, input);
      const ids = { spaceId, ruleRunId: runId };
      if (events.length)
        await recordMutation(ctx, events, {
          recorded: true,
          trigger: (hooks) =>
            ctx.triggerAfterCommit(
              "rules.apply",
              ids,
              { idempotencyKey: `rules.apply:${runId}` },
              hooks,
            ),
          onFailure: () => ctx.dispatchFailed(ids),
        });
      else afterMutation(ctx, events);
      return { ruleId, runId };
    }),
  run: internalProcedure
    .input(TASK_PAYLOADS["rules.apply"])
    .output(z.object({ ruleRunId: z.guid(), affectedCount: z.int() }))
    .mutation(({ ctx, input }) => run(ctx.db, input, applyRuleChanges)),
});
