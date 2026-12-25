import { NET_WORTH_QUERY, NET_WORTH_READ, readNetWorth } from "../../services/insights/net-worth";
import { router, spaceProcedure } from "../init";

export const reportsRouter = router({
  netWorth: spaceProcedure
    .meta({
      rest: {
        method: "GET",
        path: "/reports/net-worth",
        summary: "Read the net worth of the Space",
      },
      mcp: {
        tool: "reports_net_worth",
        title: "Read the net worth of the Space",
        description:
          "Adds the current balance of every enabled asset Account, subtracts that of every enabled liability Account, and gives the total in the Base currency on asOf. Amounts are integers in minor units beside their currency. The answer is partial when an Account has no balance, when its currency has no exchange rate, or when its history starts after from. Such an Account is left out of the total only where its balance or its rate is missing. Repeat the reason before you give a partial total. A total that is not known reads not_available, never 0.",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
      scope: "reports.read",
    })
    .input(NET_WORTH_QUERY.default({ range: "1Y" }))
    .output(NET_WORTH_READ)
    .query(({ ctx, input }) => readNetWorth(ctx.db, ctx.principal.spaceId, input)),
});
