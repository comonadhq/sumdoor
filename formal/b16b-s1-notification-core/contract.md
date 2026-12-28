# Notification core

B16b/S1 implements ADR 0019 D1–D6 through the point where a leader can be claimed. Transport belongs to S2.

- [criterion:B16B-MATRIX] Match each notify Activity to one definition. Refuse a missing rule before writing. Apply sparse overrides to the eligible channels.
- [criterion:B16B-ATOMIC] Commit a notice with all its eligible deliveries once. A failed job notice leaves the prior audit intact. Dispatch consumers only after commit. Reuse the consumer key on replay.
- [criterion:B16B-GROUP] Elect one open leader per Space, channel and combine key. Finish followers immediately. A claim freezes membership.
- [criterion:B16B-SPACE] Match the caller, owner, recipient and source. Keep leaders and followers in one Space and one channel. Erase both tables with the Space.
- [criterion:B16B-RETENTION] Keep the Activity link while a delivery is active. On Activity expiry preserve the Space and the original terminal time.
- [criterion:B16B-POLICY] Use the local quiet interval and a rolling 24-hour count per Space and channel. Apply the exemptions in the matrix.
