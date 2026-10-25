import type { Database } from "@nech/db";
import { type SQL, sql } from "drizzle-orm";
import type { Transaction } from "../trpc/context";
import type { SpacePrincipal } from "./resolve-principal";

// Source: ADR 0009 D1, D2 and D4 as amended by DS-72.
const USER_ROLE = "authenticated";
const SERVICE_ROLE = "nech_service";
const STATEMENT_TIMEOUT = "25s";

function claimsOf(principal: SpacePrincipal): string {
  const claims = { sub: principal.userId, role: USER_ROLE };
  switch (principal.kind) {
    case "user":
      return JSON.stringify({ ...claims, aal: principal.aal });
    case "oauth":
    case "api_key":
      return JSON.stringify(claims);
    default: {
      const unknownKind: never = principal;
      return unknownKind;
    }
  }
}

export function rlsContextStatement(principal: SpacePrincipal): SQL {
  return sql`select set_config('request.jwt.claims', ${claimsOf(principal)}, true),
    set_config('request.jwt.claim.sub', ${principal.userId}, true),
    set_config('role', ${USER_ROLE}, true),
    set_config('statement_timeout', ${STATEMENT_TIMEOUT}, true)`;
}

export function serviceContextStatement(actor: SpacePrincipal | null): SQL {
  const role = sql`set_config('role', ${SERVICE_ROLE}, true),
    set_config('statement_timeout', ${STATEMENT_TIMEOUT}, true)`;
  if (actor === null) return sql`select ${role}`;
  return sql`select ${role},
    set_config('request.jwt.claims', ${claimsOf(actor)}, true),
    set_config('request.jwt.claim.sub', ${actor.userId}, true),
    set_config('app.audit_actor_id', ${actor.userId}, true)`;
}

export function asService<R>(
  database: Database,
  accessMode: "read only" | "read write",
  run: (service: Transaction) => Promise<R>,
): Promise<R> {
  return database.transaction(
    async (service) => {
      await service.execute(serviceContextStatement(null));
      return run(service);
    },
    { accessMode },
  );
}
