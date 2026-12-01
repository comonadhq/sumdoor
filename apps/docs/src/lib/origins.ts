export const DEFAULT_API_URL = "https://api.sumdoor.com";
export const DEFAULT_APP_URL = "https://app.sumdoor.com";

export function safeOrigin(raw: string | undefined, fallback: string): string {
  const value = raw?.trim() ?? "";
  if (value === "") return fallback;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return fallback;
    return parsed.origin;
  } catch {
    return fallback;
  }
}
