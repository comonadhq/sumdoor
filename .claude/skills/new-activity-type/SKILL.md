---
name: new-activity-type
description: Register an Activity, its notice policy, catalogue copy and test fixtures in Sumdoor.
---

# Add an Activity

1. Record the producer, payload, consumers, band, priority and stable key parts in `docs/product/domain/events.md`. Append the type to the producer lane in `packages/db/src/vocabularies.ts`. Register the event and its Activities in the producer's `events.ts`. Load that module through `apps/api/src/services/emission.ts`. Supply the inverse handler for a reversible change.
2. For each notify type, add one row to `packages/notifications/src/registry.ts`. Match the event and priority. Choose the class, channel defaults, combine key and wait in minutes, digest slot and producing read scope from ADR 0019. Specify asynchronous completions. A relevance rule gets facts from a published read contract. Keep I/O out of the matrix.
3. Put whole messages in the producer's en-GB namespace. Register new namespaces in `packages/i18n/src/namespaces.ts`. Use a literal `MessageKey` for each slot, including subject and preview for available email. Keep personal and financial details out of lock screen copy. Supply no signed URL.
4. Use the existing Activity transaction. Jobs record the event with their change and defer notices. A Transaction notice needs its source and the effective date for large spend. Preserve the original deduplication key on retry. Never enqueue from a later consumer.
5. Add a synthetic fixture to the producer tests. Exercise defaults, overrides, replay, eligible channels and cross-Space refusal. Supply definitions for test-only notify types within the test and restore the lookup afterwards. Keep the loaded registry comparison in `emit-notice-deliveries.test.ts` exact. Run the notification package, catalogue and API notification suites on the lane database.
