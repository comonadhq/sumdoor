# 0031 — Inbox addresses remain reserved after retirement without a Space or email link

- **Status:** Accepted · B19
- **Date:** 2026-12-28
- **Deciders:** Alex (owner)
- **Implements:** D68, DZ-81, DS-74, DS-78, DS-187
- **Builds on:** 0009 (private functions and grants), 0010 (decision process), 0022 (purpose and retention)
- **Landed:** B19 — T42 implements §D1 and §D2. Access owns the allocator, grants and event fields. B19/S2 and B19/S6 implement §D3. B19/S7 tests §D4 on all four Doors. B19/S8 tests delivery to a new Space and the reservations after a Vault retry and Space erasure.
- **Context:** `Access` · `Inbox & Documents`

> **Note 2026-12-29, B19/S8. Evidence for the B19 stamp.**
> T42, PR #675 (`9ad6717d`), tests the hash column, grants, backfill and erasure in `inbox_address_reservations.test.sql` (§D1).
> The same suite tests three draws and rollback. The Access tests use two connections for concurrent allocation (§D2).
> PR #702 (`6cb125a2`) routes only the current address. PR #716 (`8e402574`) tests rotation on all four Doors (§D3).
> Only the owner at AAL2 can confirm rotation. Both Activities carry only `rotatedAt`.
> PR #719 (`a2b33109`) tests the retired address, refusal of Undo and both locked notices in Mailpit (§D4).
> Neither the audit nor the notices contain either address or its hash.

## Context

**What:** Sumdoor never reassigns a retired Inbox address. **Why:** The unique constraint covers only current slugs. If a new Space gets a retired slug, it can receive mail for the previous owner. **How:** One allocator reserves a hash of each slug in the same transaction that assigns the address.

Before T42, the following rules applied.

| Fact | Where | Consequence |
|---|---|---|
| `spaces_inbox_slug_key` enforces `unique (inbox_slug)` on current rows | `packages/supabase/supabase/schemas/04_spaces.sql:30` | The constraint alone permits reuse after retirement. |
| `spaces_inbox_slug_check` requires `^[0-9a-hjkmnp-tv-z]{10}$` | `packages/supabase/supabase/schemas/04_spaces.sql:31` | The allocator keeps this grammar. |
| On a slug collision, `private.handle_new_user()` retried `util.generate_inbox()` twice, then raised `unique_violation` | `packages/supabase/supabase/schemas/04_spaces.sql:116-128`, DS-78 | The allocator keeps the three attempts and error `23505`. |
| The owner got `42501` on updates to `inbox_slug` and `inbox_slug_rotated_at` | `packages/supabase/supabase/tests/personas.test.sql:40-43`, DS-74 | Only a service transaction can rotate the address. |
| The test let `sumdoor_service` rotate the slug with `util.generate_inbox()` | `packages/supabase/supabase/tests/personas.test.sql:192-196` | Rotation must use the shared allocator. |
| `private.spaces_created_activity()` (`AFTER INSERT ON public.spaces`) put `inboxSlug` in the `space_created` Activity | `packages/supabase/supabase/schemas/92_space_created.sql:13-14`, `92_space_created.sql:25-27`, `packages/supabase/supabase/tests/spaces.test.sql:214-223` | T42 must change the payload and its test. |

The owner chose permanent reservation (DS-187). The reservation must carry no Space, email, sender, message, date or address text.

## Decisions

### D1 — A private hash reserves each Inbox address permanently

Implements DS-187, D68 and DZ-81.

T42 (#392) adds `private.inbox_address_reservations` before B19/S6.
Its only column, `slug_hash`, holds the 32-byte SHA-256 digest of the random slug and serves as the primary key.
The hash prevents reuse. It cannot route mail and has no link to a Space or email.

The `global` rule keeps the reservation after rotation and Space erasure.
Space exports omit it. This policy makes no claim of legal anonymisation.

Before the allocator starts, the migration reserves every current slug.
T42 records any gaps in the history of retired slugs. It claims coverage only where it has evidence.

### D2 — Sign-up and rotation reserve and assign a slug in one transaction

Implements DS-78 and DS-187.

The private allocator draws a candidate with `util.generate_inbox()`.
It keeps the current grammar and unbiased random generator.
It inserts the hash before it assigns the slug to a Space.
If concurrent calls draw the same slug, only one can reserve its hash.

After a conflict, the allocator tries up to two more draws.
If all three attempts fail, it raises `23505`.
A rollback cancels both the reservation and the assignment.
The API returns the address only after commit.

The table has `FORCE ROW LEVEL SECURITY` and no User policy.
By default, `private` grants table privileges to `sumdoor_service`, which has `BYPASSRLS`.
The T42 migration removes all runtime grants on this table with `REVOKE ALL ON TABLE private.inbox_address_reservations FROM public, anon, authenticated, sumdoor_api, sumdoor_service, sumdoor_jobs`.

Only `private.handle_new_user()` and `private.rotate_inbox_slug(uuid)` call `private.allocate_inbox_slug()`.
The role `postgres` owns all three functions. Each uses `SECURITY DEFINER` and an empty `search_path`.
No runtime role can call the allocator directly.

Only `sumdoor_service` can call `private.rotate_inbox_slug(uuid)` at runtime.
The function locks the Space before it draws a slug.
A null or unknown Space ID returns no rows and reserves nothing.
The first rotation uses the transaction time. Each later rotation advances the timestamp by at least one microsecond.
The event key preserves all six fractional digits.

### D3 — Only the current Inbox address routes mail

Implements DS-74 and DS-187.

The rotation Door derives the Space from the authenticated principal.
Before the service write, the Door requires proof of ownership, the documented Scope and confirmation.
The service reserves a new slug and updates `spaces.inbox_slug` and `inbox_slug_rotated_at` in one transaction.
Sumdoor routes mail only to the current slug. Undo cannot restore a retired address.
Each later rotation requires a new address.

The creation and rotation events and their retained Activities contain neither an Inbox address nor its hash.
Beyond the envelope, `space.created` has no payload and `inbox.address_rotated` carries only `rotatedAt`.
The key for rotation is `spaceId` + `rotatedAt` (`docs/product/domain/events.md`).
After commit, the owner receives the locked security notice.
The email omits both addresses and their hashes.

### D4 — T42 supplies the allocator before B19 uses it

Implements DS-187 under ADR 0010 D4–D5.

The board records the policy. This record authorises no runtime change or deployment.
T42 implements and tests the allocator, grants, backfill and event payloads.
B19 supplies the UI and tests the result on all four Doors.
The ADR remains Proposed until every decision has code and tests on `main`.

## Consequences

- Sign-up and rotation share one rule for permanent reservation.
- Each committed allocation adds one hash. A hash collision can block a free slug.
- Runtime roles cannot delete reservations or update `spaces.inbox_slug` or `spaces.inbox_slug_rotated_at` directly.
- The T42 migration uses the `ops` minute range. It creates the table and revokes the default `private` table grants to `sumdoor_service`.
  Before it enables the allocator, the migration backfills the SHA-256 hash of each existing `public.spaces.inbox_slug`.
  It revokes direct updates to both Inbox columns and grants `sumdoor_service` permission to call the rotation function.
  It changes `private.spaces_created_activity()` to omit `inboxSlug` from the `space_created` Activity.
  The migration also reserves slugs from earlier creation Activities and private Space broadcasts before it removes those fields.
  Sumdoor cannot recover earlier addresses that left no record.
  New broadcasts omit both slug values.
- T42 adds `packages/supabase/supabase/tests/inbox_address_reservations.test.sql` for grants, forced RLS, backfill, sign-up, collisions, exhaustion with `23505` and rollback.
  `apps/api/src/services/access/inbox-address-reservations.test.ts` checks concurrent calls on two connections.
- In `personas_private.test.sql`, T42 adds the table to the matrix with no runtime grants.
  Even `sumdoor_service` must get `42501` on a direct read.
  The function matrix lists no runtime role for the allocator. It lists only `sumdoor_service` for rotation.
- T42 updates `spaces.test.sql` to reject `inboxSlug` and its hash in the `space_created` Activity.
  T42 must prove that no retained event or Activity links a reservation to a Space.
- B19/S7 tests rotation, refusal of retired addresses and Undo on all four Doors.
  B19/S8 tests that mail reaches a new Space and that reservations survive erasure.

## Alternatives considered

- A unique constraint on current slugs permits reuse after rotation.
- A list of retired addresses and their owners keeps personal data that the allocator does not need.
- A list per Space loses its protection at erasure.
- An unlimited retry loop can run forever.

## Open questions

None. T42 tests the migration against the current schema before rollout.
