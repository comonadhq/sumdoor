# Pending register fragment — `alex/b05-s6-developer-settings`

- **Session:** B05/S6 (#212) · PR #484
- **Date:** 2026-11-25
- **Lane:** ops

## Programme §5 row updates

- `B05`: S6 (#212) shipped (`developer.*` Portal-only doors, `privilegedProcedure` DS-8 commit refusal + `afterMutation`, Settings › Developer UI, persona isolation, screenshots, and bounded model). Only S5 (#200, depends on B03/S2 + B04/S4) remains in B05.

## Decisions / notes for board fold

- `afterMutation` records privileged writes in `private.platform_audit` inside the same `privilegedProcedure` transaction (temporarily clearing and restoring `app.audit_actor_id` around `private.record_platform_operation(null, ...)` and advancing `markAuditRecorded`), leaving `private.activities` fan-out to B07.
- Enabled `[auth.mfa.totp]` (`enroll_enabled = true`, `verify_enabled = true`) in `packages/supabase/supabase/config.toml` and `config.toml.template` so local and CI stacks support real TOTP AAL2 verification for `privilegedProcedure` mutations.
