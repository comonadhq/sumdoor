import { z } from "zod";

const REFUSED = z.object({
  data: z.object({
    code: z.string(),
    reason: z.string().optional(),
    requestId: z.string().optional(),
  }),
});

export function refusalOf(error: unknown): z.output<typeof REFUSED>["data"] | null {
  const parsed = REFUSED.safeParse(error);
  return parsed.success ? parsed.data.data : null;
}

export function isNoSuchAccount(error: unknown): boolean {
  const code = refusalOf(error)?.code;
  return code === "FORBIDDEN" || code === "BAD_REQUEST";
}
