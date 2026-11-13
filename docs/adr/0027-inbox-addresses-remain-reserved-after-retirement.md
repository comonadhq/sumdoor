# 0027 — Inbox addresses remain reserved after retirement without a Space or email link

- **Status:** Proposed · lands B19
- **Date:** 2026-11-11
- **Deciders:** Alex (owner)
- **Implements:** D68, DZ-81, DS-74, DS-78, DS-188
- **Builds on:** 0009 (private functions and grants), 0010 (decision process), 0022 (purpose and retention)
- **Context:** Access · Inbox & Documents

## Context

**What:** how Nech keeps a retired Inbox address from reaching a later Space. **Why:** `spaces_inbox_slug_key` holds only current values, so a rotated or erased slug can be drawn again and receive mail meant for another Space (DS-74). **How:** a private table keeps a SHA-256 hash of every allocated slug. One allocator reserves and assigns in one transaction. T42 builds both before B19/S6.

Verified today:

| Fact | Where | Consequence |
|---|---|---|
| `spaces_inbox_slug_key` is unique over current values only | `packages/supabase/supabase/schemas/04_spaces.sql:30` | a retired slug can be drawn again |
| The slug grammar is `^[0-9a-hjkmnp-tv-z]{10}$` | `packages/supabase/supabase/schemas/04_spaces.sql:31` | the allocator keeps that grammar |
| `private.handle_new_user()` draws `util.generate_inbox()`, redraws a collision twice, then raises `23505` | `packages/supabase/supabase/schemas/04_spaces.sql:116-128`, DS-78 | the allocator keeps one draw and two redraws |
| The owner cannot write `inbox_slug` or `inbox_slug_rotated_at` | `packages/supabase/supabase/tests/personas.test.sql:40-43`, DS-74 | only the service rung rotates |
| `nech_service` rotates the slug with `util.generate_inbox()` | `packages/supabase/supabase/tests/personas.test.sql:192-196` | that rotation moves to the allocator |

The owner chose permanent non-reuse.
The reservation must carry no Space, email, sender, message, date or address text.

## Decisions

### D1 — A private hash reservation makes every allocated address unavailable for reassignment

Implements DS-188 and D68.

T42 (#392) supplies `private.inbox_address_reservations` before B19's rotation consumer.
Its only column is `slug_hash`, a 32-byte SHA-256 digest and primary key.
The hash refers to a random slug. It cannot route a message.
Its purpose is to prevent reassignment of an allocated Inbox address after retirement or erasure.
It has no Space foreign key or identifying companion column.

A reservation remains after retirement and Space erasure.
The table uses the global retention rule and is not a Space export table.
This retention decision does not claim that hashing supplies legal anonymisation.

The spine migration reserves every current address before enabling the allocator.
It records any unavailable historical retirement evidence before claiming historical coverage.

### D2 — Allocation reserves the candidate in the same transaction that assigns it

Implements DS-78 and DS-188.
The private allocator draws a candidate with the existing `util.generate_inbox()`.
It inserts the hash under a unique constraint before assigning the candidate to a Space.
A conflict causes another bounded draw, preserving DS-78's initial draw and two redraws.
Exhaustion raises `23505`. No unreserved candidate is returned as an allocated address.

Sign-up and service-rung rotation use this allocator.
The existing slug grammar and unbiased random generation remain unchanged.
A transaction rollback rolls back both assignment and reservation.
The API returns an address only after its assignment commits.

The reservation table has FORCE RLS, no User policy and no runtime table grants.
The service rung receives only the named allocator's EXECUTE grant.
The existing trusted sign-up function calls it with its own authority.
Every function fixes its search path and names its dependencies explicitly.

### D3 — Rotation changes routing without retaining the old address's owner

Implements DS-74 and DS-188.
Rotation derives the Space from the authenticated principal and checks ownership before the service write.
It reserves and assigns a new slug and updates the existing rotation timestamp atomically.
Only the current `spaces.inbox_slug` resolves inbound mail.
The old hash remains reserved without an owner link.

The mutation requires its documented Scope and confirmation contract.
It emits the locked security notice after commit without either address in its payload or email.
Published creation and rotation events and their retained Activities carry neither an Inbox address nor its hash.
The existing Space-and-rotation-time key identifies the rotation without the retired hash.
The `space.created` and `inbox.address_rotated` rows of `docs/product/domain/events.md` hold these redacted payloads.
An Undo cannot reactivate a retired address. A later rotation allocates another new address.

### D4 — The board record grants no runtime implementation or deployment claim

Implements DS-188 under ADR 0010 D4.
The board PR records the decision and the B19 prerequisite.
T42 implements and verifies the allocator, grants, backfill and concurrency behaviour.
B19 implements the User-facing service and four-Door read-back.
The ADR remains Proposed until its landing conditions hold under ADR 0010.

## Consequences

- Easier: sign-up and rotation share one allocator, and a retired address never routes mail.
- Harder: the reservation table grows by one hash per committed allocation, and a hash collision refuses a free slug.
- Forbidden: a write to `private.inbox_address_reservations` outside the allocator and a delete of a reservation. An event, an Activity or an email never holds an Inbox address or its hash.
- Migrations: T42's spine migration, at the `ops` minute decade, creates the table and the allocator with its one EXECUTE grant. It changes `private.handle_new_user()` to call the allocator and reserves every current `spaces.inbox_slug` before the allocator is enabled.
- Tests that prove it: T42 adds `packages/supabase/supabase/tests/inbox-address-reservations.test.sql`. It covers the grants, FORCE RLS and the reservation of every current slug. It also covers a sign-up slug that the table holds, a forced candidate collision, exhaustion with `23505` and rollback. B19/S7 proves rotation, retired-address refusal and Undo on its Doors. B19/S8's named tests prove sign-up routing and that reservations remain after erasure.

## Alternatives considered

- Current-address uniqueness alone permits a retired value to become available again.
- Keeping retired address text and a Space link collects more information than the guard needs.
- A per-Space retirement list loses its guard when the Space is erased.
- An unbounded redraw loop has no declared failure behaviour.

## Open questions

None for the policy. T42 verifies the concrete migration and allocator against the existing schema before implementation.
