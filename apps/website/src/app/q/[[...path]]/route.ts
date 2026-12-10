import type { NextRequest } from "next/server";

import { forwardPlausibleProxy } from "../proxy";

export const dynamic = "force-dynamic";

type ProxyContext = {
  readonly params: Promise<{ readonly path?: string[] }>;
};

async function handle(request: NextRequest, context: ProxyContext): Promise<Response> {
  const { path } = await context.params;
  return forwardPlausibleProxy(request, path);
}

export const GET = handle;
export const POST = handle;
