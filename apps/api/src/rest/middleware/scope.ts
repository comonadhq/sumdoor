import type { Scope } from "@sumdoor/permissions/scopes";
import { createMiddleware } from "hono/factory";

import { type DoorError, refusal } from "../../api/errors";
import type { SpacePrincipal } from "../../api/resolve-principal";
import { holdsScope } from "../../api/scope";
import { bearerChallenge } from "../routers/well-known";
import type { AuthVariables } from "./auth";

function refusedFor(principal: SpacePrincipal | null, scope: Scope): DoorError | null {
  if (principal === null) return { code: "UNAUTHORIZED" };
  return holdsScope(principal, scope) ? null : { code: "SCOPE_REQUIRED", requiredScope: scope };
}

export function scopeRequired(scope: Scope, serverUrl?: string) {
  return createMiddleware<{ Variables: AuthVariables }>(async (c, next) => {
    const refused = refusedFor(c.get("principal"), scope);
    if (refused !== null) {
      const { status, body } = refusal(refused, c.get("requestId"));
      if (refused.code === "UNAUTHORIZED" && serverUrl !== undefined) {
        c.header("WWW-Authenticate", bearerChallenge(serverUrl, scope));
      }
      return c.json(body, status);
    }
    await next();
  });
}
