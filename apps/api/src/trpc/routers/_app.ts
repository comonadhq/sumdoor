import { buildRegistry } from "../../api/registry";
import { mcpDescriptors } from "../../api/translate";
import type { DeveloperToolDescriptor } from "../../services/access/api-keys";
import { router } from "../init";
import { accountsRouter } from "./accounts";
import { activitiesRouter } from "./activities";
import { categoriesRouter } from "./categories";
import { developerRouter } from "./developer";
import { documentsRouter } from "./documents";
import { duplicatesRouter } from "./duplicates";
import { exportRouter } from "./export";
import { fxRouter } from "./fx";
import { importsRouter } from "./imports";
import { inboxRouter } from "./inbox";
import { jobRouter } from "./job";
import { merchantsRouter } from "./merchants";
import { notificationsRouter } from "./notifications";
import { onboardingRouter } from "./onboarding";
import { profileRouter } from "./profile";
import { reconcileRouter } from "./reconcile";
import { reportsRouter } from "./reports";
import { rulesRouter } from "./rules";
import { searchRouter } from "./search";
import { tagsRouter } from "./tags";
import { transactionsRouter } from "./transactions";
import { transfersRouter } from "./transfers";
import { walletsRouter } from "./wallets";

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
  profile: profileRouter,
  developer: developerRouter(listRegisteredTools),
  accounts: accountsRouter,
  wallets: walletsRouter,
  reports: reportsRouter,
  categories: categoriesRouter,
  fx: fxRouter,
  transactions: transactionsRouter,
  transfers: transfersRouter,
  tags: tagsRouter,
  search: searchRouter,
  activities: activitiesRouter,
  export: exportRouter,
  rules: rulesRouter,
  job: jobRouter,
  /* lane: B */
  duplicates: duplicatesRouter,
  reconcile: reconcileRouter,
  imports: importsRouter,
  notifications: notificationsRouter,
  /* lane: C */
  inbox: inboxRouter,
  documents: documentsRouter,
  onboarding: onboardingRouter,
  merchants: merchantsRouter,
});

export type AppRouter = typeof appRouter;
