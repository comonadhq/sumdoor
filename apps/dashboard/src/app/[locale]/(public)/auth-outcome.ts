export type AuthOutcome = "ok" | "refused" | "unavailable";

export function authOutcome(error: { readonly status: number | undefined } | null): AuthOutcome {
  if (error === null) return "ok";
  const { status } = error;
  return status !== undefined && status >= 400 && status < 500 ? "refused" : "unavailable";
}
