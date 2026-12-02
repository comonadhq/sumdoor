import { describe, expect, test } from "bun:test";

import type { McpDescriptor } from "@sumdoor/mcp";
import { z } from "zod";

import type { SpacePrincipal } from "../api/resolve-principal";
import {
  checkDestructiveConfirmation,
  CONFIRM_TOKEN_TTL_MS,
  mintConfirmToken,
  verifyConfirmToken,
} from "./guard";

const KEY = "test-encryption-key-0123456789abcdef0123456789abcdef";

const DESTRUCTIVE: McpDescriptor = {
  name: "transactions_delete",
  title: "Delete transactions",
  description: "Deletes matching transactions.",
  inputSchema: { type: "object", properties: { ids: { type: "array" } } },
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
  confirm: true,
  scope: "transactions.write",
  operationId: "transactions.delete",
};

const OWNER: SpacePrincipal = {
  kind: "oauth",
  clientId: "sumdoor_client_1",
  userId: "00000000-0000-4000-8000-000000000001",
  spaceId: "00000000-0000-4000-8000-000000000011",
  scopes: ["transactions.write"],
  resource: null,
};

const OTHER: SpacePrincipal = {
  ...OWNER,
  userId: "00000000-0000-4000-8000-000000000002",
  spaceId: "00000000-0000-4000-8000-000000000022",
};

const CONFIRM_RESPONSE = z.object({
  confirmationRequired: z.literal(true),
  code: z.literal("CONFIRM_REQUIRED"),
  effect: z.string().min(1),
  confirmToken: z.string().startsWith("sumdoor_cfm_"),
  expiresAt: z.iso.datetime(),
});

describe("MCP destructive confirm tokens (ADR 0006 D6, ADR 0011 D5) [control:MCP-confirm]", () => {
  test("first call without a token performs nothing and returns a signed 10-minute confirmToken; replay proceeds", () => {
    const t0 = 1_700_000_000_000;
    const first = checkDestructiveConfirmation({
      descriptor: DESTRUCTIVE,
      principal: OWNER,
      args: { ids: ["tx-1", "tx-2"] },
      encryptionKey: KEY,
      now: t0,
    });
    expect(first.proceed).toBe(false);
    if (first.proceed) return;

    const payload = CONFIRM_RESPONSE.parse(JSON.parse(first.result.content[0]?.text ?? "{}"));
    expect(new Date(payload.expiresAt).getTime()).toBe(t0 + CONFIRM_TOKEN_TTL_MS);

    const replay = checkDestructiveConfirmation({
      descriptor: DESTRUCTIVE,
      principal: OWNER,
      args: { ids: ["tx-1", "tx-2"], confirmToken: payload.confirmToken },
      encryptionKey: KEY,
      now: t0 + 5_000,
    });
    expect(replay.proceed).toBe(true);
    if (replay.proceed) {
      expect(replay.args).toEqual({ ids: ["tx-1", "tx-2"] });
    }
  });

  test("rejects tokens that are expired, tampered, replayed for different input, different procedure, or another principal", () => {
    const t0 = 1_700_000_000_000;
    const { confirmToken } = mintConfirmToken({
      encryptionKey: KEY,
      procedure: DESTRUCTIVE.operationId,
      principal: OWNER,
      input: { ids: ["tx-1"], dryRun: false },
      now: t0,
    });

    expect(
      verifyConfirmToken({
        token: confirmToken,
        encryptionKey: KEY,
        procedure: DESTRUCTIVE.operationId,
        principal: OWNER,
        input: { dryRun: false, ids: ["tx-1"] },
        now: t0 + 1_000,
      }),
    ).toBe(true);

    expect(
      verifyConfirmToken({
        token: confirmToken,
        encryptionKey: KEY,
        procedure: DESTRUCTIVE.operationId,
        principal: OWNER,
        input: { ids: ["tx-1"], dryRun: false },
        now: t0 + CONFIRM_TOKEN_TTL_MS,
      }),
    ).toBe(false);

    expect(
      verifyConfirmToken({
        token: confirmToken,
        encryptionKey: KEY,
        procedure: DESTRUCTIVE.operationId,
        principal: OWNER,
        input: { ids: ["tx-1", "tx-2"], dryRun: false },
        now: t0 + 1_000,
      }),
    ).toBe(false);

    expect(
      verifyConfirmToken({
        token: confirmToken,
        encryptionKey: KEY,
        procedure: "categories.delete",
        principal: OWNER,
        input: { ids: ["tx-1"], dryRun: false },
        now: t0 + 1_000,
      }),
    ).toBe(false);

    expect(
      verifyConfirmToken({
        token: confirmToken,
        encryptionKey: KEY,
        procedure: DESTRUCTIVE.operationId,
        principal: OTHER,
        input: { ids: ["tx-1"], dryRun: false },
        now: t0 + 1_000,
      }),
    ).toBe(false);

    expect(
      verifyConfirmToken({
        token: `${confirmToken}x`,
        encryptionKey: KEY,
        procedure: DESTRUCTIVE.operationId,
        principal: OWNER,
        input: { ids: ["tx-1"], dryRun: false },
        now: t0 + 1_000,
      }),
    ).toBe(false);

    expect(() =>
      mintConfirmToken({
        encryptionKey: "   ",
        procedure: DESTRUCTIVE.operationId,
        principal: OWNER,
        input: { ids: ["tx-1"] },
        now: t0,
      }),
    ).toThrow();
  });
});
