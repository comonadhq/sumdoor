import { createMiddleware } from "hono/factory";
import { type DoorError, refusal } from "../../api/errors";
import type { SpacePrincipal } from "../../api/resolve-principal";
import { holdsScope } from "../../api/scope";
import type { AuthVariables } from "./auth";

function refusedFor(principal: SpacePrincipal | null, scope: string): DoorError | null {
  if (principal === null) return { code: "UNAUTHORIZED" };
  return holdsScope(principal, scope) ? null : { code: "SCOPE_REQUIRED", requiredScope: scope };
}

export function scopeRequired(scope: string) {
  return createMiddleware<{ Variables: AuthVariables }>(async (c, next) => {
    const refused = refusedFor(c.get("principal"), scope);
    if (refused !== null) {
      const { status, body } = refusal(refused, c.get("requestId"));
      return c.json(body, status);
    }
    await next();
  });
}
