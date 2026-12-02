import type { Scope } from "@sumdoor/permissions/scopes";

import { doorError } from "./errors";
import type { SpacePrincipal } from "./resolve-principal";

// Source: B05 Contracts › Principal + bearer dispatch; DS-18.
export function holdsScope(principal: SpacePrincipal, scope: Scope): boolean {
  switch (principal.kind) {
    case "user":
      return true;
    case "oauth":
    case "api_key":
      return principal.scopes.includes(scope);
    default: {
      const unknownKind: never = principal;
      return unknownKind;
    }
  }
}

export function requireScope(principal: SpacePrincipal, declared: Scope | undefined): void {
  if (declared === undefined) {
    if (principal.kind !== "user") throw doorError({ code: "SCOPE_REQUIRED", requiredScope: null });
    return;
  }
  if (!holdsScope(principal, declared)) {
    throw doorError({ code: "SCOPE_REQUIRED", requiredScope: declared });
  }
}
