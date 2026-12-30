import { z } from "zod";

import { doorError } from "../../api/errors";
import {
  API_KEY_CREATE_INPUT,
  API_KEY_CREATE_RESULT,
  API_KEY_REVOKE_INPUT,
  API_KEY_REVOKE_RESULT,
  API_KEY_SUMMARY,
  API_KEY_UPDATE_DISABLED_TOOLS_INPUT,
  createApiKey,
  DEVELOPER_TOOL_DESCRIPTOR,
  type DeveloperToolDescriptor,
  listApiKeys,
  listAuthorizedOAuthClients,
  OAUTH_CLIENT_GRANT_SUMMARY,
  OAUTH_CLIENT_REVOKE_INPUT,
  OAUTH_CLIENT_REVOKE_RESULT,
  revokeApiKey,
  revokeOAuthClient,
  updateDisabledTools,
} from "../../services/access/api-keys";
import { privilegedProcedure, router } from "../init";

// Source: ADR 0006 D4 (developer.* is Portal-only); ADR 0009 D2; B05/S6.
export function developerRouter(getTools: () => readonly DeveloperToolDescriptor[]) {
  const toolNames = () => new Set(getTools().map((tool) => tool.name));
  return router({
    apiKeys: router({
      list: privilegedProcedure
        .output(z.array(API_KEY_SUMMARY))
        .query(({ ctx }) => listApiKeys(ctx.db, ctx.principal)),
      create: privilegedProcedure
        .input(API_KEY_CREATE_INPUT)
        .output(API_KEY_CREATE_RESULT)
        .mutation(async ({ ctx, input }) => {
          const created = await createApiKey(ctx, input, toolNames());
          if (!created.ok) {
            throw doorError({ code: "BAD_REQUEST", reason: created.detail });
          }
          return created.result;
        }),
      updateDisabledTools: privilegedProcedure
        .input(API_KEY_UPDATE_DISABLED_TOOLS_INPUT)
        .output(API_KEY_SUMMARY)
        .mutation(async ({ ctx, input }) => {
          const saved = await updateDisabledTools(ctx, input, toolNames());
          if (saved.ok) return saved.result;
          if (saved.refusal === "unknown_tool") {
            throw doorError({ code: "BAD_REQUEST", reason: saved.detail });
          }
          throw doorError({ code: "FORBIDDEN" });
        }),
      revoke: privilegedProcedure
        .input(API_KEY_REVOKE_INPUT)
        .output(API_KEY_REVOKE_RESULT)
        .mutation(async ({ ctx, input }) => {
          const revoked = await revokeApiKey(ctx, input.id);
          if (!revoked.ok) {
            throw doorError({ code: "FORBIDDEN" });
          }
          return revoked.result;
        }),
    }),
    oauthClients: router({
      list: privilegedProcedure
        .output(z.array(OAUTH_CLIENT_GRANT_SUMMARY))
        .query(({ ctx }) => listAuthorizedOAuthClients(ctx.db, ctx.principal)),
      revoke: privilegedProcedure
        .input(OAUTH_CLIENT_REVOKE_INPUT)
        .output(OAUTH_CLIENT_REVOKE_RESULT)
        .mutation(({ ctx, input }) => revokeOAuthClient(ctx, input.clientId)),
    }),
    tools: router({
      list: privilegedProcedure
        .output(z.array(DEVELOPER_TOOL_DESCRIPTOR))
        .query(() => [...getTools()]),
    }),
  });
}
