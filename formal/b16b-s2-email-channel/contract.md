# Email delivery

B16b/S2 implements ADR 0019 D5–D8 for the current notices.

- [criterion:B16B-SEND] Only a job can claim a due email leader. Commit the claim before transport. Record the result in a separate transaction.
- [criterion:B16B-WINDOW] Freeze the group. Retry a concurrent request under the same delivery ID and with the same content. Stop on conflict, after five retries or at 23 hours.
- [criterion:B16B-POLICY] Check preferences, relevance and capacity again before sending. Serialize claims per Space and channel.
- [criterion:B16B-PRIVATE] Keep personal and financial fields out of minimal copy. Stop before transport if the copy or key is missing.
- [criterion:B16B-OPT] Accept only signed service email changes. Audit each change once. GET leaves the cells intact. Undo restores defaults for the named disabled cells.
- [criterion:B16B-LOCAL] Use lane mail and application origins. Replaying core events and dispatch yields one message for each eligible key. Keep the in-app notice after opt-out.
