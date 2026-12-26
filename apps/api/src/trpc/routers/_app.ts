import { buildRegistry } from "../../api/registry";
import { mcpDescriptors } from "../../api/translate";
import type { DeveloperToolDescriptor } from "../../services/access/api-keys";
import { router } from "../init";
import { accountsRouter } from "./accounts";
import { categoriesRouter } from "./categories";
import { developerRouter } from "./developer";
import { profileRouter } from "./profile";
import { reportsRouter } from "./reports";
import { tagsRouter } from "./tags";
import { transactionsRouter } from "./transactions";
import { walletsRouter } from "./wallets";

// TODO(B08/S1): Access reads Ledger's accountCount read contract (B07 Open question 44).
const NO_ACCOUNT_YET = { accountCount: () => Promise.resolve(0) };

let cachedTools: readonly DeveloperToolDescriptor[] | null = null;

function listRegisteredTools(): readonly DeveloperToolDescriptor[] {
  if (cachedTools !== null) return cachedTools;
  cachedTools = mcpDescriptors(buildRegistry(appRouter)).map((descriptor) => ({
    name: descriptor.name,
    title: descriptor.title,
    description: descriptor.description,
    scope: descriptor.scope,
  }));
  return cachedTools;
}

export const appRouter = router({
  profile: profileRouter(NO_ACCOUNT_YET),
  developer: developerRouter(listRegisteredTools),
  accounts: accountsRouter,
  wallets: walletsRouter,
  reports: reportsRouter,
  categories: categoriesRouter,
  transactions: transactionsRouter,
  tags: tagsRouter,
});

export type AppRouter = typeof appRouter;
