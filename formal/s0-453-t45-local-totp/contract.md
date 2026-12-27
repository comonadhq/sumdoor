# Local TOTP for a Platform Admin (#453)

DS-314 covers local Auth. ADR 0009 D6 requires AAL2 and the capability for the Door.

- `[criterion:T45-CONFIG]` The local configuration and the lane template both enable TOTP enrolment and verification.
- `[criterion:T45-VERIFY]` The fixture signs in at AAL1. It uses a six-digit code from the new factor to get an AAL2 token for the same User.
- `[criterion:T45-DOOR]` The governance Door admits the Platform Admin with the new token. It refuses the original token and a User without the capability at AAL2.

The model follows one User with or without governance. It examines each pair of switch values.
The User can call the Door before enrolment, before verification or after the attempt.
After verification the User can present either token. The original token still carries AAL1.

The model assumes a valid code. The tests use the RFC 6238 examples and send a real code to local Auth.

`LocalTotpNegative.cfg` removes the AAL2 check from `CallDoor`. A Platform Admin can then use the first token, which violates `RequiresAal2`.
