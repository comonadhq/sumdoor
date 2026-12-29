import { doorError } from "../../api/errors";
import { requireScope } from "../../api/scope";
import { NET_WORTH_QUERY, NET_WORTH_READ, readNetWorth } from "../../services/insights/net-worth";
import { FLOW_QUERY, FLOW_READ, readFlow } from "../../services/insights/reports";
import { router, spaceProcedure } from "../init";

export const reportsRouter = router({
  sankey: spaceProcedure
    .meta({
      rest: { method: "GET", path: "/reports/sankey", summary: "Read money flow for a period" },
      mcp: {
        tool: "reports_sankey",
        title: "Read money flow",
        description:
          "Read allocations in Base currency minor units. Dates are inclusive. Defaults to the last complete month and the Space basis. Use accrual for purchase dates or cash for payment dates. State any coverage gaps. To inspect source Transactions, repeat the same period and basis with a link’s drill key and transactions.read.",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
      scope: "reports.read",
    })
    .input(FLOW_QUERY.default({}))
    .output(FLOW_READ)
    .query(async ({ ctx, input }) => {
      if (input.drill) requireScope(ctx.principal, "transactions.read");
      const answer = await readFlow(ctx.db, ctx.principal.spaceId, input);
      if (!answer) throw doorError({ code: "FORBIDDEN" });
      return answer;
    }),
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
          "Adds the current balance of every enabled asset Account, subtracts that of every enabled liability Account, and gives the total in the Base currency on asOf. Amounts are integers in minor units beside their currency. The reason of a partial answer is missing_rate or no_balance when the total leaves an Account out, because its currency has no exchange rate or its balance is not known. It is history_shallow when the total counts every Account, but the complete history of one starts after from or has no known start. Repeat the reason before you give a partial total. A total that is not known reads not_available, never 0.",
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
