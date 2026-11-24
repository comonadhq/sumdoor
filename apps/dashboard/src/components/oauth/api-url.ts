// Source: docs/DEPLOYMENT.md §5.2, the NEXT_PUBLIC_API_URL row.
const LOCAL_API_URL = "http://localhost:3502";

export function apiUrl(): string {
  const configured = process.env.NEXT_PUBLIC_API_URL?.trim();
  const resolved = configured === undefined || configured === "" ? LOCAL_API_URL : configured;
  return resolved.replace(/\/+$/, "");
}
