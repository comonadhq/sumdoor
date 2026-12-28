export function matchesGlobalPattern(pattern: string, text: string): boolean {
  if (pattern.length > 128 || text.length > 256) return false;

  const syntax = pattern.replace(/\\[dDsSwWbB.*+?^${}()|[\]\\/-]/gu, "_");
  if (/[\\()|]/u.test(syntax)) return false;
  const flat = syntax.replace(/\{\d{1,2}(?:,\d{1,2})?\}/gu, "+");
  if (/[{}]/u.test(flat) || /[*+?].*[*+?]/su.test(flat)) return false;

  try {
    const match = new RegExp(pattern, "iu").exec(text);
    return match !== null && match[0].length > 0;
  } catch {
    return false;
  }
}
