export const PLAUSIBLE_SCRIPT_UPSTREAM = "https://plausible.io/js/script.js";
export const PLAUSIBLE_EVENT_UPSTREAM = "https://plausible.io/api/event";

const VISITOR_HEADERS: ReadonlySet<string> = new Set([
  "accept",
  "accept-language",
  "cache-control",
  "content-type",
  "origin",
  "pragma",
  "referer",
  "user-agent",
]);
const RESPONSE_HEADERS = ["content-type", "cache-control"] as const;
const IP_HEADERS = ["x-vercel-forwarded-for", "x-real-ip", "x-forwarded-for"] as const;
const NULL_BODY_STATUSES: ReadonlySet<number> = new Set([101, 103, 204, 205, 304]);
const MAX_EVENT_BODY_BYTES = 64 * 1024;
const UPSTREAM_TIMEOUT_MS = 10_000;

export type ProxyFetch = (input: string, init: RequestInit) => Promise<Response>;

export function resolvePlausibleUpstream(
  method: string,
  segments: readonly string[] | undefined,
): string | undefined {
  if (segments === undefined || segments.length !== 1) return undefined;
  const [segment] = segments;
  if (segment === "script.js" && method === "GET") return PLAUSIBLE_SCRIPT_UPSTREAM;
  if (segment === "event" && method === "POST") return PLAUSIBLE_EVENT_UPSTREAM;
  return undefined;
}

function isVisitorHeader(name: string): boolean {
  return VISITOR_HEADERS.has(name) || name.startsWith("sec-ch-ua") || name.startsWith("sec-fetch-");
}

export function visitorIp(headers: Headers): string | undefined {
  for (const name of IP_HEADERS) {
    const raw = headers.get(name);
    if (raw === null) continue;
    const first = raw.split(",")[0]?.trim() ?? "";
    if (first !== "") return first;
  }
  return undefined;
}

async function sendUpstream(
  upstream: string,
  method: string,
  headers: Headers,
  body: ArrayBuffer | undefined,
  fetchImpl: ProxyFetch,
): Promise<Response> {
  try {
    const upstreamResponse = await fetchImpl(upstream, {
      method,
      headers,
      body,
      redirect: "manual",
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
    if (
      upstreamResponse.status >= 300 &&
      upstreamResponse.status < 400 &&
      upstreamResponse.status !== 304
    ) {
      await upstreamResponse.body?.cancel().catch(() => {});
      return new Response(null, { status: 502 });
    }

    const responseHeaders = new Headers();
    for (const name of RESPONSE_HEADERS) {
      const value = upstreamResponse.headers.get(name);
      if (value !== null) responseHeaders.set(name, value);
    }
    if (NULL_BODY_STATUSES.has(upstreamResponse.status)) {
      await upstreamResponse.body?.cancel().catch(() => {});
      return new Response(null, { status: upstreamResponse.status, headers: responseHeaders });
    }
    const responseBody = await upstreamResponse.arrayBuffer();
    return new Response(responseBody, {
      status: upstreamResponse.status,
      headers: responseHeaders,
    });
  } catch {
    return new Response(null, { status: 502 });
  }
}

export async function forwardPlausibleProxy(
  request: Request,
  segments: readonly string[] | undefined,
  fetchImpl: ProxyFetch = fetch,
): Promise<Response> {
  const method = request.method.toUpperCase();
  const upstream = resolvePlausibleUpstream(method, segments);
  if (upstream === undefined) return new Response(null, { status: 404 });

  const outbound = new Headers();
  if (method === "POST") {
    request.headers.forEach((value, name) => {
      if (isVisitorHeader(name)) outbound.set(name, value);
    });
    const ip = visitorIp(request.headers);
    if (ip !== undefined) outbound.set("x-forwarded-for", ip);
    const body = await request.arrayBuffer();
    if (body.byteLength > MAX_EVENT_BODY_BYTES) return new Response(null, { status: 413 });
    return sendUpstream(
      upstream,
      method,
      outbound,
      body.byteLength > 0 ? body : undefined,
      fetchImpl,
    );
  }
  return sendUpstream(upstream, method, outbound, undefined, fetchImpl);
}
