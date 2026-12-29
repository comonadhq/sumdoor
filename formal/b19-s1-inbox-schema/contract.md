# Inbox identity and Attachment lineage

B19/S1 (#439) implements DS-369. ADR 0010 D4 governs the status of ADR 0009, ADR 0014 and ADR 0022.

- [criterion:INBOX-ORIGINAL] A Space keeps one Inbox item for each first path. Two files from one message can coexist. A repeat preserves the first row, the original path and all work so far. A rollback leaves no new row. All valid classifications have one retention rule.
- [criterion:INBOX-SPACE] The owner reads only their Space. Every read under a service role must also specify a Space. The owner can change sender blocks. Only trusted writers can change provenance, paths, scores and extraction results. Private Broadcast sends only the row ID with the table and operation. An open suggestion uses a Transaction in the same Space. There is at most one open suggestion per Transaction.
- [criterion:INBOX-LEDGER] Ledger alone maintains Attachment links. The pair must share a Space. At most one link can name the same Inbox item. Only a manual file gets a removal snapshot for Undo. Unmatch removes only the specified link. The original remains available.

Deliveries 1 and 2 share a message. Delivery 3 repeats the first file under another message.
Delivery 4 uses the same path in a second Space. Transactions 1 and 2 belong to the first Space.
Transaction 3 belongs to the second. Each committed change is one step. A rollback leaves the state unchanged.

The model keeps only live links and open suggestions. It records the winner for each delivery.
The model checks the result of the most recent read and whether the last Ledger change permits Undo.
The mutation replaces the original path with the message ID. A second document then disappears into the first.
The SQL and query tests check paths, search, roles, retention, visibility and rollback against PostgreSQL.
