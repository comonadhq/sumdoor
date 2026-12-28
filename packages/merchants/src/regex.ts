export function globalPattern(pattern: string) {
  if (pattern.length > 128) return null;

  const syntax = pattern.replace(/\\[dDsSwWbB.*+?^${}()|[\]\\/-]/gu, "_");
  if (/[\\()|]/u.test(syntax)) return null;
  const flat = syntax.replace(/\{\d{1,2}(?:,\d{1,2})?\}/gu, "+");
  if (/[{}]/u.test(flat) || /[*+?].*[*+?]/su.test(flat)) return null;

  try {
    return new RegExp(pattern, "iu");
  } catch {
    return null;
  }
}

export function matchesGlobalPattern(pattern: string, text: string): boolean {
  if (text.length > 256) return false;
  return Boolean(globalPattern(pattern)?.exec(text)?.[0]);
}
