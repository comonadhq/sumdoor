# Transaction exports for B09/S7

The owner of a Space can request an export of its visible Transactions. The API writes the zip before the job can report completion.
The job can also fail after the upload. The presence of the file alone gives no right to a link.

- `[criterion:B09-S7-ACCESS]` Only the owner of the Space can read a link for a completed export. The file contains only the selected Transactions that remain visible (`PrivateLink`).
- `[criterion:B09-S7-TIME]` A link lasts at most 24 hours. No link lasts beyond seven days from the request (`BoundedLink`).
- `[criterion:B09-S7-STATE]` A run can resume until it completes or fails. Both outcomes are final (`TerminalState`).
- `[criterion:B09-S7-NOTICE]` The job can write one notice after completion. A second attempt to write the notice has no effect (`OneNotice`).

The model covers one job, two readers and six times from the request through expiry.
The negative control removes the owner test from `Read`. TLC must find a violation of `PrivateLink`.
The tests use real rows and files to examine the selection, archive, grants and link duration.
The model makes no claim about the availability of Storage or delivery of a task.
