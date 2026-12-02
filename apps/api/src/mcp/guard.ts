import { createHash, createHmac, hkdfSync, timingSafeEqual } from "node:crypto";

import type { McpDescriptor, McpToolResult } from "@sumdoor/mcp";
import { z } from "zod";

import { doorError } from "../api/errors";
import type { SpacePrincipal } from "../api/resolve-principal";

// Source: ADR 0006 D6 and ADR 0011 D5.
export const CONFIRM_TOKEN_TTL_MS = 10 * 60 * 1000;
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
    throw doorError({ code: "INTERNAL" });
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

export function stripConfirmToken(
  args: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const { confirmToken: _ignored, ...rest } = args;
  return rest;
}

export function hashConfirmInput(args: Readonly<Record<string, unknown>>): string {
  const canonical = JSON.stringify(canonicalValue(stripConfirmToken(args)));
  return createHash("sha256").update(canonical).digest("hex");
}

export function principalConfirmId(principal: SpacePrincipal): string {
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
  readonly input: Readonly<Record<string, unknown>>;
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
  readonly input: Readonly<Record<string, unknown>>;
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

export function checkDestructiveConfirmation(params: {
  readonly descriptor: McpDescriptor;
  readonly principal: SpacePrincipal;
  readonly args: Readonly<Record<string, unknown>>;
  readonly encryptionKey: string | undefined;
  readonly now?: number;
}):
  | { readonly proceed: true; readonly args: Record<string, unknown> }
  | { readonly proceed: false; readonly result: McpToolResult } {
  if (!params.descriptor.confirm) {
    return { proceed: true, args: { ...params.args } };
  }
  const key = params.encryptionKey?.trim() ?? "";
  if (key === "") {
    throw doorError({ code: "INTERNAL" });
  }
  const rawToken = params.args.confirmToken;
  if (
    typeof rawToken === "string" &&
    verifyConfirmToken({
      token: rawToken,
      encryptionKey: key,
      procedure: params.descriptor.operationId,
      principal: params.principal,
      input: params.args,
      now: params.now,
    })
  ) {
    return { proceed: true, args: stripConfirmToken(params.args) };
  }
  const { confirmToken, expiresAt } = mintConfirmToken({
    encryptionKey: key,
    procedure: params.descriptor.operationId,
    principal: params.principal,
    input: params.args,
    now: params.now,
  });
  const payload = {
    confirmationRequired: true,
    code: "CONFIRM_REQUIRED",
    effect: `${params.descriptor.title}: replay with confirmToken to execute.`,
    confirmToken,
    expiresAt,
  };
  return {
    proceed: false,
    result: {
      content: [{ type: "text", text: JSON.stringify(payload) }],
    },
  };
}
