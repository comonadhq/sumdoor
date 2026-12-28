# Pending register rows for `alex/s0-652-jpeg-exif-orientation`

Stack lane: `a`

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-233 | **JPEG orientation on Attachments.** The API reads the first valid EXIF Orientation in IFD0 before the first scan. It rejects a second frame header. For values 2 to 8, it uses `Bun.Image` to rotate or mirror the pixels and encode a new JPEG. Each API process runs one transform at a time. Only that transform copies the JPEG for decode. Before decode, the API permits up to 64 scans for progressive JPEGs (SOF2) and 4 for other frames. It starts at JPEG quality 80. If the result exceeds 10 MiB, it tries 65 and then 50 until the file fits. The API checks the DS-231 limits on input and output and removes all APP and COM segments from the new JPEG. If the value is 1 or the file has no valid orientation, the API preserves the original scans without a pixel decode. | 2026-12-28 | session S0 — JPEG EXIF orientation (#652) | `apps/api/src/services/ledger/attachment-file.ts` | S0 (#652) |
