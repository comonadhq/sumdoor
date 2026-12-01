# 0021 — Cost basis is per-country data applied by one pure function over the full trade history in the tax currency; prices resolve through manual, Provider and one licence-gated vendor source; quote units such as GBX are normalised once at ingest

- **Status:** Proposed · lands B27
- **Date:** 2026-10-08
- **Deciders:** Alex (owner; decided by delegation 2026-10-08)
- **Implements:** D31 (Investments V1: Lots, cost basis pluggable, UK Section 104 default), D19 (money in minor units with a dated FX rate), D35 (multi-market from day one, rules as data), D68 (nothing stored without a purpose), D69 (markets and Providers are data, not code); DZ-80 (G8, #159)
- **Builds on:** 0003 (minor units, `fx_rates`, `round_half_even`), 0005 (job payloads carry IDs only; the shared `db` limit; per-runtime secrets), 0008 (Provider interface v2, `getHoldings?`), 0009 (globals written only by seed, the superadmin door or system jobs), 0012 (`country_profiles`, `account_wrappers.tax`, the GBX exponent shift)
- **Context:** Investments (owner) · Ledger · Platform

> **Amended 2026-10-21 by B03/S1 — the delegated decisions are cited as decision-log rows.** This record cited `D80` as a plan decision. The plan table of `docs/product/decision-log.md` §1 ends at D72, so a reader who trusted it looked for a plan decision that does not exist. Each citation now reads `DZ-80`, the decision-log row, as ADR 0010 D8 asks. Source: B03/S1, PR #296, the `adr citations` leg.

## Context

**What:** how Sumdoor computes the cost of what the owner sold and of what they still hold — which matching rule applies for which country, asset class and date, which currency the computation runs in, what a trade must carry for the result to be exact, what a Security is, and where its prices come from. **Why:** D31 fixed the UK Section 104 pool as a pure function over the full trade history but left cost basis "pluggable"; Sumdoor is multi-market from day one (D35), and the rules differ by country in ways that change the number — one pool across all of a taxpayer's holdings in the UK, first in, first out per depot in Germany, a weighted average in France and Canada, a 28-day backward match in Ireland, per-account first in, first out with an average option for funds in the US. A rule written into TypeScript makes each new market a code change and silently rewrites past figures when it is edited; a price from an unlicensed source cannot be shown; and a London price quoted in pence and read as pounds is a hundredfold error. **How:** keep each country's rule as effective-dated global data; derive pools, open Lots and Disposals with one pure function over the full trade history, converting each trade at its own date into the tax currency; carry quantity and price as exact decimals and the settlement consideration in minor units; model a Security as one listing with its quote unit, shifted once at ingest; and resolve prices through ranked sources, where a vendor is enabled only with a licence on record.

Verified today:

| Fact | Where | Consequence |
|---|---|---|
| UK share identification matches a disposal first with acquisitions on the same day, then with acquisitions in the following 30 days (earliest disposal first), then with the Section 104 holding; all same-day acquisitions count as one, as do all same-day disposals; shares are matched only within the same capacity; cryptoassets follow the same rules with one pool per type of token, one computation per calendar day, and non-fungible tokens are not pooled | HMRC HS284 (Shares and Capital Gains Tax); HMRC Cryptoassets Manual CRYPTO22200 | GB `section_104`, taxpayer scope, `{same_day: true, forward_days: 30}` (§D1); same-day aggregation and capacity in the pool key (§D2); a non-fungible token is never a fungible Security (§D4) |
| A gain on gilt-edged securities and on qualifying corporate bonds is not a chargeable gain | Taxation of Chargeable Gains Act 1992 s.115(1) | no GB `bonds` row: bonds fall back to `average`, account scope, `reportable = false` (§D1); a gilt sale is a non-reportable fixture |
| ISA investments are held in a separate capacity from the investor's other holdings, and an investment that leaves the account to be held by the investor is treated as disposed of and reacquired at market value | Individual Savings Account Regulations 1998 (SI 1998/1870) reg. 34 | capacity is part of the pool key; a `transfer` that changes capacity is refused (`transfer_changes_tax_capacity`) and recorded as a sale and a purchase at market value (§D2) |
| A gain on an asset bought or sold in a foreign currency is computed in sterling: the cost at the rate on the acquisition date and the proceeds at the rate on the disposal date, never a gain computed in the foreign currency and converted once; any reasonable rate applied consistently is accepted | HMRC Capital Gains Manual CG78310 | each trade converts at its own date through `fx_rates_on` into the tax currency, and ECB reference rates stay the one rate source (§D2, ADR 0003 D3) |
| US basis of covered securities is determined account by account; shares not adequately identified are treated as first acquired, first sold; average basis is allowed for regulated investment company (fund) shares; from 1 January 2025 digital assets are identified per account as well | 26 U.S.C. §1012(c)(1); 26 CFR 1.1012-1(c)(1)(i), (e)(1)(i), (e)(10)(i) and (j) | US rows `fifo`, account scope, `specific_id` allowed; funds also allow `average`; crypto from `effective_from 2025-01-01` (§D1) |
| Securities sold out of collective safe custody are deemed sold first in, first out, applied to each depot, a sub-depot counting as a depot; the customer's instruction on which securities to sell is irrelevant for tax | BMF letter of 14 May 2025 (Abgeltungsteuer), Rn. 97–98; §20 Abs. 4 Satz 7 EStG | DE shares and funds `fifo`, account scope, `allowed_methods = {fifo}` — never `specific_id` (§D1) |
| The acquisition price of fungible securities of one kind is their weighted average acquisition price (prix moyen pondéré) | BOFiP BOI-RPPM-PVBMI-20-10-20-40 §20 and §40 | FR shares and funds `average`, account scope (§D1) |
| Shares are identified first in, first out; shares disposed of within four weeks of acquiring shares of the same class are matched with those acquisitions, and a loss on them is restricted | Revenue (Ireland), guidance on disposals of shares | IE shares `fifo`, taxpayer scope, `{backward_days: 28, backward_order: 'lifo'}` (§D1); the loss restriction is not modelled, because v0 computes no tax (§D7) |
| Homogeneous securities are deemed transferred in the order acquired, first in, first out, across the taxpayer's holdings | Ley 35/2006 (IRPF) art. 37.2, read through a secondary source | ES shares and funds `fifo`, taxpayer scope (§D1); the row's `source_url` is checked against the BOE text before ES is offered |
| The adjusted cost base of identical properties is their average cost, recomputed at each acquisition, across the taxpayer's holdings | Canada Revenue Agency, "Identical properties" | CA shares, funds and crypto `average`, taxpayer scope (§D1); registered plans pool alone through their wrapper (§D2) |
| EOD Historical Data sells end-of-day prices by plan, and its terms tie display and redistribution of the data to the plan bought; its EUFUND exchange lists about 74,000 European fund tickers, and which plan includes it is ambiguous | EODHD pricing page, terms and conditions, EUFUND exchange page | the vendor row is seeded `enabled = false` and enabled only with a `licence_ref` for a plan whose terms cover display in Sumdoor (§D5); `price_sources.exchanges` limits the catalogue sync (§D8); T12 picks the plan |
| CoinGecko's API plans differ in call limits and licence terms, and its free plan requires attribution | CoinGecko API pricing page | a crypto price vendor is one `price_sources` row like any other, with `attribution` stored and `licence_ref` required before it is enabled (§D5) |
| Plaid Investments returns holdings with an institution-reported `cost_basis` that may be null, Securities with `ticker_symbol`, `market_identifier_code` and either `iso_currency_code` or `unofficial_currency_code`, and investment transactions | Plaid API reference (Investments) | Securities match by `ticker_symbol` + `market_identifier_code`; a holding in an `unofficial_currency_code` is `not_available`; Provider cost data is a hint, never the computation (§D6) |
| Account information services concern payment accounts accessible online; an account that cannot be used for payment transactions to third parties is generally not a payment account | FCA Perimeter Guidance PERG 15.3 (Sumdoor's inference) | Salt Edge `nature = investment` Accounts give a balance only in V1 (§D6), and the investment Doors stay information — realised gains with no tax due and no recommendation (§D7) |

Decision sentences (DZ-80): "Investments V1 (B27). Cost basis is data: global `cost_basis_rules(…)`, read for `spaces.home_country` at each Disposal's date. … `costBasis()` in `packages/finance-math` derives pools, open Lots and Disposals from the full trade history in the tax currency (`country_profiles.currency_default` of `home_country`), each trade at its own date via `fx_rates_on`: a missing rate gives `partial`, missing acquisitions `not_available`. Accounts whose wrapper has `tax.growth ≠ taxable`, and `kind = pension`, pool alone and never report. Doors compute on read; `investments.recompute_pools` rebuilds `lots` whole. Trades: `amount_minor` ≥ 0 is the authoritative settlement consideration; `qty`/`price numeric(38,18)` cross Doors as decimal strings (`big.js`); new kind `cost_adjustment`; integer split ratios; `voided_at`, `import_id`. A Security is one listing (ISIN, MIC, ISO `currency` with an ECB series, `price_currency`, `price_exponent_shift`), global or Space-private; crypto is a fungible Security priced in fiat. Prices are major units, shifted once at ingest; the latest date ≤ d wins, ties by `price_sources.priority` (manual, Plaid, vendor). T12 picks the vendor (EODHD expected), enabled only with a `licence_ref`; catalogue rows come from a weekly system sync; a close moving ≥ 50× is held for review. V1 ingestion: manual sheet, trade CSV import, Valuations; Plaid sandbox; Salt Edge balances. Realised gains v0, no tax."

Terms this record introduces (glossary rows follow it): **Cost-basis rule**, **Disposal**, **Price source**, **Quote unit** and **Tax currency**; it rewords **Security**, **Trade**, **Lot**, **Pool** and **External flow**.

## Decisions

### D1 — Cost basis is per-country data: `cost_basis_rules`

Implements D31, D35, DZ-80. `cost_basis_rules` is a global table in Investments' band `75–79`, written only by seed (B10's generator, `cost_basis_rules.yaml`) or the superadmin door (ADR 0009 D6), each column with its purpose comment:

- `country_code char(2)`, `asset_class` (`shares|funds|bonds|crypto`), `method` (`section_104|fifo|average|specific_id`), `allowed_methods text[]`, `scope` (`taxpayer|account`), `matching jsonb {same_day bool, forward_days int, backward_days int, backward_order 'lifo'}`, `reportable bool`, `source_url`, `effective_from`, `effective_to`.
- Unique on `(country_code, asset_class, effective_from)`.

Seeds — every seeded row is `reportable = true`, `allowed_methods` holds only `method` unless the row says otherwise, and `effective_from` is the date its `source_url` gives:

| Country | Asset classes | Method | Allowed | Scope | Matching |
|---|---|---|---|---|---|
| GB | shares, funds, crypto | `section_104` | `section_104` | taxpayer | `{same_day: true, forward_days: 30}` |
| US | shares | `fifo` | `fifo`, `specific_id` | account | — |
| US | funds | `fifo` | `fifo`, `specific_id`, `average` | account | — |
| US | crypto (`effective_from 2025-01-01`) | `fifo` | `fifo`, `specific_id` | account | — |
| DE | shares, funds | `fifo` | `fifo` | account | — |
| FR | shares, funds | `average` | `average` | account | — |
| ES | shares, funds | `fifo` | `fifo` | taxpayer | — |
| IE | shares | `fifo` | `fifo` | taxpayer | `{backward_days: 28, backward_order: 'lifo'}` |
| CA | shares, funds, crypto | `average` | `average` | taxpayer | — |

- A missing row, every `bonds` class included, means `average`, account scope, `reportable = false`, with output reason `no_cost_basis_rule`.
- The rule is chosen by `spaces.home_country` and the Disposal's date. A pool whose history spans two rules gives `partial` with reason `rule_transition` for the Disposals after the change.
- The tax currency is `country_profiles.currency_default` of `home_country`, falling back to `spaces.base_currency`.

### D2 — One pure function derives pools, open Lots and Disposals

Implements D31, D19, DZ-80. `costBasis({rules, trades, selections, rates, taxCurrency})` in `packages/finance-math`, pure — no I/O, no clock.

- Pool key:
  - taxpayer scope: `(coalesce(isin, security_id), capacity)`, where capacity is `taxable` for reportable Accounts, else the Account id;
  - account scope: `(account_id, coalesce(isin, security_id))`.
- Same-day acquisitions count as one, and so do same-day disposals.
- Matching order: same day, then `forward_days` (earliest disposal first), then `backward_days` (LIFO), then the method.
- Fees and adjustments:
  - buy fees add to cost and sell fees reduce proceeds;
  - a `cost_adjustment` changes pool cost;
  - a `split` multiplies quantity by `split_numerator/split_denominator` and leaves cost unchanged;
  - `transfer` legs paired by `transfer_group_id` carry their acquisition dates and cost;
  - a `transfer` that changes capacity is refused with reason `transfer_changes_tax_capacity`; the User records a sale and a purchase at market value on the date instead (ISA Regulations reg. 34).
- Rounding: a Disposal's cost is `round_half_even(pool_cost × qty / pool_qty)` in tax-currency minor units, and the remainder stays in the pool (ADR 0003 D2).
- FX: each trade converts at its own date through `fx_rates_on`; there is no conversion when the settlement currency is the tax currency.
- Missing data:
  - a missing rate gives `partial` with reason `fx_missing`;
  - a quantity beyond the matched acquisitions gives `not_available` with reason `acquisitions_missing` — never a Disposal against zero cost.
- Reportable means the wrapper's `tax.growth = taxable`, or no wrapper and `kind ≠ pension` (ADR 0012 D7). A null wrapper on an `investment` or `crypto` Account is flagged `assumed_taxable`.
- `accounts.cost_basis_method` applies only to pools whose rule lists it in `allowed_methods` with scope `account`.
- Outputs:
  - pools;
  - open Lots;
  - Disposals: `{date, securityId, qty, proceedsMinor, costMinor, gainMinor, currency, matchedBy same_day|forward|backward|pool|lot|average, reportable, taxYear, state}`.
- Doors call it on read. `lots` is materialised whole per pool key by `investments.recompute_pools`, for `fifo` and `specific_id` pools only, for B31's export and SQL readers; it is never edited and never read back as an input.

### D3 — A trade carries the authoritative settlement consideration and exact decimals

Implements D19, DZ-80.

- Columns: `account_id`, `security_id`, `kind`, `date`, `qty numeric(38,18)`, `price numeric(38,18)` (major units of the Security's currency), `amount_minor` + `currency`, `fee_minor`, `fee_currency`, the ADR 0003 snapshot columns, `split_numerator`, `split_denominator`, `transfer_group_id`, `import_id`, `provider_ref`, `voided_at`.
- `amount_minor` is the settlement consideration excluding fees, in the settlement currency. It is ≥ 0 for every kind except `cost_adjustment`, where it is signed. It is authoritative: `qty × price` is a cross-check, never the cost.
- Kinds: `buy|sell|dividend|dividend_reinvested|contribution_external|fee|split|transfer|cost_adjustment`.
- Check constraints: positive integer split ratios; `qty = 0` for a `cost_adjustment`.
- `qty` and `price` cross every Door as decimal strings and are computed with `big.js`, never as a JS number.
- A voided trade is ignored by every reader and never deleted.
- `trade_lot_selections(sell_trade_id, buy_trade_id, qty)` records specific-ID choices only.

### D4 — A Security is one listing with its quote unit

Implements D35, DZ-80.

- A Security is one listing: `space_id` (null means the catalogue), `name`, `type` (`stock|etf|fund|bond|crypto|other`), and `asset_class`, generated: stock → shares, etf and fund → funds, bond → bonds, crypto → crypto, other → null.
- Further columns: `isin`, `ticker`, `mic` (ISO 10383), `currency` (ISO 4217, with an ECB series, else refused), `price_currency char(3)` (the quote unit, not a foreign key to `currencies`; GBp is normalised to GBX), `price_exponent_shift smallint` (0–4) and `source_codes jsonb`.
- Unique on `(isin, mic, currency) where space_id is null`.
- A Space-private Security is visible only to its Space and never promoted into the catalogue.
- Crypto is a fungible Security priced in fiat. `currencies` holds no crypto row.

### D5 — Prices resolve through ranked sources; a vendor needs a licence on record

Implements D69, DZ-80.

- `security_prices(security_id, space_id, date, price numeric(38,18), source → price_sources.code, held bool default false)`, unique nulls not distinct on `(security_id, space_id, date, source)`. A price is in major units of the Security's `currency`, shifted once at ingest by `price_exponent_shift`.
- `price_sources(code, kind manual|provider|vendor, priority, exchanges text[] (null means all), enabled, licence_ref, attribution, source_url)`, with check `kind <> 'vendor' or not enabled or licence_ref is not null`.
- Seeds (`price_sources.yaml`): manual 10, plaid 20, and the T12 vendor 30 with `enabled = false`. The `fake` source is seeded in local and preview only.
- `price_on(space, security, d)`:
  - takes the latest date ≤ d with `held = false`, ties broken by ascending priority;
  - Space rows are visible only to their own Space;
  - a price older than 7 days gives `partial` with reason `price_stale`;
  - carry-forward happens on read and is never stored.
- Unit-flip guard:
  - a vendor or Provider close at ≥ 50× or ≤ 1/50 of the last resolved price is stored with `held = true` until a Platform Admin releases it or fixes the shift through the superadmin door (ADR 0009 D6);
  - the guard is skipped when the vendor reports a split for that date;
  - the manual Door asks for a confirm token instead.

### D6 — V1 ingestion is manual first, with Provider data as hints

Implements D31, D69, DZ-80.

- The manual sheet, the trade CSV import (`investments_trades_import`) and Valuations.
- Plaid on sandbox only: Securities match by `ticker_symbol` + `market_identifier_code`; holdings in an `unofficial_currency_code` are `not_available`; `cost_basis` and `tax_lots` are hints only, never inputs to §D2.
- Salt Edge `nature = investment` gives a balance only.

### D7 — Doors

Implements D21, DZ-80. Scope `investments.read`: `investments_disposals` — per-Disposal rows plus per-`tax_year` totals in the tax currency, with no tax due, allowance, rate or loss carry-forward. Scope `investments.write`: `investments_trades_update`, `investments_trades_void` (destructive, confirm token), `investments_prices_set`, `investments_cost_basis_set`, `investments_trades_import` and `securities_create` (Space-private). Every one is a registry Door on all four doors (ADR 0006), and every amount it returns names its state (`ready`, `partial` or `not_available`) and reason.

### D8 — Jobs

Implements DZ-80 and ADR 0005 D1–D4, D6. `investments.catalog_sync` (weekly, limited to `price_sources.exchanges`), `investments.prices_daily` (held Securities only), `investments.prices_backfill`, `investments.recompute_pools` and `investments.value_holdings`. Payloads carry IDs only and every task uses the shared `db` limit; the vendor token lives only in the Fly API behind `internalProcedure`, never in Trigger.

## Consequences

- Easier: a new market's cost basis is a reviewed seed row with a source, never a code change; a corrected trade recomputes every later Disposal without a migration, because nothing is accumulated; one function serves the Doors, the export and the goldens.
- Harder: every read of Disposals replays the full history of the pools it touches, so B27's perf pass bounds it; the vendor stays off until T12 lands a licence; a market without a row reports nothing until its row is sourced.
- Forbidden: a method, window or country in code; an incremental pool; a quantity or price as a JS number; an enabled vendor without `licence_ref`; a Space price in a global row; a shift applied at read; a second rate source.
- Migrations (B27, band `75–79`): `cost_basis_rules`, `securities` as §D4, `security_prices`, `price_sources`, `trades` as §D3, `trade_lot_selections`, `lots`; seeds through B10's generator.
- Tests that prove it:
  - `packages/finance-math/cost-basis.test.ts`, with fixtures from HS284, CRYPTO22200, the BMF depot rule, BOFiP's PMP, the CRA ACB, the US per-account rule, the IE four-week rule, a gilt sale (non-reportable), `acquisitions_missing` and `rule_transition`;
  - `I25_cost_basis_full_history` (a pool equals the fold of its full history after any edit, void or insert);
  - `I26_price_resolution` (latest date ≤ d, priority ties, `held` rows skipped, Space rows isolated);
  - pgTAP `security_prices_space_isolation` and `price_sources_vendor_needs_licence`.

## Alternatives considered

- **UK Section 104 for every country, with other methods later.** Rejected: D35 forbids a market default in code, and a US, German or French owner would see a wrong cost from day one.
- **The method in TypeScript, keyed by country.** Rejected: every rule change is a deploy that silently rewrites past Disposals; a dated row with a `source_url` is reviewable and keeps history.
- **Incrementally maintained pools and Lots as the source of truth.** Rejected: an edit, a void or a late import would need compensating rows; D31 already chose a pure function over the full history.
- **Provider cost basis or tax lots as the computation.** Rejected: they are institution-reported, often null, and blind to holdings at other institutions and to the taxpayer-scope rules.
- **Compute the gain in the trade currency and convert once.** Rejected: CG78310 requires each leg in sterling at its own date; the same holds in every seeded market.
- **Quantities and prices as JS numbers, or price as minor units.** Rejected: fund and crypto quantities need 18 decimals and sub-minor prices; `amount_minor` stays the authoritative money (D19).
- **GBX as a currency row.** Rejected: GBX is a quote unit of GBP, and a `currencies` row would let it into balances; one shift at ingest keeps it out.
- **Crypto as `currencies` rows.** Rejected: it would leak into FX, Envelopes and balances; a fungible Security priced in fiat keeps it in Investments.
- **Several price vendors at once, or a free tier without a licence.** Rejected: one licence-gated vendor (T12) with ranked manual and Provider sources covers V1, and an unlicensed price cannot be displayed.

## Open questions

- T12 — which vendor and plan (EODHD expected) and its `licence_ref`; default: the vendor row stays `enabled = false` and prices come from the manual and Plaid sources.
- R18 — price coverage and quote units: whether the vendor prices UK funds that carry only an ISIN, and each exchange's quote unit; default: such funds are valued by manual Valuations, and B27/S7 waits on R18 with T12.
- Allowance headroom (DZ-78 gate f): whether showing the remaining ISA allowance is advice; default: totals per `tax_year` and `allowance_group`, no headroom copy until a market review clears it.
- US broker digital-asset identification relief (IRS Notice 2026-20, unverified): whether it changes the US crypto row before 2026 year-end; default: the seeded row stands until the notice is verified.
