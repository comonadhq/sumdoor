import { z } from "zod";

const REFUSED = z.object({
  data: z.object({ code: z.string(), reason: z.string().optional() }),
});

export function refusalOf(
  error: unknown,
): { readonly code: string; readonly reason?: string } | null {
  const parsed = REFUSED.safeParse(error);
  return parsed.success ? parsed.data.data : null;
}

export function isNoSuchAccount(error: unknown): boolean {
  const code = refusalOf(error)?.code;
  return code === "FORBIDDEN" || code === "BAD_REQUEST";
}
