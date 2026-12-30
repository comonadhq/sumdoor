# ChatGPT consent and tool discovery

Source: B25/S8 (#751), DS-383 and ADR 0011 D2, D3, D4 and D6.

- [criterion:S8-AUTH] Discover the server. Register each ChatGPT callback separately. Require the exact registered URI, public client authentication and PKCE S256. Denial returns no code.
- [criterion:S8-SCOPE] Separate the requested Scopes with spaces. Compare all tool names with the grant, including tools that share a Scope. A request alone grants no access.
- [criterion:S8-WIRE] Check both revisions on the stateless handler. Keep the Host, Origin and modern method checks. Report the profile and revision only.
- [criterion:S8-UI] Offer ChatGPT beside the other clients. Keep Skip after refusal. Show Continue when the User returns with an active grant.

## Bounds

The model starts after successful discovery. The User has no active client at the start.
Each registration selects the platform callback or a connector callback. The third URI uses a different path.
The User can deny access or select any nonempty subset of two reads and one write.

A Boolean represents the PKCE check. The model groups a failed check, a mismatched callback and refusal by their effect on access.
The HTTP tests distinguish the responses.

Both revisions list the same four model tools for a given grant. Two tools share one read Scope.
The model represents the active grant by its Scopes. A return to the tab reads the active grant.

The browser test runs the consent page and exchanges the code on the local API. It intercepts both ChatGPT destinations.
A local response to a simulated client gives no evidence of the revision a hosted client uses.
