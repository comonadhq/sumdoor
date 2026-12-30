# Public client registration

Source: B25/S1 (#744), ADR 0011 D3 and ADR 0009 D3.

- [criterion:DCR-INPUT] A public client must specify the authentication method `none`. Validate all metadata and every redirect before the insert. A malformed field or a mixed list leaves no client row.
- [criterion:DCR-RATE] Each IP can make ten calls in a fixed minute. The next call returns 429 with the remaining seconds rounded up. The first call of a new minute can succeed.
- [criterion:DCR-URI] Match the exact hosted URI. Only the CLI loopback can change port before consent. Exchange requires the URI that received the code. Preserve PKCE S256 and the registered Scopes.
- [criterion:DCR-AGE] Reject a DCR registration at 90 days on the API clock. Refusal creates no grant, code or token. Static clients have no age restriction. A token holder can still revoke without a client ID. Code replay and refresh token reuse still revoke the grant after expiry.

## Bounds

The model counts calls from two IPs through call 11 and can reset both counts.
One request represents a public client, malformed metadata or a mixed list.
The model follows one registration, one code and at most two token pairs.

The three ages represent one millisecond before expiry, the cutoff and a later request.
A static client starts with an existing registration.
A successful check records its age. Advancing time alone leaves that record unchanged.

The model assumes an onboarded User, valid PKCE and sufficient Scopes.
The API tests check the concrete callbacks, errors, headers and database rows.
The API tests check cache eviction and the audit event after replay or reuse. B05 covers the challenge.
