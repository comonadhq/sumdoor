# Public client registration

Source: B25/S1 (#744), ADR 0011 D3 and ADR 0009 D3.

- [criterion:DCR-INPUT] A public client must specify the authentication method `none`. Validate all metadata and every redirect before the insert. A malformed field or a mixed list leaves no client row.
- [criterion:DCR-RATE] Each IP can make ten calls in a fixed minute. Each process tracks up to 10,000 IPs. At capacity, new IPs must wait for the next minute. Existing counts stay in place. Both refusals return 429 with the remaining seconds rounded up.
- [criterion:DCR-URI] Match the exact hosted URI. Only the CLI loopback can change port before consent. Exchange requires the URI that received the code. Preserve PKCE S256 and the registered Scopes.
- [criterion:DCR-AGE] At 90 days on the API clock, a DCR registration expires. Refusal creates no grant, code or token. Static clients have no age restriction. Code replay and refresh token reuse still revoke the grant after expiry.
- [criterion:DCR-REVOKE] At any age, the token holder can revoke with a matching client ID or without an ID. A different client ID leaves the token active. All three requests return 200.

## Bounds

The model uses three IPs and two places per minute. It records call 11 as a refusal.
The API keeps the count at ten after a refusal. The next minute clears all counts.
One request represents a public client, malformed metadata or a mixed list.
The model follows one registration, one code and at most two token pairs.

The three ages represent one millisecond before expiry, the cutoff and a later request.
A static client starts with an existing registration.
A successful preview, consent, exchange or rotation records its age. Revocation leaves that record unchanged.
The model counts issued token pairs. The final stage records whether revocation succeeded.

The model assumes an onboarded User, valid PKCE and sufficient Scopes.
The API tests check the concrete callbacks, errors, headers and database rows.
The API tests check cache eviction and the audit event after replay or reuse. B05 covers the challenge.
