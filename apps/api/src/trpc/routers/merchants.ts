import {
  candidateInput,
  candidateResult,
  merchantCandidates,
} from "../../services/enrichment/read-contracts";
import { internalProcedure, router } from "../init";

export const merchantsRouter = router({
  candidates: internalProcedure
    .input(candidateInput)
    .output(candidateResult)
    .mutation(({ ctx, input }) => merchantCandidates(ctx.db, input)),
});
