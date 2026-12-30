# The MCP catalogue for one request

Source: B25/S7 (#750), ADR 0011 D1, D2, D4, D5 and D7, DS-327 and DS-382.

- [criterion:S7-READ] Register each resource or prompt once. Require every read it needs. A missing Door or a write cannot supply a read.
- [criterion:S7-VIEW] List only the tools, resources, URI patterns and prompts that the current caller can use. Omit a capability when no registration remains.
- [criterion:S7-CALL] Before any call in a batch, reject a disabled read or a missing Scope. State the required Scope for a registered read. Validate IDs and prompt arguments before the read.
- [criterion:S7-DATA] Return data only from the caller's Space. A foreign ID and an unknown ID have the same result. Keep the approved Merchant projection and the Sankey size bound.
- [criterion:S7-WIRE] Keep both protocol revisions on the stateless handler. Reject a missing modern method header and foreign hosts or origins.

## Bounds

Two Spaces issue successive requests. Each request selects a Space, a set of available reads, a set of grants and a set of disabled tools.
Two reads model a primary read and a second dependency. A third tool represents a write.
A resource needs one read. A prompt needs both. A batch requests the resource and the prompt.
The target ID belongs to either Space or has invalid syntax. The model abstracts the database result to the Space that owns it.

The model checks discovery, dispatch and data release. The tests exercise the SDK, the actual Door names, arguments, error bodies, RLS and wire sizes.
