# T42 Inbox address reservation

- `[criterion:T42-ACCESS]` Access owns the private table. It stores only the digest. Runtime roles cannot read or write the table. Only the service can call the rotation function. No runtime role can call the allocator or update either Inbox column.
- `[criterion:T42-PERMANENT]` Reserve existing slugs before allocation. Keep each reservation after rotation and erasure. Only a current address routes mail.
- `[criterion:T42-ATOMIC]` Sign-up and rotation reserve a slug and assign it in one transaction. A missing Space takes no reservation. A rollback cancels both changes.
- `[criterion:T42-RACE]` A second allocator waits for the first. It can take the same slug only after rollback. Three conflicts give `23505`.
- `[criterion:T42-PRIVACY]` Creation has an empty payload. Rotation uses the Space ID and time as its key. Each rotation advances the time for that Space. Its payload contains only the time.

The model starts with one existing Space and its reservation.
A rotation and a sign-up each draw from three possible digests.
A held digest blocks a second draw until commit or rollback.
The history sequence tracks committed allocations for the proof alone.
The mutation lets both transactions hold the same digest.
The database tests check the grant matrix, exact hash bytes and lock waits.
