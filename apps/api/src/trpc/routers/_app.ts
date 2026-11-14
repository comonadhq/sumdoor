import { router } from "../init";
import { profileRouter } from "./profile";

// TODO(B08/S1): Access reads Ledger's accountCount read contract (B07 Open question 44).
const NO_ACCOUNT_YET = { accountCount: () => Promise.resolve(0) };

export const appRouter = router({
  profile: profileRouter(NO_ACCOUNT_YET),
});

export type AppRouter = typeof appRouter;
