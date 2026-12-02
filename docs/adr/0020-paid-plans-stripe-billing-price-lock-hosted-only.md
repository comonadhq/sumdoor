# 0020 — Comonad sells Sumdoor's Plans itself through Stripe Billing with hosted Checkout, the Customer Portal and Stripe Tax; `spaces.plan` is an entitlement set written only by the billing service and the superadmin door; a started price never rises; Sumdoor is hosted-only with an MIT-licensed CLI

- **Status:** Proposed · lands B34 (B02: the `spaces.plan` CHECK and column grants; B24: `messages.gateway_cost_micro_usd`)
- **Date:** 2026-10-08
- **Deciders:** Alex (owner; decided by delegation 2026-10-08)
- **Implements:** DZ-79 (G7, #158)
- **Amends:** 0001 — the open-source posture (§D9 here); 0002 — never-build rows 17–18; 0004 — §D1's `plan` becomes the Space's entitlement set and §D2 admits no billing column on `spaces` beyond it; 0006 — §D1's `.meta.plan` and `requirePlan`, and §D7's Plan gate; 0009 — §D3 adds `private.billing_customers` and `private.billing_events`; 0012 — §D6 opens paid Plans per country through `SALES_MARKETS` (each rewritten in place under ADR 0010 D6)
- **Amended by:** 0030 (DZ-102) — §D9's source licence posture: the repository is licensed under `AGPL-3.0` with optional commercial licensing from Comonad Limited; `@sumdoor/cli` stays MIT and hosted Plans, export on every Plan and the 90-day shutdown notice stay unchanged
- **Builds on:** 0001, 0002, 0004, 0005, 0006, 0008, 0009, 0012, 0014
- **Context:** Access (owner) · Platform · Connections (consumer) · Agentic (allowance)

> **Amended 2026-10-21 by B03/S1 — the delegated decisions are cited as decision-log rows.** This record cited `D79` as a plan decision. The plan table of `docs/product/decision-log.md` §1 ends at D72, so a reader who trusted it looked for a plan decision that does not exist. Each citation now reads `DZ-79`, the decision-log row, as ADR 0010 D8 asks. Source: B03/S1, PR #296, the `adr citations` leg.

## Context

**What:** who sells Sumdoor, on which payment stack, which Plans exist and what each one allows, how the price a User started on is kept, how UK consumer law's renewal, reminder and cooling-off duties are met, what the in-app Assistant may cost per Space, and what Sumdoor publishes under an open licence. **Why:** `spaces.plan` was reserved with no values (`docs/product/decision-log.md:96`), B34 cannot build billing without them, and a billing design that lets a webhook, a job or the User's own token write the Plan, or that edits a live price, breaks the promise Sumdoor makes on its pricing page. **How:** one seller and one hosted stack so no card number touches Sumdoor; the Plan is a short entitlement set written by two code paths only; Prices are immutable versions created from a catalogue in code; the statutory mechanics are a job and a Door with tests on a Stripe test clock; the posture on source is stated once.

Writing rule in this record: Stripe objects and the statutory term are code spans (`Customer`, `Subscription`, `Price`, `subscription contract`); a Plaid or Salt Edge link is a Connection.

Verified today:

| Fact | Where | Consequence |
|---|---|---|
| `spaces.plan` is reserved and G7 was left to B34 with "free private beta; hosted-only" as the default | `docs/product/decision-log.md:96`; `docs/product/glossary.md:9` | §D2 fills the column; the beta stays free until `paid_plans` |
| Checkout in `subscription` mode takes `automatic_tax`, `consent_collection.terms_of_service` and `custom_text.submit`; the Customer Portal can switch between configured `Price`s, schedule downgrades at period end and have cancellation turned off; a new `Price` can take over a lookup key with `transfer_lookup_key`; a `Price`'s amount cannot be edited | [Stripe documentation](https://docs.stripe.com) (Checkout, Customer Portal, Prices) | §D1's stack; §D3's versioned `Price`s; §D8's lock |
| Stripe Tax computes VAT on `tax_behavior: inclusive` `Price`s from a product tax code (`txcd_10103000`, software as a service for personal use) and monitors registration thresholds | [Stripe documentation](https://docs.stripe.com) (Tax) | VAT-inclusive prices; collection switched on per registration |
| A webhook is signed over the raw body with the destination's secret; an Event can arrive more than once and out of order; undelivered Events are retried for up to three days in live mode; Smart Retries re-attempt a failed renewal on a configurable schedule, after which the `Subscription` can be cancelled | [Stripe documentation](https://docs.stripe.com) (webhooks, Billing) | §D5: insert the event id first, re-fetch the object, replay the last 72 h daily; §D1's 4 attempts over 14 days |
| A `subscription contract` must give key information before the contract, send reminder notices before renewals, offer a cooling-off right at the start and on renewal into a term of 12 months or more, and let the consumer end it by a straightforward means, online where it was made online; a consumer who asks for a service to begin inside the cancellation period pays a proportionate amount if they cancel | Digital Markets, Competition and Consumers Act 2024, Part 4 Chapter 2; Consumer Contracts Regulations 2013, reg 36 | §D6's key-information screen, `REMINDERS`, cooling-off notices, 'Cancel plan', proportionate refund after the first |
| UK VAT's standard rate is 20 %, and a consumer price is shown VAT-inclusive | HMRC VAT rates; Price Marking Order 2004 | §D3's prices are VAT-inclusive; §D10's margin is net of 20 % |
| A connect flow starts only through a route usable by the Space (I21); routes are per-country data, enabled by a legal review | ADR 0008 D8; DZ-78, DZ-84 | Connected is offered only where `home_country` has an enabled route (§D2); a route turned off downgrades at renewal (§D7) |

Decision sentences (DZ-79): "Comonad Limited sells Sumdoor's Plans itself on a Stripe UK account: Stripe Billing, hosted Checkout, the Customer Portal (its cancellation off) and Stripe Tax. No Merchant of Record; no card form on Sumdoor pages. The private beta stays free until the `paid_plans` flag turns on at M6. `spaces.plan` is `beta|trial|core|connected|comp|lapsed`, written only by `services/access/billing` and `superadmin.spaces.setPlan`. Core £4/month or £40/year; Connected £8/£80 adds up to 20 Connections. Trial: 30 days, no card. Assistant allowance: US$2 Gateway cost per Space-month on in-app turns. Price lock: an active Plan's price never rises. DMCCA standard. Hosted-only, all rights reserved; `@sumdoor/cli` under MIT; export on every Plan; at least 90 days' shutdown notice with pro-rata refunds."

## Decisions

### D1 — Comonad is the seller on one hosted Stripe stack

Implements DZ-79. Comonad Limited is the seller on a Stripe UK account. The stack is Stripe Billing + hosted Checkout (`mode: subscription`, `automatic_tax.enabled: true`, `billing_address_collection: auto`) + the Customer Portal + Stripe Tax, with threshold monitoring on and collection enabled per registration. Plans are created only by Checkout Sessions: no Elements, no `@stripe/stripe-js`, no `stripe.subscriptions.create`. One product `sumdoor_plan` with tax code `txcd_10103000` carries four `Price`s with `tax_behavior: inclusive`. Checkout sets `consent_collection.terms_of_service: required`, and `custom_text.submit` states the obligation to pay in wording from counsel. The Stripe API version is pinned in `apps/api/src/services/access/billing/stripe.ts` and on the webhook destination. Stripe sends only receipts and the 3-D Secure payment-confirmation link. Smart Retries: 4 attempts over 14 days, then cancel. The Portal offers the payment method, invoice history and switching between the four `Price`s: upgrades, monthly → annual included, apply at once with proration; downgrades are scheduled at period end; Portal cancellation, retention coupons and promotion codes are off.

### D2 — A Plan is an entitlement set; the guard reads it

Implements DZ-79. Features are `write`, `bank_connections` and `assistant`: `beta`, `trial`, `comp` and `connected` have all three; `core` has `write` and `assistant`; `lapsed` has none. The entitlement depends on the Plan only; whether a Connection can start is I21's rule, and `billing.checkoutStart` offers Connected only when `spaces.home_country` has an enabled `provider_routes` row. The Connected ceiling is 20 Connections in status `active|syncing|needs_reauth`; a reconnect carrying `supersedes_connection_id` is exempt (ADR 0014 D2).

The guard `requirePlan(ctx, feature)` reads `.meta.plan`; mutations default to `write`, queries to `none`. Explicitly `plan: 'none'`: export Doors, `profile.delete`, `connections.disconnect`, `billing.*`, `notification_settings.*`, `preferences.*`, MFA and session management, `developer.*` revoke, `developer.*` mint when every requested scope ends in `.read`, and marking Activities read. While `paid_plans` is off every Space passes. A refusal is 403 with `code: NOT_ENABLED`, `reason: plan_gated` and `requiredFeature`, and the `error` sentence names the Plan that includes the feature.

Assistant allowance: `chat.*` (portal-only, B24/S9) carries `.meta.plan: 'assistant'` and sums `messages.gateway_cost_micro_usd` for the Space over the calendar month (UTC) against `PLAN_CATALOGUE[plan].assistantAllowanceMicroUsd` (default 2000000 = US$2). Over it, `POST /chat` answers 429 `RATE_LIMITED` with `reason: assistant_allowance` and `Retry-After` set to the 1st; the route checks it after the deletion-grace (DZ-81) and onboarding (DZ-77) gates. MCP, REST and CLI are never metered.

### D3 — The catalogue lives in code; a `Price` is a version

Implements DZ-79. `packages/permissions/src/plans.ts` holds `PLAN_CATALOGUE` — per Plan: features, `connectionCeiling`, `assistantAllowanceMicroUsd`, and `Price`s by stable lookup key with `metadata.version = 'v1'`: `core_month_gbp` 400, `core_year_gbp` 4000, `connected_month_gbp` 800, `connected_year_gbp` 8000 (minor units, VAT-inclusive) — plus coupon `founding_30` (30 %, `duration: forever`), `SALES_MARKETS = { GB: 'GBP' }`, `REMINDERS = { year: [30, 7], month: { perSixMonths: 1, daysBefore: 7 } }`, `TRIAL_DAYS = 30` and `LAUNCH_TRIAL_DAYS = 60`. `tooling/billing/catalogue.ts --write` creates any missing `Price`; a list-price change creates a new `Price` with the version bumped and `transfer_lookup_key: true`. `--check` exits 1 when a live `Price`, coupon or Portal configuration differs from code. A `Price` in use is never edited, archived-and-migrated or deleted.

### D4 — Schema: the Plan on `spaces`, the billing facts in `space_billing`, Stripe ids in `private`

Implements DZ-79, ADR 0009 D3, D5. Every column carries a purpose comment (DZ-68).

`spaces.plan` (B02): `text not null default 'beta'` with a CHECK on the six values, which are appended to `packages/db/src/vocabularies.ts`; the `authenticated` and `sumdoor_jobs` UPDATE grants on `spaces` are column-listed and omit `plan`.

`schemas/90_billing.sql` creates `space_billing`:

| Column | Type | Purpose |
|---|---|---|
| `space_id` | `uuid` pk → `spaces` on delete cascade | the Space |
| `billing_interval` | `text` check `month\|year` | the locked price, shown and quoted in reminders |
| `price_minor` | `bigint` | the locked price |
| `currency` | `char(3)` → `currencies` | the locked price's currency |
| `started_at` | `timestamptz` | "price locked since" |
| `period_ends_at` | `timestamptz` | reminders and the end-of-Plan notice |
| `cancel_at_period_end` | `boolean not null default false` | the UI and resume |
| `cooling_off_until` | `timestamptz` | refund eligibility and the notice date |
| `cooling_off_refunded_at` | `timestamptz` | the once-per-12-months full-refund guard |
| `payment_state` | `text not null default 'ok'` check `ok\|past_due\|action_required` | the banner and payment notices |
| `trial_ends_at` | `timestamptz` | the trial end and its notices |
| `founding_until` | `timestamptz` | the founding-offer deadline |
| `updated_at` | `timestamptz not null` | change tracking |

`space_billing` has ENABLE + FORCE RLS, owner SELECT, no INSERT, UPDATE or DELETE for `authenticated` or `sumdoor_jobs` (an explicit exception to `sumdoor_jobs`' default DML on Space tables), `anon` revoked, and a Broadcast trigger. Its row is created at trial start or the first Checkout and is absent for `beta` and `comp`. `private.billing_customers(space_id uuid pk → spaces on delete cascade, stripe_customer_id text unique not null, stripe_subscription_id text unique, created_at)` and `private.billing_events(stripe_event_id text pk, type text not null, received_at, processed_at)` — no payload, kept 30 days — have no grant to `authenticated` or `sumdoor_jobs`. The Stripe `Customer` is created at the first Checkout with only the verified email and `metadata.space_id`, and its email follows the User's verified email.

### D5 — Doors, webhook and jobs

Implements DZ-79, ADR 0005 D1, D6, ADR 0006 D4, D6. `billing.read` is in the `read` and `all` aliases; `billing.write` is in neither and is granted to an API key or OAuth client only explicitly.

| Door | Scope | Contract |
|---|---|---|
| `billing.get` (`billing_get`) | `billing.read` | `{plan, billingInterval?, priceMinor?, currency?, startedAt?, periodEndsAt?, cancelAtPeriodEnd, coolingOffUntil?, trialEndsAt?, foundingUntil?, paymentState}`; an absent value is omitted, never 0 |
| `billing.checkoutStart` (`billing_checkout_start`) | `billing.write` | input `{plan: core\|connected, interval: month\|year}`, output `{url, expiresAt}`; applies `founding_30` before `founding_until`; refuses `NOT_ENABLED` with `market_not_open` outside `SALES_MARKETS`, `provider_unsupported` for Connected without an enabled route, and `CONFLICT` while a paid Plan is active |
| `billing.cancel` (`billing_cancel`) | `billing.write` | `destructiveHint`, confirm token |
| `billing.resume` (`billing_resume`) | `billing.write` | — |
| `billing.portalSession` | portal-only | reason: credential management — a Portal session is a bearer link to the payment method |
| `superadmin.spaces.setPlan` | portal-only, `superAdminProcedure('support')` | `comp` only, audited |

`/webhook/stripe` is a Hono protocol route on the Fly API: it verifies the signature over the raw body with `STRIPE_WEBHOOK_SECRET`, inserts into `private.billing_events` first (a duplicate answers 200), re-fetches the object from Stripe, and applies the plan-transition table in a service transaction with actor `system`, audited. Events handled: `checkout.session.completed`, `customer.subscription.created|updated|deleted`, `invoice.paid`, `invoice.payment_failed`, `invoice.payment_action_required`, `charge.refunded`, and `charge.dispute.created` (a Platform Admin notice only). The Checkout return page waits for the `spaces` Broadcast.

Cron `billing.daily` (`gatedCron`, IDs only, `db` concurrency) calls `internalProcedure` `billing.runDaily`, which (1) starts a 30-day trial (`trial_ends_at = created_at + 30 d`) for each post-launch `beta` Space while `paid_plans` is on, (2) ends trials, (3) sends reminders, and (4) replays the last 72 h of Stripe Events through the webhook handler. `private.billing_events` rows past 30 days go by that table's retention clause and `access.privacy_sweep` (DZ-81), never by a purge of this job's own. `billing.launchConversion` (`internalProcedure`, run once at go-live) moves every `beta` Space to `trial` with `trial_ends_at` and `founding_until` at go-live + 60 d, and the owner's Space to `comp`. No Stripe key reaches Trigger.

### D6 — Consumer-law mechanics are the standard, not a minimum

Implements DZ-79. Before Checkout a key-information screen states the Plan, the VAT-inclusive price, the interval, the renewal date, the reminder period, how to cancel, cooling-off, the price lock and, for Connected, the AIS-fee sentence, with an unticked acknowledgement of the obligation to pay. A purchase during a trial ends the trial. Reminders follow `REMINDERS`. A cooling-off notice is sent on day 1 of a first paid period, of every annual renewal and of a switch into annual. `billing.cancel` inside `cooling_off_until` cancels at once and refunds that invoice — in full when `cooling_off_refunded_at` is null or more than 12 months old, then stamps it; otherwise proportionately, price × unused days ÷ period days with `round_half_even` (ADR 0003 D2). Outside cooling-off, `billing.cancel` sets `cancel_at_period_end`. A Space deletion outside cooling-off gives no refund. The notices are class `legal` (ADR 0019 D2): email, outside `notification_settings`. No retention offers; the control is labelled 'Cancel plan'. Space deletion sets `cancel_at_period_end`, restored if the deletion is cancelled; erasure cancels the Plan with this record's refund judged at the request date and deletes the Stripe `Customer` (DZ-81).

### D7 — Lapse and route turn-off

Implements DZ-79, ADR 0014. Every Plan transition emits `space.plan_changed`. When a Space loses `bank_connections`, `bank.fanout_cron` skips it at once through the read contract `planAllows`; its Accounts read `partial` with `plan_gated`; a delayed Trigger task `connections.revoke_for_plan` (`{spaceId}`, 30 d) re-checks and disconnects with reason `plan_lapsed`, keeping history; regaining the feature resumes syncs and revoked Connections relink. A `lapsed` Space keeps read, export, disconnect, delete, billing, security settings and read-scope keys, and skips inbox ingress and per-Space jobs. When `provider_routes_set` turns off the route for a Space's `home_country`, Connected renews as Core at the same version and interval, after at least 30 days' notice (`plan_changing`) that offers cancellation with a pro-rata refund.

### D8 — A started price never rises

Implements DZ-79. The only `items[].price` call is §D7's downgrade, and `price-lock.test.ts` spies the Stripe client to prove it. `catalogue.ts --check` is green before launch and after any `Price` change. A User's own Portal switch takes the current-version `Price`, and the copy says so.

### D9 — Hosted-only, with an MIT-licensed CLI

Implements D9, DZ-79. Sumdoor is hosted-only, all rights reserved, with no self-hosted or source-available edition. `packages/cli` publishes `license: MIT` with its own LICENSE file; its bundle is `packages/cli` plus the client generated from `/openapi.json`, enforced by `packages/cli/src/__tests__/pack.test.ts` (`npm pack --dry-run --json`). Export works on every Plan, `lapsed` included. Shutdown: at least 90 days' notice, export working throughout, and a pro-rata refund of unused paid time.

### D10 — A launch margin gate per Plan (B34/S8)

Implements D17, DZ-79. For each Plan, the annual price ÷ 12, less 20 % VAT and less Stripe fees, must be ≥ 2 × (p75 Provider cost + p75 Assistant cost per Space-month, from beta data) and ≥ p75 Provider cost + that Plan's full allowance. Otherwise that Plan's allowance is lowered or its list price raised before anyone pays. The founding discount is left out of the test.

## Consequences

- Easier: no card data touches Sumdoor; the Plan is one column two code paths write; a price change is a new version that cannot reach an active Plan; the beta and the owner's own use never meet a paywall.
- Harder: every procedure needs a `plan` meta or the default; the statutory notices need a test clock to prove; Connected depends on a route the market review controls.
- Forbidden: `spaces.plan` written by `authenticated`, `sumdoor_jobs`, a webhook bypassing the service, or any code outside `services/access/billing` and `superadmin.spaces.setPlan`; Elements, `@stripe/stripe-js` or `stripe.subscriptions.create`; editing, archiving-and-migrating or deleting a `Price` in use; a retention offer or Portal cancellation; a Stripe key in Trigger; storing an Event payload; metering MCP, REST or CLI; a permanent free Plan.
- Migrations: B02 — `spaces.plan` CHECK and column-listed UPDATE grants; B24 — `messages.gateway_cost_micro_usd`; B34/S8 — `90_billing.sql` (`space_billing`, `private.billing_customers`, `private.billing_events`, each with its retention clause).
- Rewording owed by the fold: ADR 0006 D7's error table gains the plan-gated row (403 `NOT_ENABLED`, `reason`, `requiredFeature`); module-map §6 and `docs/DEPLOYMENT.md` gain `STRIPE_*` rows and the §D10 margin.
- Tests that prove it: `plan-transitions.test.ts`; `stripe-webhook.idempotency.test.ts`; `price-lock.test.ts`; `require-plan.parity.test.ts` (four Doors + `chat.*`); `never-gated.test.ts`; `cooling-off-refund.test.ts`; `pack.test.ts`; the `plan-writers` leg of `docs:check`; pgTAP `space_billing.test.sql` and `spaces_plan.test.sql`; a Stripe test-clock e2e — trial → `lapsed`; Checkout → reminder → cooling-off refund; a second cooling-off cancel within 12 months refunds proportionately; route turn-off → Core at renewal.

## Alternatives considered

- **A Merchant of Record.** Rejected: higher fees and a second party between Comonad and its Users' consumer rights, for a single UK market Stripe Tax already covers.
- **A permanent free Plan.** Rejected: bank Connections and Assistant turns cost money per Space; the beta and the trial are the free periods.
- **A single Plan.** Rejected: Users without a usable route would pay for Connections they cannot make.
- **A trial that takes a card.** Rejected: a forgotten trial that converts is the outcome the consumer rules are written against.
- **Usage pricing.** Rejected: an unpredictable bill for a budgeting product.
- **Lifetime purchases.** Rejected: running costs recur; a one-off price cannot pay for them.
- **Source-available or self-hosted.** Rejected: bank Connections run under Comonad's agent listing and Provider contracts, which a copy cannot use.
- **Stripe Elements on Sumdoor pages.** Rejected: puts the card form on Sumdoor's own pages and inside its compliance scope.
- **An unconditional full refund on every cooling-off cancel.** Rejected: a full refund once per 12 months meets the standard; after that the proportionate charge the regulations allow applies.
- **Keying the entitlement to `home_country`.** Rejected: the Plan decides features; I21 decides routes.
- **A SQL default of `trial`.** Rejected: every pre-launch Space would start a trial clock nobody asked for.

## Open questions

- Counsel's wording for `custom_text.submit`, the key-information screen and the AIS-fee sentence. Default: none ships; `paid_plans` stays off. Decide by B34/S10.
- The Assistant allowance per Plan. Default: US$2 per Space-month. Decide at B34/S11 from measured beta use, inside §D10's gate.
