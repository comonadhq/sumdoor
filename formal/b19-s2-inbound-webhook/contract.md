# Receiving a Resend callback

B19/S2 (#440) implements DS-370 on the Connections contracts of DS-182 and DS-402.
ADR 0031 D3 governs the address. ADR 0010 D4 governs the record of this work.

- [criterion:INBOUND-VERIFY] Fly checks the size, signature and time before it parses metadata. No other runtime needs the secret. An invalid request gets 200. A missing secret or sender key gets 503.
- [criterion:INBOUND-ROUTE] Only one current Inbox address can select a Space. An unknown or retired address gets 200 without storage. The web route supplies the Access read and the Connections writer.
- [criterion:INBOUND-STORE] The first commit for a message keeps the verified callback. A repeat keeps that row. A blocked sender leaves only the callback. No request creates a document or starts work. Storage failure gets 503. Only the service can read the callback.

Each of two attempts takes one of twelve inputs. The model interleaves verification, parsing, lookup and commit.
The two attempts can share a sender key or use distinct keys. The winner keeps its own payload and address.
An attempt sees the address at lookup time. Only the current address routes mail.
The negative case admits a retired address because its reservation exists. This violates `CurrentOnly`.

The tests use real database roles and a fixed signature. They check byte counts, key rotation, metadata, grants and logs.
The local callback size bound is independent of the limits on messages and files. T5 and R5 remain open.
