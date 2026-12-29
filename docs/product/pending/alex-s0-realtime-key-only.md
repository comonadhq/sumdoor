# Pending register rows — `alex/s0-realtime-key-only`

Stack lane: `ops`

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-406 | **Attachment broadcasts always send only the row ID on the private Space topic.** For other tables, pass `'id'` as the second argument to `private.broadcast_space_change()` for the same protection (DS-88). Other modes and extra arguments raise `22023`. A missing key column raises `42703`. The Spine owns the function in `09_realtime.sql`. B19/S1 attaches the trigger to `inbox_items` with `('space_id', 'id')`. | 2026-12-29 | session S0 — realtime-key-only | `packages/supabase/supabase/schemas/09_realtime.sql`, `docs/product/blocks/B19.md` | S0 for B19/S1 |
