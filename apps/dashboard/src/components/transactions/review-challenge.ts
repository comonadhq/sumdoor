"use server";

import { z } from "zod";

import { serverClient } from "../../trpc/server";

const request = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("merge"), candidateId: z.guid(), choice: z.guid() }),
  z.strictObject({
    kind: z.literal("selection"),
    selection: z
      .array(z.strictObject({ candidateId: z.guid(), choice: z.guid(), version: z.hash("sha256") }))
      .min(1),
  }),
  z.strictObject({ kind: z.literal("undo"), id: z.guid() }),
]);
const challenge = z.object({
  data: z.object({
    code: z.literal("CONFIRM_REQUIRED"),
    reason: z.string(),
    confirmToken: z.string(),
  }),
});

export async function reviewChallenge(raw: z.input<typeof request>) {
  const input = request.parse(raw);
  try {
    if (input.kind === "merge")
      await serverClient.duplicates.merge.mutate({
        candidateId: input.candidateId,
        choice: input.choice,
      });
    else if (input.kind === "selection")
      await serverClient.duplicates.merge.mutate({ selection: input.selection });
    else await serverClient.activities.undo.mutate({ id: input.id });
  } catch (error) {
    return challenge.safeParse(error).data?.data ?? null;
  }
  throw new Error("Expected a confirmation challenge");
}
