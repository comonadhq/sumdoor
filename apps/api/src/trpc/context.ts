import type { Database } from "@sumdoor/db";
import type { ActivityDoor } from "@sumdoor/db/vocabularies";

import type { SpacePrincipal } from "../api/resolve-principal";
import type { Receiving } from "../services/inbox/ingest";
import type { EmailConfig } from "../services/notifications/transport";

export type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

export type EntryDoor = Exclude<ActivityDoor, "job" | "email">;

export type Context = {
  readonly database: Database;
  readonly requestId: string;
  readonly entryDoor: EntryDoor;
  readonly principal: SpacePrincipal | null;
  readonly internalKeyPresented: string | undefined;
  readonly receiving?: Receiving | undefined;
  readonly emailConfig?: EmailConfig;
  readonly internalApiKey: string | undefined;
  readonly encryptionKey: string | undefined;
  readonly evictCredential: (credentialHash: string) => void;
};

const NOOP_EVICT = () => {};

export function createContext(input: {
  readonly database: Database;
  readonly requestId: string;
  readonly entryDoor: EntryDoor;
  readonly principal: SpacePrincipal | null;
  readonly request: Request;
  readonly receiving?: Receiving | undefined;
  readonly emailConfig?: EmailConfig;
  readonly internalApiKey: string | undefined;
  readonly encryptionKey?: string | undefined;
  readonly evictCredential?: (credentialHash: string) => void;
}): Context {
  return {
    database: input.database,
    requestId: input.requestId,
    entryDoor: input.entryDoor,
    principal: input.principal,
    internalKeyPresented: input.request.headers.get("x-internal-key") ?? undefined,
    receiving: input.receiving,
    emailConfig: input.emailConfig,
    internalApiKey: input.internalApiKey,
    encryptionKey: input.encryptionKey,
    evictCredential: input.evictCredential ?? NOOP_EVICT,
  };
}
