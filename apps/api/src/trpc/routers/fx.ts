import { doorError } from "../../api/errors";
import {
  CALCULATED_RATE,
  ECB_SOURCE,
  FX_CONVERT_INPUT,
  FX_CONVERT_READ,
  FX_RATE_INPUT,
  FX_RATE_READ,
  type FxAnswer,
  readFxConversion,
  readFxRate,
} from "../../services/fx/door-reads";
import { router, spaceProcedure } from "../init";

function answerOf<T>(answer: FxAnswer<T>): T {
  if (!answer.ok) throw doorError(answer.refusal);
  return answer.read;
}

export const fxRouter = router({
  ratesGet: spaceProcedure
    .meta({
      rest: { method: "GET", path: "/fx/rates", summary: "Read an FX rate" },
      mcp: {
        tool: "fx_rates_get",
        title: "Read an FX rate",
        description: `Reads how many units of quote one unit of base buys on a day, as a decimal string. A rate that is missing reads not_available with the reason missing_rate, never 1. ${ECB_SOURCE}. ${CALCULATED_RATE}.`,
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
      scope: "reports.read",
    })
    .input(FX_RATE_INPUT)
    .output(FX_RATE_READ)
    .query(async ({ ctx, input }) =>
      answerOf(await readFxRate(ctx.db, ctx.principal.spaceId, input)),
    ),
  ratesConvert: spaceProcedure
    .meta({
      rest: { method: "GET", path: "/fx/convert", summary: "Convert an amount" },
      mcp: {
        tool: "fx_rates_convert",
        title: "Convert an amount",
        description: `Converts an amount in minor units into another currency at the rate of a day, and gives the converted amount in minor units. An amount with no rate reads not_available with the reason missing_rate, never the same figure. ${ECB_SOURCE}. ${CALCULATED_RATE}.`,
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
      scope: "reports.read",
    })
    .input(FX_CONVERT_INPUT)
    .output(FX_CONVERT_READ)
    .query(async ({ ctx, input }) =>
      answerOf(await readFxConversion(ctx.db, ctx.principal.spaceId, input)),
    ),
});
