import { FxRateError, MinorUnitsError, SafeIntegerError } from "@sumdoor/db/types";

const SQLSTATE = /^(?:\d[\dA-Z]|F0|HV|P0|XX)[\dA-Z]{3}$/;
const QUERY_TEXT = "Failed query:";

export class DatabaseError extends Error {
  override readonly name = "DatabaseError";

  constructor(readonly sqlstate: string) {
    super(`DatabaseError [${sqlstate}]`);
  }
}

export class RefusedValueError extends Error {
  override readonly name = "RefusedValueError";

  constructor(readonly refusal: string) {
    super(`RefusedValueError [${refusal}]`);
  }
}

function causeChain(error: unknown): ReadonlySet<unknown> {
  const chain = new Set<unknown>();
  let at = error;
  while (at !== undefined && at !== null && !chain.has(at)) {
    chain.add(at);
    at = typeof at === "object" && "cause" in at ? at.cause : undefined;
  }
  return chain;
}

function sqlstateIn(link: unknown): string | null {
  if (typeof link !== "object" || link === null || !("code" in link)) return null;
  return typeof link.code === "string" && SQLSTATE.test(link.code) ? link.code : null;
}

function isDatabaseFailure(link: unknown): boolean {
  if (sqlstateIn(link) !== null) return true;
  if (link instanceof Error) {
    return link.name === "PostgresError" || link.message.includes(QUERY_TEXT);
  }
  return typeof link === "string" && link.includes(QUERY_TEXT);
}

function refusedValueIn(link: unknown): string | null {
  const holdsValue =
    link instanceof MinorUnitsError ||
    link instanceof SafeIntegerError ||
    link instanceof FxRateError;
  return holdsValue ? link.name : null;
}

/** Replaces an error that holds a database failure or a refused amount or rate, because Trigger stores its text and its causes (ADR 0005 D2). */
export function toRunDataError(error: unknown): unknown {
  const chain = [...causeChain(error)];
  if (chain.some(isDatabaseFailure)) {
    return new DatabaseError(chain.map(sqlstateIn).find((code) => code !== null) ?? "unknown");
  }
  const refusal = chain.map(refusedValueIn).find((name) => name !== null);
  return refusal === undefined ? error : new RefusedValueError(refusal);
}
