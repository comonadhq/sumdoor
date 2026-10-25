import { doorError } from "./errors";
import type { SpacePrincipal } from "./resolve-principal";

// Source: B05 Contracts › Principal + bearer dispatch: a Supabase JWT holds every scope.
export function holdsScope(principal: SpacePrincipal, scope: string): boolean {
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

export function requireScope(principal: SpacePrincipal, scope: string): void {
  if (!holdsScope(principal, scope)) {
    throw doorError({ code: "SCOPE_REQUIRED", requiredScope: scope });
  }
}
