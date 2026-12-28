import { notFound } from "next/navigation";

import { checkMerchantGovernance } from "../../../trpc/server";

export async function requireGovernance() {
  try {
    await checkMerchantGovernance();
  } catch {
    notFound();
  }
}
