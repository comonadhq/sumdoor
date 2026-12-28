# CSV mapping fallback

B11/S2 separates the proposal from the later write to an Import batch. ADR 0010 D4 governs this record.

- `[criterion:B11-BUILD]` The import package does no I/O. Each application that depends on it must deploy when the model package changes.
- `[criterion:B11-REQUEST]` Reject repeated names before extraction. Send only the header and up to two sample rows. Mask email addresses in both, mask digits in samples and keep at most 80 characters per cell.
- `[criterion:B11-SOURCE]` Validate a caller mapping first. Otherwise use a matching preset before the fast model. Without a key, previews and staging replay goldens even in production mode. Production and unknown deployments in that mode have no provider without a key. An invalid answer or missing golden leaves the mapping empty. Only a request that needs an unavailable model gets 503.
- `[criterion:B11-WRITE]` A proposal writes nothing. A later call can update the mapping and signage together on a pending CSV batch in the same Space while its file remains.

The model covers one selected header, up to three sample rows and one possible target batch.
The third row tests the sample cutoff. The negative control allows an extra sample row.
The tests exercise real cells, the Gateway request with a local response and the database roles.
