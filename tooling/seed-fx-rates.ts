import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { ECB_HISTORY_URL, type EcbHistory, readEcbHistory } from "@sumdoor/api/fx/ecb-history";
import { rateDaysToWrite } from "@sumdoor/ledger/fx";
import { SEEDED_TODAY } from "@sumdoor/supabase";

const SUPABASE = resolve(import.meta.dir, "../packages/supabase/supabase");
const SEED_FILE = resolve(SUPABASE, "seed/lanes/c.sql");
const CURRENCIES_FILE = resolve(SUPABASE, "migrations/20261009100300_currencies_data.sql");
// Source: docs/product/blocks/B12.md, Contracts › Backfill.
const FIRST_SEEDED_PUBLICATION = "2025-10-31";

const FILE_HEADER = "-- Context: Ledger · Block: B12/S1 · Band: 25–29 · step 8 (seed)\n";
const GENERATED_PART =
  /-- Source: \S+eurofxref-hist\.zip[^\n]*\ndo \$fx_rates\$\n[\s\S]*?\n\$fx_rates\$;\n/;

export function currencyCodesOf(migration: string): ReadonlySet<string> {
  const [, rows = ""] = migration.split("insert into public.currencies ");
  const [currencies = ""] = rows.split(";\n");
  return new Set(
    Array.from(currencies.matchAll(/^ {2}\('([A-Z]{3})',/gm), ([, code = ""]) => code),
  );
}

export function renderSeed(history: EcbHistory, readOn: string): string {
  const days = rateDaysToWrite({
    publications: history.publications,
    runDate: SEEDED_TODAY,
    startDates: new Map(
      [...history.firstDates.keys()].map((quote) => [quote, FIRST_SEEDED_PUBLICATION]),
    ),
  });
  if (days[0]?.date !== FIRST_SEEDED_PUBLICATION || days.at(-1)?.date !== SEEDED_TODAY) {
    throw new Error(
      `The ECB history does not cover ${FIRST_SEEDED_PUBLICATION} to ${SEEDED_TODAY}`,
    );
  }
  const quotes = [...new Set(days.flatMap(({ rates }) => [...rates.keys()]))].sort();
  const lines = days.map(({ date, provider, rates }) => {
    const values = quotes.map((quote) => rates.get(quote) ?? "null").join(",");
    return `    (date '${date}', '${provider}', array[${values}])`;
  });
  return `-- Source: ${ECB_HISTORY_URL} read ${readOn} by \`bun tooling/seed-fx-rates.ts\`
do $fx_rates$
begin
  insert into public.fx_rates (date, base, quote, rate, provider)
  select day.date, 'EUR', quoted.quote, quoted.rate, day.provider
  from (values
${lines.join(",\n")}
  ) as day (date, provider, rates)
  cross join lateral unnest(
    array['${quotes.join("','")}'],
    day.rates
  ) as quoted (quote, rate)
  where quoted.rate is not null
  on conflict do nothing;
end
$fx_rates$;
`;
}

export function replaceSeed(file: string, seed: string): string {
  if (GENERATED_PART.test(file)) return file.replace(GENERATED_PART, () => seed);
  return `${file.trim() === "" ? FILE_HEADER : `${file.trimEnd()}\n\n`}${seed}`;
}

if (import.meta.main) {
  const history = await readEcbHistory({
    fetch,
    signal: AbortSignal.timeout(60_000),
    quotable: currencyCodesOf(readFileSync(CURRENCIES_FILE, "utf8")),
  });
  const seed = renderSeed(history, new Date().toISOString().slice(0, 10));
  writeFileSync(SEED_FILE, replaceSeed(readFileSync(SEED_FILE, "utf8"), seed));
}
