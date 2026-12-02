import type { McpErrorBody } from "@sumdoor/mcp";

import { errorBody, logAndRedactUnhandled, type UnhandledAt } from "../api/errors";

export function translateMcpError(error: unknown, at: UnhandledAt): McpErrorBody {
  return errorBody(logAndRedactUnhandled(error, at), at.requestId);
}
