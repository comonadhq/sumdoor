import { createHash, createHmac, hkdfSync, timingSafeEqual } from "node:crypto";

import { z } from "zod";

import { doorError } from "./errors";
import type { SpacePrincipal } from "./resolve-principal";

// Source: ADR 0006 D6 and ADR 0011 D5.
export const CONFIRM_TOKEN_TTL_MS = 10 * 60 * 1000;
export const CONFIRM_TOKEN_HEADER = "Sumdoor-Confirm-Token";
const CONFIRM_PREFIX = "sumdoor_cfm_";
const HKDF_INFO = Buffer.from("sumdoor/confirm", "utf8");
const HKDF_SALT = Buffer.alloc(32);

const CONFIRM_PAYLOAD = z.strictObject({
  p: z.string().min(1),
  u: z.string().min(1),
  h: z.string().length(64),
  e: z.number().int().positive(),
});

function deriveConfirmKey(encryptionKey: string): Buffer {
  const trimmed = encryptionKey.trim();
  if (trimmed === "") {
    throw doorError({ code: "SERVICE_UNAVAILABLE", reason: "confirm_unavailable" });
  }
  return Buffer.from(hkdfSync("sha256", Buffer.from(trimmed, "utf8"), HKDF_SALT, HKDF_INFO, 32));
}

function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value)
      .filter(([, entry]) => entry !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, entry]) => [key, canonicalValue(entry)]);
    return Object.fromEntries(entries);
  }
  return value;
}

function hashConfirmInput(input: unknown): string {
  const canonical = JSON.stringify(canonicalValue(input ?? {}));
  return createHash("sha256").update(canonical).digest("hex");
}

function principalConfirmId(principal: SpacePrincipal): string {
  switch (principal.kind) {
    case "user":
      return `user:${principal.userId}:${principal.spaceId}`;
    case "oauth":
      return `oauth:${principal.clientId}:${principal.userId}:${principal.spaceId}`;
    case "api_key":
      return `api_key:${principal.keyId}:${principal.userId}:${principal.spaceId}`;
    default: {
      const unhandled: never = principal;
      return unhandled;
    }
  }
}

export function mintConfirmToken(params: {
  readonly encryptionKey: string;
  readonly procedure: string;
  readonly principal: SpacePrincipal;
  readonly input: unknown;
  readonly now?: number;
}): { readonly confirmToken: string; readonly expiresAt: string } {
  const now = params.now ?? Date.now();
  const expiresAtMs = now + CONFIRM_TOKEN_TTL_MS;
  const payload = {
    p: params.procedure,
    u: principalConfirmId(params.principal),
    h: hashConfirmInput(params.input),
    e: expiresAtMs,
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const key = deriveConfirmKey(params.encryptionKey);
  const sig = createHmac("sha256", key).update(encodedPayload).digest("base64url");
  return {
    confirmToken: `${CONFIRM_PREFIX}${encodedPayload}.${sig}`,
    expiresAt: new Date(expiresAtMs).toISOString(),
  };
}

export function verifyConfirmToken(params: {
  readonly token: string;
  readonly encryptionKey: string;
  readonly procedure: string;
  readonly principal: SpacePrincipal;
  readonly input: unknown;
  readonly now?: number;
}): boolean {
  if (!params.token.startsWith(CONFIRM_PREFIX)) return false;
  const raw = params.token.slice(CONFIRM_PREFIX.length);
  const parts = raw.split(".");
  if (parts.length !== 2) return false;
  const [encodedPayload, providedSig] = parts;
  if (encodedPayload === undefined || providedSig === undefined || encodedPayload === "") {
    return false;
  }
  const key = deriveConfirmKey(params.encryptionKey);
  const expectedSig = createHmac("sha256", key).update(encodedPayload).digest("base64url");
  const providedBuf = Buffer.from(providedSig, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (providedBuf.length !== expectedBuf.length || !timingSafeEqual(providedBuf, expectedBuf)) {
    return false;
  }
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8"));
  } catch {
    return false;
  }
  const parsed = CONFIRM_PAYLOAD.safeParse(parsedJson);
  if (!parsed.success) return false;
  const now = params.now ?? Date.now();
  if (parsed.data.e <= now) return false;
  if (parsed.data.p !== params.procedure) return false;
  if (parsed.data.u !== principalConfirmId(params.principal)) return false;
  return parsed.data.h === hashConfirmInput(params.input);
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const joinConfirmToken = (input: unknown, confirmToken: unknown): unknown => ({
  ...(isRecord(input) ? input : {}),
  confirmToken,
});

export function splitConfirmToken(rawInput: unknown): {
  readonly token: string | null;
  readonly input: unknown;
} {
  if (!isRecord(rawInput)) return { token: null, input: rawInput };
  const { confirmToken, ...input } = rawInput;
  return { token: typeof confirmToken === "string" ? confirmToken : null, input };
}

export type Confirmation = {
  readonly confirm: (effect: string, revision?: string) => void;
  readonly confirmWhen: (effect: (() => Promise<string>) | null) => Promise<void>;
  readonly requireSettled: () => void;
};

export type ConfirmCall = {
  readonly procedure: string;
  readonly principal: SpacePrincipal;
  readonly conditional?: boolean;
  readonly encryptionKey: string | undefined;
  readonly token: string | null;
  readonly input: unknown;
};

export function openConfirmation(call: ConfirmCall): Confirmation {
  let settled = false;
  const bound = { ...call, encryptionKey: call.encryptionKey ?? "" };
  const valid = (input = call.input) =>
    call.token !== null && verifyConfirmToken({ ...bound, input, token: call.token });
  const required = (reason: string, input = call.input) =>
    doorError({ code: "CONFIRM_REQUIRED", reason, ...mintConfirmToken({ ...bound, input }) });
  return {
    confirm: (effect, revision) => {
      const input = revision === undefined ? call.input : { input: call.input, revision };
      if (!valid(input)) throw required(effect, input);
      settled = true;
    },
    confirmWhen: async (effect) => {
      if (!call.conditional) throw new Error(`${call.procedure}: confirmation is unconditional`);
      if (effect !== null && !valid()) throw required(await effect());
      settled = true;
    },
    requireSettled: () => {
      if (!settled) throw new Error(`${call.procedure}: a confirm Door ran and asked for no token`);
    },
  };
}

export function noConfirmation(procedure: string): Confirmation {
  const undeclared = () => {
    throw new Error(`${procedure}: its .meta declares no confirm`);
  };
  return {
    confirm: undeclared,
    confirmWhen: undeclared,
    requireSettled: () => {},
  };
}
