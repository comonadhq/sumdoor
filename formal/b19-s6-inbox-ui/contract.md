# A document supplies the same facts to the Inbox and onboarding

B19/S6 (#446) records DS-376 under ADR 0010 D4.

- [criterion:INBOX-CREATE] Require both write Scopes, an explicit signed amount and a visible manual Account in the same currency. Insert once. Link the original and read the Transaction again before commit. On failure, discard the writes and the balance request.
- [criterion:INBOX-PRIVACY] Only the owner can confirm rotation at AAL2. Each rotation produces a new address. Keep only the time in both Activity payloads. Keep the address and its hash out of the audit and the locked email. Record a sender change by ID and state.
- [criterion:INBOX-FACTS] Show the same address in both views. Only email in the same Space completes the optional step. On replay, keep the original file. A linked file leads back to the Inbox. Unmatch keeps the original. Undo restores the current link once, even without a Match suggestion.

The model follows one upload through email, two rotations and one attempt to create a Transaction.
Eligibility covers the document, Account, currency and amount. A failed link or read can cause rollback.
The negative case accepts one write Scope. The insert then violates `Authorised`.
Tests check SQL visibility, live updates, signed previews, Undo and the contents of each Door response.
