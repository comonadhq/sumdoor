# B10/S1 Contract — Categories, Provider Category Mappings, Multi-Market Schema, and `util.tax_year`

## Domain boundaries

- **Context:** Enrichment — merchants, names, categories, rules (`docs/product/glossary.md`).
- **Criteria:**
  - `[criterion:B10-CATEGORIES-LINEAGE]`: `public.categories` enforces global-to-global and same-Space parent lineage without cycles (`private.categories_lineage()`), immutable slugs (`private.categories_slug()`), Space isolation, global read-only protection, column-listed `authenticated` UPDATE, and `on delete no action` foreign keys; `public.category_mappings` enforces global-only targets (`private.category_mappings_lineage()`) and unique `(provider, provider_code, country) nulls not distinct` (`NoCrossSpaceOrGlobalToSpaceParent`, `NoCategoryCycle`, `MappingsTargetGlobalsOnly`).
  - `[criterion:B10-MARKETS-TAX-YEAR]`: `public.country_profiles`, `public.account_kind_labels`, `public.account_wrappers`, and `public.tax_rules` enforce global SELECT-only runtime grants, strict `tax_year_start` JSONB bounds, `tax_rules` allowance/attribution field pairing without `XXX` currency (`TaxRulePairingSound`), and `util.tax_year(char(2), date)` returns data-driven `YYYY` or `YYYY-YY` keys or `null` when unprofiled.
  - `[criterion:B10-VOCABULARIES]`: `packages/db/src/vocabularies.ts` registers all six B10/S1 closed CHECK vocabularies in Lane B's section in exact CHECK order, and `schema:derive`, `db:types`, and `schema:drift` stay aligned with zero statements on both checks.
