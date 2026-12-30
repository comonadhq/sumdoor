# Public Door reference

Source: B25/S9 (#752), DS-384, ADR 0006 D4 and D8, ADR 0011 D7 and ADR 0010 D4.

- [criterion:S9-PAIRS] Match each OpenAPI operation to one MCP tool. Check its Scope, confirmation and read status. Reject missing data, repeated names and unknown Space exceptions.
- [criterion:S9-ACCESS] Reject a portal-only procedure even when both snapshots agree. Keep the document download public. Its response differs across Doors.
- [criterion:S9-REFERENCE] Render the committed specification and every tool without a live API. Test search and direct links on desktop and mobile. Keep the examples synthetic.

## Bounds

The model ranges over a report read, a protected write and a portal-only procedure.
Each snapshot can hold any subset. The invalid flag covers missing fields, malformed input and repeated identifiers.
The mismatch set represents conflicting metadata for each operation.
The exception set contains the procedures named by the three Space rules. A reference to an absent procedure blocks publication.

A single inspection either publishes the entire inventory or rejects it. A partial list could conceal a required confirmation.
The negative control removes the portal check. The matching pair of private descriptors then violates PublicOnly.
The tests exercise the real field shapes and the recorded binary response. Playwright checks Scalar and the MCP list against the same committed files.
