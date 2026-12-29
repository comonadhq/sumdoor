# Preserve the original until the User confirms deletion

B19/S7 (#447) records DS-377 under ADR 0010 D4.

- [criterion:DOCUMENT-READ] Check the Space, document and Scope. REST returns the original bytes. Each other Door returns a signed URL for the same bytes.
- [criterion:INBOX-REMOVE] Require confirmation and refuse a linked Attachment. Remove each object before the row. A retry can finish after a partial failure. Audit the deletion once.
- [criterion:INBOX-AGE] The daily job checks the locked row. Only a pending item at least 90 days old can change to no_match. Commit the audit with the change.
- [criterion:INBOX-SECURITY] A retired address cannot receive mail. Rotation has no Undo. Keep addresses and hashes out of events, Activities and security notices.

The model tracks one Inbox item, its original and a preview.
An interruption can leave fewer files for the next attempt.
The negative case permits a commit while files remain.
The tests check the actual bytes, timestamps, access rules, email and audit records.
