# 0027 — Inbox addresses remain reserved after retirement without a Space or email link

- **Status:** Proposed · lands B19
- **Date:** 2026-11-11
- **Deciders:** Alex (owner)
- **Implements:** D68, DZ-81, DS-74, DS-78, DS-188
- **Builds on:** 0009 (private functions and grants), 0010 (decision process), 0022 (purpose and retention)
- **Context:** Access · Inbox & Documents

## Context

B02 creates a random Inbox slug and a unique current `spaces.inbox_slug`.
Only a service transaction can change that slug.
The existing uniqueness constraint does not reserve a value after rotation or Space erasure.
Reassigning a retired address could deliver later mail to another Space.

The owner chose permanent non-reuse.
The reservation must carry no Space, email, sender, message, date or address text.

## Decisions

### D1 — A private hash reservation makes every allocated address unavailable for reassignment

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

Rotation derives the Space from the authenticated principal and checks ownership before the service write.
It reserves and assigns a new slug and updates the existing rotation timestamp atomically.
Only the current `spaces.inbox_slug` resolves inbound mail.
The old hash remains reserved without an owner link.

The mutation requires its documented Scope and confirmation contract.
It emits the locked security notice after commit without either address in its payload or email.
Published creation and rotation events and their retained Activities carry neither an Inbox address nor its hash.
The existing Space-and-rotation-time key identifies the rotation without the retired hash.
T42 binds these redacted event contracts before B19 consumes the allocator.
An Undo cannot reactivate a retired address. A later rotation allocates another new address.

### D4 — The board record grants no runtime implementation or deployment claim

The board PR records the decision and the B19 prerequisite.
T42 implements and verifies the allocator, grants, backfill and concurrency behavior.
B19 implements the User-facing service and four-Door read-back.
The ADR remains Proposed until its landing conditions hold under ADR 0010.

#### Formal claim

The specification requires an address to enter the reserved-hash set before committed allocation.
Retirement and erasure preserve that set.
A hash collision can refuse availability but cannot permit reuse.
The board model binds the recorded policy to its document acceptance obligations.
It does not prove a database allocator that this PR does not implement.

#### Category composition

The current document path uses `sectionAt` and `checkBriefShape` as pure parsing and validation arrows.
T42's future allocator maps a generated slug to a reserved assigned slug with database effects.
B19's future rotation maps an authenticated principal to a committed current address.
No custom algebra is introduced. Equality compares the assigned slug and reservation state.

#### Implementation correspondence

T42 must bind the allocator's INSERT and assignment transaction to §D2.
Its concurrency tests must include forced candidate collisions and rollback.
The B19 read path must demonstrate that only the committed current slug routes mail.
The board's scope and policy controls bind this ADR and DS-188 to the prerequisite, without claiming those runtime tests passed.

#### Verification

The board uses `formal/w2-briefs/Board.tla`, `Board.cfg`, `contract.md` and `spec-drift.json` for document admission.
T42 adds current implementation proof and direct database controls before its own delivery.
B19 tests sign-up allocation, rotation, old-address refusal and Space erasure while retaining reservations.

## Consequences

A retired Inbox address cannot be assigned to a later Space.
The reservation grows by one opaque hash per committed allocation.
The design retains no owner relationship for a retired value.
The shared allocator is a spine prerequisite because sign-up and rotation must agree.

## Alternatives considered

- Current-address uniqueness alone permits a retired value to become available again.
- Keeping retired address text and a Space link collects more information than the guard needs.
- A per-Space retirement list loses its guard when the Space is erased.
- An unbounded redraw loop has no declared failure behavior.

## Open questions

None for the policy. T42 verifies the concrete migration and allocator against the existing schema before implementation.
