import { asc, eq, type SQL, sql } from "drizzle-orm";

import { wallets } from "../schema";
import type { Db } from "./db";
import type { DomainEvent } from "./events";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NON_BLANK_PATTERN = /\S/;

export type WalletsQueryErrorCode =
  "invalid_space_id" | "invalid_wallet_id" | "invalid_input" | "invalid_patch";

export class WalletsQueryError extends RangeError {
  override readonly name = "WalletsQueryError";

  constructor(
    readonly code: WalletsQueryErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export type WalletRow = typeof wallets.$inferSelect;

export type CreateWalletInput = {
  readonly id?: string;
  readonly name: string;
};

export type UpdateWalletPatch = {
  readonly name: string;
};

export type CreateWalletResult = {
  readonly wallet: WalletRow;
  readonly events: readonly [DomainEvent];
};

export type UpdateWalletResult = {
  readonly wallet: WalletRow;
  readonly events: readonly [] | readonly [DomainEvent];
};

const UPDATABLE_WALLET_KEY_MAP = {
  name: true,
} as const satisfies Record<keyof UpdateWalletPatch, true>;
const UPDATABLE_WALLET_KEYS = new Set<string>(Object.keys(UPDATABLE_WALLET_KEY_MAP));

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertUuid(value: unknown, code: WalletsQueryErrorCode, label: string): string {
  if (typeof value !== "string" || !UUID_PATTERN.test(value)) {
    throw new WalletsQueryError(code, `wallets query: ${label} must be a UUID`);
  }
  return value.toLowerCase();
}

function hasUnpairedSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        i += 1;
        continue;
      }
      return true;
    }
    if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function assertNonBlankName(value: unknown, code: WalletsQueryErrorCode): string {
  if (typeof value !== "string" || !NON_BLANK_PATTERN.test(value)) {
    throw new WalletsQueryError(code, "wallets query: name must be a non-blank string");
  }
  if (value.includes("\u0000") || hasUnpairedSurrogate(value)) {
    throw new WalletsQueryError(
      code,
      "wallets query: name must not contain NUL characters or unpaired UTF-16 surrogates",
    );
  }
  return value;
}

function combineAnd(conditions: readonly [SQL, ...SQL[]]): SQL {
  return sql.join([...conditions], sql` and `);
}

/** Lists all Wallets of one Space ordered by name case-insensitively and then by id. */
export async function listWallets(db: Db, spaceId: string): Promise<readonly WalletRow[]> {
  const validSpaceId = assertUuid(spaceId, "invalid_space_id", "spaceId");
  return db
    .select()
    .from(wallets)
    .where(eq(wallets.spaceId, validSpaceId))
    .orderBy(sql`lower(${wallets.name}) asc`, asc(wallets.id));
}

/** Reads one Wallet of a Space by id, or returns null when absent or in another Space. */
export async function getWalletById(
  db: Db,
  spaceId: string,
  walletId: string,
): Promise<WalletRow | null> {
  const validSpaceId = assertUuid(spaceId, "invalid_space_id", "spaceId");
  const validWalletId = assertUuid(walletId, "invalid_wallet_id", "walletId");
  const [row] = await db
    .select()
    .from(wallets)
    .where(combineAnd([eq(wallets.spaceId, validSpaceId), eq(wallets.id, validWalletId)]))
    .limit(1);
  return row ?? null;
}

/** Reads one Wallet of a Space under the row lock of a rename, or returns null when absent or in another Space. */
export async function lockWallet(
  tx: Db,
  spaceId: string,
  walletId: string,
): Promise<WalletRow | null> {
  const validSpaceId = assertUuid(spaceId, "invalid_space_id", "spaceId");
  const validWalletId = assertUuid(walletId, "invalid_wallet_id", "walletId");
  const [row] = await tx
    .select()
    .from(wallets)
    .where(combineAnd([eq(wallets.spaceId, validSpaceId), eq(wallets.id, validWalletId)]))
    .for("no key update")
    .limit(1);
  return row ?? null;
}

/** Creates a Wallet in one Space and returns its `wallet.created` event (undo null). */
export async function createWallet(
  db: Db,
  spaceId: string,
  input: CreateWalletInput,
): Promise<CreateWalletResult> {
  const validSpaceId = assertUuid(spaceId, "invalid_space_id", "spaceId");
  if (!isRecord(input)) {
    throw new WalletsQueryError("invalid_input", "wallets query: input must be an object");
  }
  const validId =
    input.id === undefined ? undefined : assertUuid(input.id, "invalid_wallet_id", "id");
  const validName = assertNonBlankName(input.name, "invalid_input");

  const values =
    validId === undefined
      ? { spaceId: validSpaceId, name: validName }
      : { id: validId, spaceId: validSpaceId, name: validName };

  const [created] = await db.insert(wallets).values(values).returning();
  if (created === undefined) {
    throw new Error("wallets query: expected inserted wallet row");
  }
  const event: DomainEvent = {
    event: "wallet.created",
    keyParts: [created.id],
    payload: { walletId: created.id },
    undo: null,
  };
  return { wallet: created, events: [event] };
}

/** Renames one Wallet of a Space under a row lock and returns its reversible `wallet.updated` event when the name changes. */
export async function updateWallet(
  db: Db,
  spaceId: string,
  walletId: string,
  patch: UpdateWalletPatch,
): Promise<UpdateWalletResult | null> {
  const validSpaceId = assertUuid(spaceId, "invalid_space_id", "spaceId");
  const validWalletId = assertUuid(walletId, "invalid_wallet_id", "walletId");
  if (!isRecord(patch)) {
    throw new WalletsQueryError("invalid_patch", "wallets query: patch must be an object");
  }
  for (const key of Object.keys(patch)) {
    if (!UPDATABLE_WALLET_KEYS.has(key)) {
      throw new WalletsQueryError(
        "invalid_patch",
        `wallets query: field "${key}" cannot be updated`,
      );
    }
  }
  const validName = assertNonBlankName(patch.name, "invalid_patch");

  return db.transaction(async (tx) => {
    const predicate = combineAnd([
      eq(wallets.spaceId, validSpaceId),
      eq(wallets.id, validWalletId),
    ]);
    const [existing] = await tx
      .select()
      .from(wallets)
      .where(predicate)
      .for("no key update")
      .limit(1);
    if (existing === undefined) {
      return null;
    }
    if (validName === existing.name) {
      return { wallet: existing, events: [] };
    }
    const [updated] = await tx
      .update(wallets)
      .set({ name: validName })
      .where(predicate)
      .returning();
    if (updated === undefined) {
      throw new Error("wallets query: expected updated wallet row");
    }
    const event: DomainEvent = {
      event: "wallet.updated",
      keyParts: [updated.id],
      payload: { walletId: updated.id, fields: ["name"] },
      undo: {
        op: "wallet.update",
        walletId: updated.id,
        before: { name: existing.name },
        after: { name: updated.name },
      },
    };
    return { wallet: updated, events: [event] };
  });
}
