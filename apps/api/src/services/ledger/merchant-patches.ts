import { applyMerchantProposals } from "@sumdoor/db/queries/transactions";

import type { MerchantWriter } from "./read-contracts";

export const writeMerchantPatches: MerchantWriter = (db, spaceId, proposals) =>
  applyMerchantProposals(db, spaceId, proposals);
