import type { NextRequest } from "next/server";

import { forwardPostHogRelay } from "./relay";

export const dynamic = "force-dynamic";

type RelayContext = {
  readonly params: Promise<{ readonly path?: string[] }>;
};

async function handle(request: NextRequest, context: RelayContext): Promise<Response> {
  const { path } = await context.params;
  return forwardPostHogRelay(request, path);
}

export const GET = handle;
export const POST = handle;
export const HEAD = handle;
