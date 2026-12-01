# B07/S1 Contract — Wallets, Accounts, Encrypted Identifiers, Daily Balances, and Valuations Schema

## Domain boundaries

- **Context:** Ledger — accounts, transactions, transfers, FX (`docs/product/glossary.md`).
- **Criteria:**
  - `[criterion:B07-ACCOUNT-CURRENCY]`: `public.accounts` declares `unique (space_id, id, currency)` and `private.accounts_currency_fixed()`, admitting one `XXX` to known-currency transition while no child balance or valuation exists and refusing every change from a known code (`23514`); `public.account_balances_daily` and `public.valuations` carry 3-column foreign keys `(space_id, account_id, currency) -> accounts (space_id, id, currency)` with `on delete cascade on update no action` and refuse `XXX` (`AccountCurrencyImmutableOnceKnown`, `ChildCurrencyMatchesAccount`, `ChildNeverXXX`).
  - `[criterion:B07-SPACE-KEYS]`: `public.wallets`, `public.accounts`, `private.account_identifiers`, `public.account_balances_daily`, and `public.valuations` enforce same-Space composite foreign keys carrying `space_id`, refuse cross-Space parent links (`23503`), reject blank names and empty identifier rows (`23514`), enforce Space isolation and `private.account_identifiers` `sumdoor_service` + AAL2 restriction, and cascade cleanly on Space deletion (`SameSpaceParentBinding`).
  - `[criterion:B07-VOCABULARIES]`: `packages/db/src/vocabularies.ts` registers all five B07/S1 closed CHECK vocabularies (`ACCOUNT_KINDS`, `ACCOUNT_CLASSIFICATIONS`, `COST_BASIS_METHODS`, `ACCOUNT_BALANCE_SOURCES`, `VALUATION_KINDS`) in Lane A's section in exact CHECK order, and `schema:derive`, `db:types`, and `schema:drift` stay aligned with zero statements on both checks.
