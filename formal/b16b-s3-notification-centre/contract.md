# B16b/S3 Notification centre

## Formal claim

- [criterion:CENTRE-SCOPE] A group contains only notify Activities in the caller's Space. The Scope for each row controls its detail and link. A row without a group stands alone.
- [criterion:CENTRE-READ] A foreign or audit ID blocks the entire change. A valid change marks only unread notices. One audit records all changed IDs. A repeat adds no audit.
- [criterion:CENTRE-SETTINGS] A locked cell blocks every change in its request. Reset removes the override. A preference change preserves sibling settings in either write order.
- [criterion:CENTRE-LIVE] Only the owner sees the new notice and the read change. The bell and the list agree after each Broadcast.

## Model boundary

The mixed group has two notices with distinct entity Scopes. The model also has a foreign notice and an audit Activity. The second owner session reads the committed state after each change. The model assumes that each audit and Broadcast succeeds. The browser test checks delivery on the private channel. Door tests check the actual grants, actor, dates, links and copy keys.

The pure function `visibleGroups` selects the visible notices for a fixed view and keeps their order. Applying the same filter twice gives the same groups. The model checks the unread set. The dashboard tests check grouping and the filter.
