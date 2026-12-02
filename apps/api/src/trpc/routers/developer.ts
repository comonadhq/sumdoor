import { z } from "zod";

import { doorError } from "../../api/errors";
import {
  API_KEY_CREATE_INPUT,
  API_KEY_CREATE_RESULT,
  API_KEY_REVOKE_INPUT,
  API_KEY_REVOKE_RESULT,
  API_KEY_SUMMARY,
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
} from "../../services/access/api-keys";
import { privilegedProcedure, router } from "../init";

// Source: ADR 0006 D4 (developer.* is Portal-only); ADR 0009 D2; B05/S6.
export function developerRouter(getTools: () => readonly DeveloperToolDescriptor[]) {
  return router({
    apiKeys: router({
      list: privilegedProcedure
        .output(z.array(API_KEY_SUMMARY))
        .query(({ ctx }) => listApiKeys(ctx.db, ctx.principal)),
      create: privilegedProcedure
        .input(API_KEY_CREATE_INPUT)
        .output(API_KEY_CREATE_RESULT)
        .mutation(async ({ ctx, input }) => {
          const allowedToolNames = new Set(getTools().map((tool) => tool.name));
          const created = await createApiKey(ctx, input, allowedToolNames);
          if (!created.ok) {
            throw doorError({ code: "BAD_REQUEST", reason: created.detail });
          }
          return created.result;
        }),
      revoke: privilegedProcedure
        .input(API_KEY_REVOKE_INPUT)
        .output(API_KEY_REVOKE_RESULT)
        .mutation(async ({ ctx, input }) => {
          const revoked = await revokeApiKey(ctx, input.id);
          if (!revoked.ok) {
            throw doorError({ code: "FORBIDDEN" });
          }
          if (revoked.revokedHash !== null) {
            const hashToEvict = revoked.revokedHash;
            ctx.onAfterCommit(() => ctx.evictCredential(hashToEvict));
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
        .mutation(async ({ ctx, input }) => {
          const revoked = await revokeOAuthClient(ctx, input.clientId);
          if (revoked.revokedTokenHashes.length > 0) {
            const hashesToEvict = [...revoked.revokedTokenHashes];
            ctx.onAfterCommit(() => {
              for (const hash of hashesToEvict) {
                ctx.evictCredential(hash);
              }
            });
          }
          return revoked.result;
        }),
    }),
    tools: router({
      list: privilegedProcedure
        .output(z.array(DEVELOPER_TOOL_DESCRIPTOR))
        .query(() => [...getTools()]),
    }),
  });
}
