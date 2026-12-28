import { bigintToSafeNumber as safe } from "./money/errors";
import { type Band, bands, type SankeyLink, type SankeyNode } from "./sankey-contract";

interface Amount {
  amount: bigint;
  ids: string[];
}

export interface Allocation extends Amount {
  band: Band | "income";
  category: string;
  merchant: string | null;
  allocationClass?: boolean;
}

interface Part extends Amount {
  key: string;
}

function group<T>(things: readonly T[], keyOf: (thing: T) => string) {
  const result = new Map<string, T[]>();
  for (const thing of things) {
    const key = keyOf(thing);
    const group = result.get(key);
    if (group) group.push(thing);
    else result.set(key, [thing]);
  }
  return result;
}

function total(parts: readonly Amount[]) {
  return parts.reduce((sum, part) => sum + part.amount, 0n);
}

function ids(parts: readonly Amount[]) {
  return [...new Set(parts.flatMap((part) => part.ids))].sort();
}

function byKey(a: Part, b: Part) {
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

function combine(key: string, parts: Amount[]): Part {
  return { key, amount: total(parts), ids: ids(parts) };
}

function net(parts: Allocation[], keyOf: (part: Allocation) => string) {
  const groups = group(parts, keyOf);
  const nets = [...groups].map(([key, rows]) => combine(key, rows)).sort(byKey);
  const credits = nets.filter((item) => item.amount < 0n);
  let offset = -total(credits);
  const positive: Allocation[] = [];
  for (const part of nets) {
    if (part.amount <= 0n) continue;
    const first = groups.get(part.key)?.[0];
    if (!first) throw new RangeError("missing allocation");
    const reduction = offset < part.amount ? offset : part.amount;
    offset -= reduction;
    if (reduction < part.amount) {
      positive.push({
        ...first,
        amount: part.amount - reduction,
        ids: reduction ? ids([part, ...credits]) : part.ids,
      });
    }
  }
  return positive;
}

function merchantParts(rows: Allocation[], cap: number) {
  const merchants = [...group(rows, (r) => r.merchant ?? "unresolved")].map(([key, items]) =>
    combine(key, items),
  );
  const known = merchants
    .filter((m) => m.key !== "unresolved")
    .sort((a, b) => (a.amount === b.amount ? byKey(a, b) : a.amount > b.amount ? -1 : 1));
  if (!known.length) return [];
  const shown = known.slice(0, cap);
  if (known.length > cap) shown.push(combine("other", known.slice(cap)));
  return shown.concat(merchants.filter((m) => m.key === "unresolved"));
}

function node(column: SankeyNode["column"], id: string, amount: bigint): SankeyNode {
  return { id, column, amountMinor: safe(amount) };
}

function link(source: string, target: string, part: Amount): SankeyLink {
  return { source, target, amountMinor: safe(part.amount), transactionIds: part.ids };
}

function connect(sources: Part[], sinks: Part[]) {
  const links: SankeyLink[] = [];
  let index = 0;
  let available = sources[0]?.amount ?? 0n;
  for (const sink of sinks) {
    let needed = sink.amount;
    while (needed > 0n) {
      const source = sources[index];
      if (!source || available <= 0n) throw new RangeError("unbalanced allocation");
      const amount = available < needed ? available : needed;
      links.push(
        link("source:" + source.key, "band:" + sink.key, { amount, ids: ids([source, sink]) }),
      );
      needed -= amount;
      available -= amount;
      if (available === 0n) available = sources[++index]?.amount ?? 0n;
    }
  }
  return links;
}

export function balancePeriod(
  entries: Allocation[],
  refundFxDelta: bigint,
  cap = Number.MAX_SAFE_INTEGER,
) {
  const income = entries.filter((row) => row.band === "income");
  const sources: Part[] = net(income, (r) => r.category).map((row) => ({
    ...row,
    key: "income:" + row.category,
  }));
  const refunds: Amount[] = [];
  const withdrawals: Amount[] = [];
  const positive: Allocation[] = [];
  const categories = group(
    entries.filter((r) => r.band !== "income"),
    (r) => r.category,
  );
  for (const [key, rows] of categories) {
    const part = combine(key, rows);
    if (part.amount < 0n) {
      const target = rows[0]?.allocationClass ? withdrawals : refunds;
      target.push({ ...part, amount: -part.amount });
    } else if (part.amount > 0n) {
      positive.push(...net(rows, (r) => r.band + ":" + (r.merchant ?? "unresolved")));
    }
  }
  if (refunds.length) sources.push(combine("refunds", refunds));
  const sinks: Part[] = [];
  const amounts: Record<Band, number> = {
    essential_regular: 0,
    discretionary_irregular: 0,
    fees_interest: 0,
    savings_investment: 0,
    loan_principal: 0,
  };
  const categoryNodes: SankeyNode[] = [];
  const merchantNodes: SankeyNode[] = [];
  const detail: SankeyLink[] = [];
  for (const band of bands) {
    const rows = positive.filter((r) => r.band === band);
    if (!rows.length) continue;
    const sink = combine(band, rows);
    amounts[band] = safe(sink.amount);
    sinks.push(sink);
    const categories = group(rows, (r) => r.category);
    for (const key of [...categories.keys()].sort()) {
      const items = categories.get(key) ?? [];
      const category = combine(key, items);
      const id = "category:" + band + ":" + key;
      categoryNodes.push(node("category", id, category.amount));
      detail.push(link("band:" + band, id, category));
      for (const merchant of merchantParts(items, cap)) {
        const target = "merchant:" + band + ":" + key + ":" + merchant.key;
        merchantNodes.push(node("merchant", target, merchant.amount));
        detail.push(link(id, target, merchant));
      }
    }
  }
  const incomeMinor = total(income);
  if (incomeMinor < 0n)
    sinks.push({ key: "income_reversal", amount: -incomeMinor, ids: ids(income) });
  const residual = total(sources) + total(withdrawals) - total(sinks);
  if (residual < 0n) withdrawals.push({ amount: -residual, ids: ids(entries) });
  if (withdrawals.length) sources.push(combine("from_savings_credit", withdrawals));
  if (residual > 0n) sinks.push({ key: "kept_in_accounts", amount: residual, ids: ids(entries) });
  const nodes = [
    ...sources.map((part) => node("source", "source:" + part.key, part.amount)),
    ...sinks.map((part) => node("band", "band:" + part.key, part.amount)),
    ...categoryNodes,
    ...merchantNodes,
  ];
  const links = [...connect(sources, sinks), ...detail];
  const summary = {
    incomeMinor: safe(incomeMinor),
    spendMinor: safe(
      BigInt(amounts.essential_regular) +
        BigInt(amounts.discretionary_irregular) +
        BigInt(amounts.fees_interest),
    ),
    refundsMinor: safe(total(refunds)),
    fromSavingsCreditMinor: safe(total(withdrawals)),
    keptInAccountsMinor: safe(residual > 0n ? residual : 0n),
    sourcesMinor: safe(total(sources)),
    sinksMinor: safe(total(sinks)),
    refundFxDeltaMinor: safe(refundFxDelta),
    bands: amounts,
  };
  return { nodes, links, summary };
}
