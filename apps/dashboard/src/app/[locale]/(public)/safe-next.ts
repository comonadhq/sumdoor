const SENTINEL_ORIGIN = "http://sumdoor.invalid";

export function safeNext(raw: string | null): string {
  const url = raw === null ? null : URL.parse(raw, SENTINEL_ORIGIN);
  if (url === null || url.origin !== SENTINEL_ORIGIN) return "/";
  const path = `${url.pathname}${url.search}${url.hash}`;
  return path.startsWith("//") ? "/" : path;
}
