import type { Db } from "@sumdoor/db/queries/db";
import {
  createWallet,
  listWallets,
  lockWallet,
  updateWallet,
  type WalletRow,
} from "@sumdoor/db/queries/wallets";
import { z } from "zod";

import type { DomainEvent } from "../emission";
import { LEDGER_NAME, type Refused, UNDO_STALE, withNullUndo } from "./accounts";

export const WALLET = z.object({
  id: z.guid(),
  name: z.string(),
  institutionId: z.guid().nullable(),
});

export type Wallet = z.output<typeof WALLET>;

export const WALLETS_READ = z.discriminatedUnion("state", [
  z.object({ state: z.literal("ready"), data: z.array(WALLET) }),
  z.object({ state: z.literal("empty") }),
]);

export const WALLET_UPSERT = z.strictObject({ id: z.guid().optional(), name: LEDGER_NAME });

const UNDO_VALUES = z.strictObject({ name: z.string() });

const WALLET_UPDATE_UNDO = z.object({
  op: z.literal("wallet.update"),
  walletId: z.guid(),
  before: UNDO_VALUES,
  after: UNDO_VALUES,
});

export type WalletWritten =
  { readonly ok: true; readonly wallet: Wallet; readonly events: readonly DomainEvent[] } | Refused;

const walletOf = ({ id, name, institutionId }: WalletRow): Wallet => ({ id, name, institutionId });

export async function readWallets(db: Db, spaceId: string): Promise<z.output<typeof WALLETS_READ>> {
  const rows = await listWallets(db, spaceId);
  return rows.length === 0 ? { state: "empty" } : { state: "ready", data: rows.map(walletOf) };
}

export async function upsertWallet(
  db: Db,
  spaceId: string,
  { id, name }: z.output<typeof WALLET_UPSERT>,
): Promise<WalletWritten> {
  const written =
    id === undefined
      ? await createWallet(db, spaceId, { id: crypto.randomUUID(), name })
      : await updateWallet(db, spaceId, id, { name });
  if (written === null) return { ok: false, refusal: { code: "FORBIDDEN" } };
  return { ok: true, wallet: walletOf(written.wallet), events: written.events };
}

/** Restores the name that the `undo` of a `wallet.updated` event holds. */
export async function revertWalletChange(
  db: Db,
  spaceId: string,
  undo: unknown,
): Promise<WalletWritten> {
  const { walletId, before, after } = WALLET_UPDATE_UNDO.parse(undo);
  const stored = await lockWallet(db, spaceId, walletId);
  if (stored === null) return { ok: false, refusal: { code: "FORBIDDEN" } };
  if (stored.name !== after.name) return UNDO_STALE;
  const reverted = await upsertWallet(db, spaceId, { id: walletId, name: before.name });
  return reverted.ok ? { ...reverted, events: withNullUndo(reverted.events) } : reverted;
}
