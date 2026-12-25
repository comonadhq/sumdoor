# Pending register rows — `alex/s0-568-i18n-timezone`

Stack lane: `ops`

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-311 | **`I18nClientProvider` always gives Client Components the zone `Etc/UTC`.** Without a zone, `use-intl` reports `ENVIRONMENT_FALLBACK` at the first client translation of each server process. Strict mode throws that report, so the first page after a boot answered 500. The zone is fixed and is not `users.timezone`, because `/login` and the other public pages have no User. The server and the browser must also use the same zone for the first render. `Etc/UTC` is also the zone that DS-162 uses while `users.timezone` is null. The provider has no `timeZone` prop, because no caller needs one. A calendar date (`YYYY-MM-DD`) is formatted in UTC, so the fixed zone keeps its day. A component that shows a timestamp in the zone of the User passes `users.timezone` in the format call (ADR 0012 D5). Server Components do not read this provider. For them, `next-intl` uses the zone of the host, because `request.ts` gives none. No Server Component formats a date through `next-intl` today. | 2026-12-25 | session S0 (#568) | `apps/dashboard/src/i18n/client-provider.tsx`; `apps/dashboard/src/i18n/client-provider.test.tsx`; ADR 0012 D5; ADR 0023 D1 | S0 (#568) |
