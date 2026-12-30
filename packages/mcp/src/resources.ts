import {
  type McpServer,
  ProtocolError,
  ProtocolErrorCode,
  ResourceNotFoundError,
  ResourceTemplate,
} from "@modelcontextprotocol/server";
import { z } from "zod";

import type { McpDescriptor } from "./descriptors";
import { isToolVisible, MONEY_FLOW_PROMPT, SANKEY_TOOL } from "./guard";
import type { CreateSumdoorMcpServerParams } from "./server";

const noArgs = z.strictObject({});
const byId = z.strictObject({ id: z.guid() });
const fixedResources = [
  { uri: "sumdoor://profile", read: "profile_get", args: noArgs },
  { uri: "sumdoor://categories", read: "categories_list", args: noArgs },
];
const idResources = [
  { prefix: "sumdoor://accounts/", read: "accounts_get", args: byId },
  { prefix: "sumdoor://transactions/", read: "transactions_get", args: byId },
  { prefix: "sumdoor://merchants/", read: "merchants_get", args: byId, list: "merchants_search" },
  { prefix: "sumdoor://recurring/", read: "recurring_get", args: byId },
  { prefix: "sumdoor://debts/", read: "debts_get", args: byId },
];
const basis = z.enum(["accrual", "cash"]).optional();
const date = z.iso.date();

interface Prompt {
  readonly name: string;
  readonly reads: readonly [string, ...string[]];
  readonly description: string;
  readonly title?: string;
  readonly argsSchema: z.ZodObject;
  readonly followUp?: string;
}

const prompts: readonly Prompt[] = [
  {
    name: "monthly_review",
    reads: ["reports_cash_flow", "reports_spending_by_category"],
    description:
      "Compare income, outgoings and spending by Category for the selected month. Omit the start date for the last complete month.",
    argsSchema: z.strictObject({ from: date.optional(), basis }),
  },
  {
    name: MONEY_FLOW_PROMPT,
    reads: [SANKEY_TOOL],
    title: "Where did my money go?",
    description:
      "Ask where money went for a period and basis. Use last month for the previous complete month in the User’s time zone.",
    argsSchema: z.strictObject({
      period: z.enum(["last month", "month", "quarter", "year", "custom", "this_month"]).optional(),
      from: date.optional(),
      to: date.optional(),
      basis,
    }),
  },
  {
    name: "subscription_audit",
    reads: ["recurring_list"],
    followUp: "recurring_get",
    description:
      "Review Recurring series for subscriptions. Compare cadence, evidence and amounts. Use recurring_get for details and flag uncertain suggestions.",
    argsSchema: noArgs,
  },
  {
    name: "debt_payoff_plan",
    reads: ["debts_payoff_plan"],
    description:
      "Compare payoff dates and interest for the available plans. State the assumptions behind each projection.",
    argsSchema: noArgs,
  },
  {
    name: "trip_recap",
    reads: ["trips_get"],
    description: "Summarise this Trip by date and currency. Identify the largest expenses.",
    argsSchema: byId,
  },
  {
    name: "duplicate_cleanup",
    reads: ["duplicates_find"],
    description:
      "Explain the evidence for each Duplicate candidate and flag uncertain matches for review.",
    argsSchema: noArgs,
  },
  {
    name: "reconcile_statement",
    reads: ["reconcile_status"],
    description:
      "Explain the Reconciliation status and any remaining difference from the statement balance.",
    argsSchema: byId,
  },
  {
    name: "net_worth_check",
    reads: ["reports_net_worth"],
    description:
      "Explain net worth in the Base currency at the report date. State any missing balances, rates or history first.",
    argsSchema: z.strictObject({ range: z.literal("1Y").optional() }),
  },
  {
    name: "tax_year_pack",
    reads: ["reports_cash_flow", "reports_fees_and_interest"],
    description:
      "Summarise cash flow, fees and interest for the supplied inclusive Tax year dates. Separate actual fees from estimates.",
    argsSchema: z.strictObject({ from: date, to: date }).refine(({ from, to }) => from <= to),
  },
];

function requiredReads(prompt: Prompt) {
  return prompt.followUp ? [...prompt.reads, prompt.followUp] : prompt.reads;
}

export function catalogueDependencies(
  method: unknown,
  params: Record<string, unknown>,
  reports: ReadonlyMap<string, McpDescriptor>,
): readonly string[] {
  if (method === "prompts/get") {
    const prompt = prompts.find((p) => p.name === params.name);
    return prompt ? requiredReads(prompt) : [];
  }
  if (method !== "resources/read" || typeof params.uri !== "string") return [];
  const uri = URL.parse(params.uri)?.href;
  if (!uri) return [];
  const name =
    fixedResources.find((r) => r.uri === uri)?.read ??
    idResources.find((r) => uri.startsWith(r.prefix))?.read ??
    reports.get(uri)?.name;
  return name ? [name] : [];
}

export interface IdResource {
  readonly uriTemplate: `${string}/{id}`;
  readonly readTool: string;
  readonly listTool: string;
  readonly entries: (result: unknown) => readonly { id: string; name: string }[];
}

const MIME_TYPE = "application/json";

export function registerIdResource(
  server: McpServer,
  resource: IdResource,
  params: CreateSumdoorMcpServerParams,
) {
  const { descriptors, principal, execute, translateError } = params;
  const visibleQuery = (name: string) =>
    descriptors.find(
      (tool) =>
        tool.name === name && tool.annotations.readOnlyHint && isToolVisible(tool, principal),
    );
  const read = visibleQuery(resource.readTool);
  if (!read) return;
  const search = visibleQuery(resource.listTool);
  const list = async () => {
    if (!search) return { resources: [] };
    try {
      const result = await execute(search, {});
      const text = result.content[0]?.text;
      if (result.isError || text === undefined) throw new Error("Missing resource list");
      const resources = resource.entries(JSON.parse(text)).map(({ id, name }) => ({
        name,
        uri: resource.uriTemplate.replace("{id}", encodeURIComponent(id)),
      }));
      return { resources };
    } catch (error) {
      translateError(error, search);
      throw new ProtocolError(ProtocolErrorCode.InternalError, "Resource list unavailable");
    }
  };
  server.registerResource(
    read.name,
    new ResourceTemplate(resource.uriTemplate, { list }),
    { title: read.title, description: read.description, mimeType: MIME_TYPE },
    async (uri, { id }) => {
      if (!isToolVisible(read, principal) || !z.guid().safeParse(id).success)
        throw new ResourceNotFoundError(uri.href);
      try {
        const result = await execute(read, { id });
        const text = result.content[0]?.text;
        if (result.isError || text === undefined) throw new Error("Missing resource");
        return { contents: [{ uri: uri.href, mimeType: MIME_TYPE, text }] };
      } catch (error) {
        const { code } = translateError(error, read);
        if (code === "INTERNAL")
          throw new ProtocolError(ProtocolErrorCode.InternalError, "Resource unavailable");
        throw new ResourceNotFoundError(uri.href);
      }
    },
  );
}
