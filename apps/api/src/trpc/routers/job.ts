import { doorError } from "../../api/errors";
import { JOB_INPUT, JOB_STATUS, readJob, spaceOfJob } from "../../services/ledger/job-status";
import { router, rowScoped } from "../init";

export const jobRouter = router({
  status: rowScoped(JOB_INPUT, spaceOfJob)
    .meta({
      scope: "transactions.read",
      rest: { method: "GET", path: "/jobs/{id}", summary: "Read the status of a job" },
      mcp: {
        tool: "job_status",
        title: "Read job status",
        description:
          "Read a rule_run, export, import or Base currency recompute by kind and id. For a completed export, each call issues a download link for up to 24 hours, until seven days after the request. Never share the link.",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
    })
    .output(JOB_STATUS)
    .query(async ({ ctx, input }) => {
      const answer = await readJob(ctx.db, ctx.principal.spaceId, input);
      if (!answer.ok) throw doorError(answer.refusal);
      return answer.data;
    }),
});
