import type { McpErrorBody } from "@sumdoor/mcp";

import {
  confirmRequiredOf,
  errorBody,
  logAndRedactUnhandled,
  type UnhandledAt,
} from "../api/errors";

export function translateMcpError(error: unknown, at: UnhandledAt): McpErrorBody {
  return errorBody(logAndRedactUnhandled(error, at), at.requestId);
}

export function translateMcpConfirmation(error: unknown) {
  const required = confirmRequiredOf(error);
  if (required === null) throw error;
  const { reason: effect, ...token } = required;
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify({ confirmationRequired: true, effect, ...token }),
      },
    ],
  };
}
