# R12 — Plaid Recurring in the UK on PAYG; Salt Edge subscription-intelligence API exposure

**What:** Checks whether Nech can get provider-detected recurring streams ("hints") for B20 from Plaid's Recurring Transactions and from Salt Edge's April 2026 "subscription intelligence", and on what commercial terms.
**Why:** B20 (recurring, bills calendar, reminders) is planned with provider hints that are "never the sole source". Whether those hints exist in UK production decides how much of the hint seam gets built in W3, and what goes into the T9/R17 Plaid contract and the R2 Salt Edge quote.
**How:** Read Plaid's billing, Transactions, API reference, Sandbox and error docs and its per-country support article, plus Salt Edge's v6 guides, API reference, Swagger, changelog, product page and April 2026 blog post. All were read on 2026-10-08. Prior research was used only for leads.

## Answer

**Plaid: no, and not on PAYG.** Recurring Transactions (`/transactions/recurring/get`) is an add-on to Transactions. Plaid sells it in the US, Canada and the UK. In every one of those countries, access needs a product-access request or a request through your account manager. The bigger blocker is the plan. Plaid offers only Custom plans to a customer based in the UK, or to one serving UK end users. So PAYG is not available to Comonad Limited at all. The free Trial plan covers only US and Canadian teams, and Recurring is not on its product list. In practice, Plaid Recurring for UK Items means a **Custom contract that names the Recurring add-on**. It is billed as its own monthly subscription per Item. This confirms D47 and makes the "Plaid PAYG" line in D17 unreachable.

**Salt Edge: no new API. Recurring detection exists only as a paid report.** "Subscription intelligence" comes from a 30 April 2026 blog post that promotes an industry report. As of 2026-10-08 there is no changelog entry, endpoint or field for it, and the transactions in the v6 Account Information (AIS) API carry no recurring flag. The only recurring detection you can reach through the API is the **Financial Insights report** (`/api/v6/reports`, `streams.regular[]`). It is a sales-quoted add-on, runs asynchronously in batches, is aimed at lenders, and already existed in v5.

**What this decides:** In B20, Nech's own detector is the only V1 source in UK production. The hint seam stays optional and is built for Plaid only: a sandbox fixture in B13 now, and production in B32 only if the D47 contract includes Recurring. Salt Edge gets no hint adapter in V1.

## Findings

1. **Plans and geography.** Plaid has four plans: Trial, Pay-as-you-go, Growth and Custom. Its billing page says: "For customers based in the EU or UK, or who will be serving end users based in the EU or UK, only Custom plans are offered." Neither PAYG nor Growth publishes a price list. Their rates appear only on the last page of the Production request form. ([Plaid billing](https://plaid.com/docs/account/billing/), 2026-10-08)
2. **Recurring is an add-on that always needs a request.** The Transactions docs say `/transactions/recurring/get` "is available as an add-on for Transactions customers in the US, Canada, and UK and is supported by all the same institutions in those countries that support the Transactions product. To request access to this endpoint, submit a product access request … or contact your Plaid account manager." The API reference repeats this. It also says the endpoint works only on Items already initialised with Transactions. ([Transactions intro](https://plaid.com/docs/transactions/); [API reference](https://plaid.com/docs/api/products/transactions/#transactionsrecurringget), 2026-10-08)
3. **Billing model.** Plaid lists Recurring Transactions as a separate subscription-fee product alongside Transactions. Each Item is charged monthly while its `access_token` is valid, including while the Item is in an error state. Charges are by UTC calendar month with no proration, and stop only on `/item/remove` or if the user revokes access. After an upgrade, an account keeps only the products it explicitly requested. ([Plaid billing](https://plaid.com/docs/account/billing/), 2026-10-08)
4. **Trial and Limited Production.** The free Trial plan applies to US/Canadian teams created on or after 15 April 2026. Its product list includes Transactions but not Recurring. Limited Production did include Recurring, but Trial has replaced it for new teams. ([billing](https://plaid.com/docs/account/billing/); [Sandbox overview](https://plaid.com/docs/sandbox/), 2026-10-08)
5. **Sandbox.** Plaid describes the Sandbox as "free and fully-featured". It also says "most products" work there without extra configuration, while some need to be enabled. Recurring test data is available through `user_transactions_dynamic` (six months of recurring transactions) and the persona users `user_ewa_user`, `user_yuppie` and `user_small_business` (three months, "some" recurring), but the docs frame this as "If you are using the Recurring Transactions add-on…". `INVALID_PRODUCT` covers an endpoint "not enabled for your account in the environment". Recurring is not a Link product: the `/link/token/create` reference does not list `recurring_transactions` among the `products` values it shows, and the endpoint works on any Item initialised with `transactions`. Neither page forbids passing it outright. ([Sandbox](https://plaid.com/docs/sandbox/); [Transactions](https://plaid.com/docs/transactions/); [Invalid-input errors](https://plaid.com/docs/errors/invalid-input/); [Link API](https://plaid.com/docs/api/link/), 2026-10-08)
6. **Stream shape.** Each stream has these fields:
   - `stream_id`, `account_id`, `merchant_name`, `description`, `personal_finance_category`.
   - `first_date`, `last_date`, `predicted_next_date`.
   - `frequency`: WEEKLY, BIWEEKLY, SEMI_MONTHLY, MONTHLY, ANNUALLY or UNKNOWN.
   - `transaction_ids`, `average_amount`, `last_amount`, `is_active`.
   - `is_user_modified` is still in the schema but is **deprecated and always `false`**, because Plaid has discontinued stream modification.
   - `status`: `MATURE` (at least 3 transactions on a consistent schedule, or 2 for annual), `EARLY_DETECTION` (newly detected, not yet mature), `TOMBSTONED` or `UNKNOWN`. **`TOMBSTONED` applies only to a stream that was in `EARLY_DETECTION` and had no transaction on its next expected date.** A mature stream that stops is shown by `is_active: false`, not by `TOMBSTONED`.

   Plaid sends a `RECURRING_TRANSACTIONS_UPDATE` webhook and recommends `days_requested` of 180 or more. Nech's planned states (`early_detection` → `mature` → `tombstoned`, mature at 3 or 2 annual, I8) match Plaid's maturity rule, but they are **not one-to-one**. Nech tombstones any series missed by more than 1.5× its period, while Plaid tombstones only early streams. Plaid also has no `QUARTERLY` frequency, so quarterly series come back as `UNKNOWN`. ([API reference](https://plaid.com/docs/api/products/transactions/#transactionsrecurringget), 2026-10-08)
7. **Per-country support article (updated 2026-10-06).** For Europe, including the UK, the article lists Transactions under Financial Insights. Enrich, Liabilities and Investments appear for the US and Canada only. The article does not list Recurring for any region, because it is an add-on, so finding 2 is the authority. The earlier research lead that "Recurring is absent in UK/EU" is **wrong**. ([Plaid support](https://support.plaid.com/hc/en-us/articles/27895826947735), 2026-10-08)
8. **Origin of "subscription intelligence".** Salt Edge's blog post of 30 April 2026 says, about a downloadable industry report: "Subscription intelligence: New capabilities enable the identification of recurring transactions, helping users track 'hidden' subscriptions and allowing lenders to better calculate committed monthly expenditures." It names no endpoint, field or docs link. ([Salt Edge blog](https://blog.saltedge.com/turning-raw-transaction-data-into-insights-through-data-enrichment/), 2026-10-08)
9. **Nothing new in the API.** The v6 changelog's newest entry is dated 7 October 2026. It has a "Financial insights" filter tag, but no entry carries it after v6 shipped on 15 July 2024. The April 2026 entries cover revoking consent for Partners (3 April) and Israeli payment templates (28 April). `swagger-v6.json` (the AIS and PIS spec) has no recurring or subscription paths; "recurring" appears only for VRP (Variable Recurring Payments). The transaction object has no recurring field. ([changelog](https://docs.saltedge.com/v6/changelog), [swagger](https://docs.saltedge.com/assets/swagger-v6.json), [API reference](https://docs.saltedge.com/v6/api_reference), 2026-10-08)
10. **What the API does expose.** Financial Insights works through `POST`, `GET` and `DELETE` on `https://www.saltedge.com/api/v6/reports`:
    - Report types `expense` and `income` return `streams.regular[]` with `transactions_count`, `transaction_ids`, `start_date`, `end_date`, `amount{total,average,median,stdev}`, `frequency`, `days_count`, `category_code`, `description` and `merchant{name,email,phone,address,website}`, plus a single `irregular` bucket.
    - `frequency` has 13 values, from `daily` to `few_years`.
    - Reports run asynchronously (`initialized` → `calculating` → `success`/`failed`) and send a callback when done. They stay accessible for one week.
    - The service is "provided as an additional service … reach out to the Sales team … receive a quote". Calls return `ActionNotAllowed` without access.
    - The report has no stream id, no predicted next date and no status.

    The same `streams` structure is in the Data Enrichment v5 docs, so it predates April 2026. ([v6 API reference](https://docs.saltedge.com/v6/api_reference); [v6 guides](https://docs.saltedge.com/v6/); [DE v5](https://docs.saltedge.com/data_enrichment/v5), 2026-10-08)
11. **Positioning.** The product page pitches Financial Insights as "Perfect for banks, lenders, and credit bureaus", in PDF and JSON. The v6 guides say Partners "use the same APIs as our Clients", but they do not say whether Financial Insights is open to Partners. ([product page](https://www.saltedge.com/products/data_enrichment); [v6 guides](https://docs.saltedge.com/v6/), 2026-10-08)
12. **Category-level signal.** Since 30 September 2026, Salt Edge categorisation returns `salary`, defined as "Recurring salary and wages", separately from `paycheck` ("13th salary, employer bonuses and other one-off payments from the employer"). This is a free hint for income series only. The changelog records the change; the definitions are in the v6 API reference category list. ([changelog](https://docs.saltedge.com/v6/changelog); [API reference](https://docs.saltedge.com/v6/api_reference), 2026-10-08)

## Implications for Nech

- **B20:** The in-house detector is the only V1 source in UK production. Keep `getRecurringStreams?()` optional on interface v2, with a Plaid implementation only. Map Plaid streams to Nech states as follows: `EARLY_DETECTION` → `early_detection`; `MATURE` with `is_active: true` → `mature`; `TOMBSTONED` (early streams only) → `tombstoned`. Treat `MATURE` with `is_active: false` as corroboration for Nech's own `missed`/`tombstoned` check, not as a state. Map `frequency` to Nech cadences, and give no cadence hint for `UNKNOWN` (Plaid has no `QUARTERLY`). Ignore `is_user_modified`, which is always `false`. Store `provider_stream_id` and let the hint act only as a corroborating signal (D46 importance stays Nech's). Use Salt Edge's `salary` category as a seed for income series.
- **B13 (Plaid sandbox):** Link with `days_requested ≥ 180`. Call `/transactions/recurring/get` on `user_transactions_dynamic`. If it returns `INVALID_PRODUCT`, file the sandbox access ticket. Handle `RECURRING_TRANSACTIONS_UPDATE` by enqueueing `recurring.detect`. Initialise Link with `transactions` only; Recurring is not a Link product value.
- **T9 / R17 / B32 (D47):** The Production request and Custom contract must name **Transactions plus the Recurring add-on**, because only products you request are kept. Budget for two per-Item monthly subscriptions.
- **D17:** Change "Plaid PAYG" to "Plaid Custom, from W5 and only if contracted". PAYG is not offered to a UK entity.
- **ADR 0008:** Record "recurring hints: Plaid add-on under a Custom contract; Salt Edge none in V1 (Financial Insights only on demand)".
- **R2:** Add these questions: is Financial Insights available on the Partner Program and at what price per report; does it run under Test status; and does "subscription intelligence" add anything beyond `streams.regular[]`.
- **B16:** No change. Do not build a Salt Edge recurring adapter in V1.

## Unresolved

- The Plaid Custom price for Transactions plus Recurring on UK Items, and whether Plaid bundles or waives the add-on request. This needs T9/R17 sales contact.
- Whether `/transactions/recurring/get` works in Sandbox without enablement. Test it with the T4 sandbox keys.
- Quality of Plaid's UK streams (`merchant_name` and `personal_finance_category` fill for UK banks). This needs Custom production data.
- Whether the gated Salt Edge industry report describes anything beyond Financial Insights. Ask the Salt Edge project manager (T3).
- Financial Insights eligibility for Partners, its price, and whether it is available in Test or fake-provider mode.

## Sources

- https://plaid.com/docs/account/billing/ (2026-10-08)
- https://plaid.com/docs/transactions/ (2026-10-08)
- https://plaid.com/docs/api/products/transactions/#transactionsrecurringget (2026-10-08)
- https://plaid.com/docs/sandbox/ (2026-10-08)
- https://plaid.com/docs/errors/invalid-input/ (2026-10-08)
- https://plaid.com/docs/api/link/ (2026-10-08)
- https://support.plaid.com/hc/en-us/articles/27895826947735 (updated 2026-10-06; read 2026-10-08 through the Zendesk Help Center API, because the page returns 403 to non-browser clients)
- https://blog.saltedge.com/turning-raw-transaction-data-into-insights-through-data-enrichment/ (published 2026-04-30; read 2026-10-08)
- https://docs.saltedge.com/v6/changelog (2026-10-08)
- https://docs.saltedge.com/assets/swagger-v6.json (2026-10-08)
- https://docs.saltedge.com/v6/api_reference (2026-10-08)
- https://docs.saltedge.com/v6/ (2026-10-08)
- https://docs.saltedge.com/data_enrichment/v5 (2026-10-08)
- https://www.saltedge.com/products/data_enrichment (2026-10-08)

## Verification

**Date:** 2026-10-08. An adversarial pass re-opened every cited primary source. It checked the 12 key claims plus the Link guidance that the B13 implication relies on. Salt Edge pages were downloaded in full and searched as text. Plaid's per-country article was read through the Zendesk Help Center API (`/api/v2/help_center/en-us/articles/27895826947735.json`, `updated_at` 2026-10-06T20:30:20Z), because the HTML page returns 403 to non-browser clients. Plaid's public OpenAPI spec (`plaid/plaid-openapi`, `2020-09-14.yml`) was used to cross-check the Link `products` values.

**Result:** 13 items checked: 11 verified, 2 corrected, 0 refuted. The Answer stands unchanged. Two Implications changed: the B20 state mapping and the B13 Link line.

| # | Claim | Verdict | Evidence or change |
|---|---|---|---|
| 1 | EU/UK customers get Custom plans only; no PAYG or Growth | Verified | Billing page: "For customers based in the EU or UK, or who will be serving end users based in the EU or UK, only Custom plans are offered." |
| 2 | Recurring is an add-on in the US, Canada and UK, gated by a product-access request | Verified | The Transactions intro gives the countries, the add-on wording and the request path. The API reference repeats the add-on and request wording and says an Item must already be initialised with Transactions. It does not list countries itself. |
| 3 | Separate per-Item monthly subscription, UTC month, no proration; only requested products are kept | Verified | Billing page: Recurring Transactions is listed under subscription fees. The fee runs while a valid `access_token` exists, even in error. Plaid uses UTC calendar months with no proration, and the fee ends on `/item/remove`. After an upgrade you "only retain Production access to any products you explicitly requested". |
| 4 | Trial is US/Canada only, for teams created on or after 15 Apr 2026, with no Recurring; Limited Production included Recurring | Verified | The billing page's Trial list is Assets, Auth, Balance, Identity, Liabilities, Statements, Investments and Transactions. The Sandbox page says Limited Production was replaced and listed "Transactions (including Transactions Refresh and Recurring Transactions)". |
| 5 | Stream shape, statuses, webhook, 180 days | **Corrected** | `is_user_modified` is deprecated and always `false`. `TOMBSTONED` applies only to an `EARLY_DETECTION` stream that missed its next expected date; a mature stream that ends shows `is_active: false`. The frequency enum includes `UNKNOWN` and has no `QUARTERLY`. Finding 6 no longer calls Nech's states "one-to-one" with Plaid's, and the B20 mapping now uses `early_detection` (Nech's name) and treats `MATURE` with `is_active: false` as corroboration. |
| 6 | The per-country article lists Transactions for Europe, and Enrich, Liabilities and Investments for US/CA only; Recurring is listed nowhere | Verified | The article JSON shows Europe (including the UK) → Financial Insights → Transactions only. Enrich, Liabilities and Investments appear under the US and Canada (Canada's Liabilities is "limited coverage"). "Recurring" appears only as "Variable Recurring Payments (UK only)". |
| 7 | "Subscription intelligence" is a 30 Apr 2026 blog post about an industry report, with no endpoint | Verified | The post is dated 30 April 2026, links the report through a resources page, and names no endpoint, field or docs link. |
| 8 | No Financial Insights, recurring-detection or subscription changelog entry since v6 (15 Jul 2024); `recurring` appears only for VRP in Swagger | Verified | The newest changelog entry is 7 Oct 2026. The "Financial insights" filter tag has no entries. "Recurring" appears only in the 13 May 2026 VRP entry and the 30 Sep 2026 salary entry (claim 11). `swagger-v6.json` (AIS and PIS 6.0.0) has 34 paths, none for reports, recurring or subscriptions. |
| 9 | Financial Insights `/api/v6/reports` with `streams.regular[]`: async, callback, sales-quoted, kept 1 week, no stream id, next date or status | Verified | API reference: "provided as an additional service. Please reach out to the Sales team… receive a quote"; "can be accessed for 1 week"; statuses `initialized`/`calculating`/`success`/`failed`; `ActionNotAllowed` 400. There are 13 frequency values, `daily`…`few_years`. The stream has no id, next date or status field. |
| 10 | The same streams structure is in DE v5 | Verified | The DE v5 docs have `streams.regular`, `maximum_overlapping`, the same 13 frequencies and the same "additional service… quote" wording. |
| 11 | `salary` = "Recurring salary and wages" since 30 Sep 2026, separate from one-off `paycheck` | Verified (citation added) | The changelog entry of 30 Sep 2026 says recurring salary is no longer under `paycheck`. The exact definition text is in the v6 API reference category list, which is now cited too. |
| 12 | The docs do not say whether Financial Insights is open to Partners | Verified | The v6 guides say Partners "use the same APIs as our Clients"; the Financial Insights guide section says only "contact the Sales team". |
| — | "`recurring_transactions` must not be passed to `/link/token/create`" (finding 5, B13) | **Corrected** | The cited invalid-input errors page never mentions `recurring_transactions`, and the Link reference does not forbid it. What the sources support: the Link `products` values Plaid shows do not include `recurring_transactions`, and Recurring needs only an Item initialised with `transactions`. Finding 5 and the B13 line were reworded to match. |

**What changed:** finding 5 (the Link wording and the persona-user detail), finding 6 (the deprecated `is_user_modified`, the `TOMBSTONED` semantics, no `QUARTERLY`, and no longer "one-to-one"), finding 12 (citation added), the B20 and B13 implications, and the Sources list (Link API added, plus a note on how the support article was read). The Answer, the D17/D47 conclusions and the Unresolved list are unchanged.
