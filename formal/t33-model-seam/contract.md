# T33 contract: the model seam and the `model-ids` gate

- `[criterion:T33-FAKE-REPLAY]` `fakeProvider` answers a request that equals the request of a golden with the answer of that golden, parsed by the schema of the call. A request with no golden is refused `no_golden`.
- `[criterion:T33-REQUEST-ANONYMOUS]` A request holds instructions, text parts and inline document parts. `goldenSchema` refuses a request with any other field.
- `[criterion:T33-ZERO-RETENTION]` `gatewayOptions()` gives `zeroDataRetention: true` and `only` within `anthropic` and `claudeaws`. `gatewayProvider` sends these options with each call (`SentWithZeroRetention`).
- `[criterion:T33-REFUSALS]` An answer that does not meet the schema is refused `invalid_answer` (`AnswerMeetsSchema`). A Gateway error, a malformed reply, a timeout, a missing key and a role with no model id are refused `unavailable`. A missing key or model id sends nothing (`UnconfiguredSendsNothing`).
- `[criterion:T33-ROOT-PURE]` The root export of `@sumdoor/llm` imports `zod` only. It reads no environment and does no I/O.
- `[criterion:T33-GATE]` `checkModelIds` refuses each Claude model id that is not one of the two Gateway ids, the Files API, Batches, code execution and a gateway literal. It also refuses a generate, stream or agent call without `gatewayOptions()`, an agent hook that drops it, a `generate` or `stream` call on an agent that can drop it, a provider that skips the Gateway, middleware outside the seam, and an import of `@ai-sdk/gateway` outside `packages/llm/src/gateway.ts` (`SentWithZeroRetention`).
