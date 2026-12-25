export function sqlstateOf(error: unknown): string | null {
  const seen = new Set<unknown>();
  for (let at: unknown = error; at instanceof Error && !seen.has(at); at = at.cause) {
    seen.add(at);
    if (at.name === "PostgresError" && "code" in at && typeof at.code === "string") return at.code;
  }
  return null;
}
