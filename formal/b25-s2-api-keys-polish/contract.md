# Disabled tools on an API key

Source: B25/S2 (#745), ADR 0006 D4 and D5, ADR 0011 D4 and ADR 0019 D1.

- [criterion:KEY-OWNER] Only the owner in the same Space can edit an active key with an AAL2 session. A refusal leaves the key unchanged.
- [criterion:KEY-SAVE] Creation and edits check every tool name against the same registry. Ignore duplicates. An empty list clears restrictions. A repeated selection writes no second audit row. Return only the summary.
- [criterion:KEY-SCOPE] Keep the hash, Scopes and expiry. Both presets omit `billing.write`, `profile.delete` and admin rights. A read key cannot call a write.
- [criterion:KEY-MCP] On the next request, discovery and direct calls use the saved restrictions, even on another API process.
- [criterion:KEY-EMAIL] Creation sends one locked security email to the sign-in address. Omit identifiers, secrets and unsubscribe links. An edit creates only an audit Activity.
- [criterion:KEY-UI] The owner can cancel, save or clear a selection. Reload shows the saved selection. Another User cannot see the key.

## Bounds

One key has two possible presets and two registered tools. A request can name either tool, both, neither, a duplicate or an unknown name.
Six callers represent the owner, lower assurance, two ownership mismatches, an API key and an OAuth token.
An active key can expire or the owner can revoke it. A second process can hold an earlier view.

Each edit represents a transaction under a row lock. The model compares the committed state with the next MCP request.
The tests check the actual registry, database fields, email content, cache and dashboard.
