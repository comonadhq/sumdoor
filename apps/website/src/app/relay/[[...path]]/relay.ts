const POSTHOG_INGEST_ORIGIN = "https://eu.i.posthog.com";
const POSTHOG_ASSETS_ORIGIN = "https://eu-assets.i.posthog.com";
const FORWARDED_REQUEST_HEADERS = ["content-type", "content-encoding", "accept"] as const;
const FORWARDED_RESPONSE_HEADERS = ["content-type", "cache-control"] as const;
const NULL_BODY_STATUSES: ReadonlySet<number> = new Set([101, 103, 204, 205, 304]);
const SAFE_SEGMENT = /^[A-Za-z0-9._-]+$/;
const UPSTREAM_TIMEOUT_MS = 10_000;

export type RelayFetch = (input: string, init: RequestInit) => Promise<Response>;

export function resolvePostHogUpstreamUrl(
  pathname: string,
  search: string,
  segments: readonly string[] | undefined,
): URL | undefined {
  if (segments === undefined || segments.length === 0) return undefined;
  if (pathname.includes("\\") || pathname.includes("//")) return undefined;
  for (const segment of segments) {
    if (segment === "." || segment === ".." || !SAFE_SEGMENT.test(segment)) {
      return undefined;
    }
  }
  const isStatic = segments[0] === "static";
  const origin = isStatic ? POSTHOG_ASSETS_ORIGIN : POSTHOG_INGEST_ORIGIN;
  const trailingSlash = pathname.endsWith("/") ? "/" : "";
  const upstreamPath = `/${segments.join("/")}${trailingSlash}`;
  const url = new URL(`${upstreamPath}${search}`, origin);
  return url.origin === origin ? url : undefined;
}

export async function forwardPostHogRelay(
  request: Request,
  segments: readonly string[] | undefined,
  fetchImpl: RelayFetch = fetch,
): Promise<Response> {
  const incomingUrl = new URL(request.url);
  const upstreamUrl = resolvePostHogUpstreamUrl(incomingUrl.pathname, incomingUrl.search, segments);
  if (upstreamUrl === undefined) {
    return new Response(null, { status: 404 });
  }

  const outboundHeaders = new Headers();
  for (const name of FORWARDED_REQUEST_HEADERS) {
    const value = request.headers.get(name);
    if (value !== null) outboundHeaders.set(name, value);
  }

  const method = request.method.toUpperCase();
  const body = method === "POST" ? await request.arrayBuffer() : undefined;

  try {
    const upstream = await fetchImpl(upstreamUrl.toString(), {
      method,
      headers: outboundHeaders,
      body: body !== undefined && body.byteLength > 0 ? body : undefined,
      redirect: "manual",
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });

    if (upstream.status >= 300 && upstream.status < 400 && upstream.status !== 304) {
      await upstream.body?.cancel().catch(() => {});
      return new Response(null, { status: 502 });
    }

    const responseHeaders = new Headers();
    for (const name of FORWARDED_RESPONSE_HEADERS) {
      const value = upstream.headers.get(name);
      if (value !== null) responseHeaders.set(name, value);
    }

    if (method === "HEAD" || NULL_BODY_STATUSES.has(upstream.status)) {
      await upstream.body?.cancel().catch(() => {});
      return new Response(null, { status: upstream.status, headers: responseHeaders });
    }

    const responseBody = await upstream.arrayBuffer();
    return new Response(responseBody, {
      status: upstream.status,
      headers: responseHeaders,
    });
  } catch {
    return new Response(null, { status: 502 });
  }
}
