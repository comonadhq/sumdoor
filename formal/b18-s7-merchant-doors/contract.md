# B18/S7 Merchant Doors

- `[criterion:B18-QUOTAS]` Check the Space history after each call takes the lock. A full queue, full week or active pause prevents a submission. Only one call can take the last place. Each Door reports the reason, count, date and delay.
- `[criterion:B18-PROPOSAL]` Check consent, convert the name to NFC and check the domain without a network request. Only approved matches reach the User.
- `[criterion:B18-RESOURCE-ACCESS]` A caller needs the read Scope for discovery and direct reads. The resource and tool show the same approved Merchant. Each private name and logo stays in its Space.
- `[criterion:B18-REVIEW]` Only a Platform Admin with governance at AAL2 can read the queue and confirm a decision. The queue omits Space IDs. CLI help identifies the Scope and confirmation flags.

The model covers both call orders and a read before discovery. The tests check the actual clock, transport responses and private data.
