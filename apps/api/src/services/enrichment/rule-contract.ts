import {
  FLOW_TYPES,
  RULE_FAILURE_CODES,
  RULE_RUN_STATUSES,
  TRANSACTION_KINDS,
} from "@sumdoor/db/vocabularies";
import { z } from "zod";

import { RULE_DERIVED } from "../ledger/read-contracts";

function omitUndefined<T extends object>(fields: T) {
  const result = { ...fields };
  for (const key in result) {
    if (result[key] === undefined) delete result[key];
  }
  return result;
}

const id = z.guid().toLowerCase();
const ids = z
  .array(id)
  .min(1)
  .refine((values) => new Set(values).size === values.length);
const name = z.string().trim().min(1);
const currency = z.string().regex(/^[A-Z]{3}$/);
const condition = z.discriminatedUnion("field", [
  z.strictObject({
    field: z.literal("description"),
    op: z.enum(["equals", "prefix", "contains"]),
    value: name,
  }),
  z.strictObject({
    field: z.enum(["accountId", "merchantId", "categoryId", "tagId"]),
    values: ids,
  }),
  z.strictObject({ field: z.literal("currency"), values: z.array(currency).min(1) }),
  z.strictObject({ field: z.literal("kind"), values: z.array(z.enum(TRANSACTION_KINDS)).min(1) }),
  z.strictObject({ field: z.literal("flowType"), values: z.array(z.enum(FLOW_TYPES)).min(1) }),
  z
    .strictObject({
      field: z.literal("amountMinor"),
      currency,
      min: z.int().optional(),
      max: z.int().optional(),
    })
    .overwrite(omitUndefined)
    .refine(({ min, max }) =>
      min === undefined ? max !== undefined : max === undefined || min <= max,
    ),
]);

const changes = z.strictObject({
  categoryId: id.optional(),
  merchantId: id.optional(),
  displayName: name.optional(),
  flowType: z.enum(FLOW_TYPES).optional(),
  addTagIds: ids.optional(),
  removeTagIds: ids.optional(),
});
const actions = changes
  .overwrite(omitUndefined)
  .refine(
    (value) =>
      Object.values(value).some((v) => v !== undefined) &&
      !value.addTagIds?.some((tag) => value.removeTagIds?.includes(tag)) &&
      value.flowType !== "transfer",
  );
const definition = z.strictObject({
  name,
  priority: z.int32(),
  effectiveFrom: z.iso.date(),
  conditions: z.strictObject({ all: z.array(condition).min(1) }),
  actions,
});
export const RULE_CREATE = definition.extend({ active: z.boolean().optional() });
export const RULE_UPDATE = RULE_CREATE.partial()
  .extend({ id })
  .refine((value) =>
    Object.entries(value).some(([key, field]) => key !== "id" && field !== undefined),
  );
export const RULE = definition.extend({ id, active: z.boolean() });
export type SavedRule = z.output<typeof RULE>;
const draft = definition.extend({ draftId: id });
const modes = { ruleId: id.optional(), draft: draft.optional(), transactionIds: ids.optional() };
const oneMode = ({ ruleId, draft }: Pick<z.output<typeof RULE_PREVIEW_BASE>, "ruleId" | "draft">) =>
  (ruleId === undefined) !== (draft === undefined);
const RULE_PREVIEW_BASE = z.strictObject({ ...modes, similarToTransactionId: id.optional() });
export const RULE_PREVIEW = RULE_PREVIEW_BASE.refine(oneMode)
  .refine((input) => !input.similarToTransactionId || !!input.draft)
  .meta({
    oneOf: [
      {
        required: ["ruleId"],
        not: { anyOf: [{ required: ["similarToTransactionId"] }, { required: ["draft"] }] },
      },
      { required: ["draft"], not: { required: ["ruleId"] } },
    ],
  });
export const RULE_APPLY = z
  .strictObject({ ...modes, mutationId: id, previewRevision: z.hash("sha256") })
  .refine(oneMode)
  .refine((input) => !input.draft || input.transactionIds !== undefined)
  .meta({
    oneOf: [
      { required: ["ruleId"], not: { required: ["draft"] } },
      { required: ["draft", "transactionIds"], not: { required: ["ruleId"] } },
    ],
  });
const skipped = z.array(
  z.object({ id, reason: z.enum(["held", "locked", "unchanged", "earlier_rule", "no_match"]) }),
);
const result = {
  previewRevision: z.hash("sha256"),
  changes: z.array(
    z.object({
      id,
      actions: changes,
      derived: RULE_DERIVED.optional(),
      splitFlows: z.array(z.object({ id, flowType: z.enum(FLOW_TYPES) })).optional(),
    }),
  ),
  affectedCount: z.int(),
  skipped,
};
export const RULE_PREVIEW_RESULT = z.union([
  z.object({ ...result, ruleId: id }),
  z.object({ ...result, draftId: id, similarTransactions: z.array(z.object({ id })).optional() }),
]);
export const RULE_REQUEST = z.object({ ruleId: id, runId: id });
export const RULE_ID = z.strictObject({ id });
export const RULE_LIST = z.strictObject({ runId: id.optional() });
export const RULES_RESULT = z.object({
  rules: z.array(RULE),
  run: z
    .object({
      id,
      ruleId: id,
      status: z.enum(RULE_RUN_STATUSES),
      failureCode: z.enum(RULE_FAILURE_CODES).nullable(),
      appliedIds: z.array(id),
      affectedCount: z.int(),
      skipped,
      actionCodes: z.array(z.string()),
    })
    .nullable(),
});
