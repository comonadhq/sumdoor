import type { McpErrorBody } from "@nech/mcp";
import { errorBody, logAndRedactUnhandled, type UnhandledAt } from "../api/errors";

export function translateMcpError(error: unknown, at: UnhandledAt): McpErrorBody {
  return errorBody(logAndRedactUnhandled(error, at), at.requestId);
}
