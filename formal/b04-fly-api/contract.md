# B04/S1 — Fly API packaging, health probes, log and Sentry redaction, and address rate limit

- [criterion:H-probes] `packages/health` probes return `ok`, `not_available` on failure or timeout, and `not_configured` when credentials are unset, without leaking credentials.
- [criterion:H-routes] `GET /health` returns 200 with build SHA, `GET /health/ready` returns 503 `not_available` when the database is unreachable, and `GET /health/dependencies` reports Resend and Trigger status.
- [criterion:H-redaction] Planted email, currency amount, minor-unit amount, IBAN, sort code, account number, and IPv4/IPv6 client addresses reach zero pino log lines and zero Sentry `beforeSend` events; Sentry activates only when `NODE_ENV=production` and `SENTRY_DSN` is set; Fly manifests define no `release_command`.
- [criterion:L-limit] The `/v1` principal rate limit continues to enforce 60 calls per minute per resolved principal alongside the new address layer.
- [criterion:L-address-limit] The `/v1` address rate limit counts each `Fly-Client-IP` up to 300 calls per minute before bearer resolution, refuses the 301st with 429 and `Retry-After`, admits other addresses, and leaves calls without `Fly-Client-IP` (including `X-Forwarded-For` only) uncounted.
