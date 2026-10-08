# R16 — Anthropic tool search / deferred tool loading through the AI SDK provider

**What:** Can Nech's in-app assistant pick from ~150 MCP-derived door tools with Anthropic's server-side tool search (`defer_loading`) through the Vercel AI SDK Anthropic provider and AI Gateway? This note covers the API shape, limits, cost and the embeddings fallback.
**Why:** B24 (chat-first home and assistant, D32) needs a way to choose tools that fits D36 (Anthropic only, via AI Gateway) and replaces midday's `toolpick` with OpenAI embeddings.
**How:** Anthropic API docs, AI SDK docs and published package source, Vercel AI Gateway docs and live model API, `vercel` CLI source and vercel/ai issues, all read 2026-10-08. No live Gateway call was made (needs account access).

## Answer

**Yes for the API and the SDK. The AI Gateway step is plausible but unproven.** Tool search is generally available with no beta header on every model D36 names (Haiku, Sonnet and Opus 5.5). It accepts up to 10,000 deferred tools and costs nothing beyond normal input tokens. The AI SDK Anthropic provider supports it through `anthropic.tools.toolSearchBm25_20251119()` plus `providerOptions.anthropic.deferLoading: true` on each tool, in both AI SDK 7 and the v6 line. No Vercel document mentions tool search. Vercel's CLI turns Claude Code's tool search on, but against a dedicated `https://ai-gateway.vercel.sh/claude-code` base URL, so it shows `tool_reference` pass-through on that path only. Vercel's own Messages API page tells Claude Code and Agent SDK users to strip beta fields when routing to Bedrock or Vertex. The AI SDK-native Gateway route Nech uses is untested.

**What this decides for B24 (D36 stays as it is):**
- Use Anthropic BM25 tool search. Defer every door except 3–5 frequently used ones.
- On the assistant route, restrict the Gateway to `only: ['anthropic','claudeaws']`. Bedrock and Vertex are the likely failure points.
- Make a one-session Gateway spike the first step of B24.
- Replace the "Gemini embeddings" fallback with fallbacks that keep Anthropic as the only model provider:
  - (a) a custom search tool that returns `tool_reference` blocks from a local lexical index;
  - (b) AI SDK 7's own `toolSearch()` in code mode.
- Use embeddings from the Gateway only if the evals show that search misses tools it should find.

## Findings

1. **How the API works.** You add `{type:"tool_search_tool_bm25_20251119", name:"tool_search_tool_bm25"}` to the request. A regex variant also exists, where Claude writes Python `re.search` patterns.
   - Every request carries the full definition of every tool. Deferred tools are marked `defer_loading: true`, and at least one tool must stay non-deferred or the API returns a 400.
   - Claude's search shows up as a `server_tool_use` block followed by a `tool_search_tool_result`. The result holds `tool_reference` blocks (5 by default), and the API expands them into full definitions itself.
   - Pass these back unchanged; never send a `tool_result` for a `srvtoolu_…` ID. Search covers names, descriptions and argument names/descriptions; found tools stay usable in later turns.
   - Source: [Tool search tool](https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-search-tool) (2026-10-08).
2. **Limits.**
   - Up to 10,000 deferred tools per request. Claude can set `limit` anywhere from 1 to 10,000.
   - Regex patterns can be up to 200 characters; BM25 queries up to 500.
   - Failed searches come back as HTTP 200 with one of these errors: `invalid_tool_input`, `unavailable`, `too_many_requests`, `execution_time_exceeded`. The docs give no numeric rate limit.
   - A deferred tool can't carry `cache_control` (the API returns a 400).
   - Works with strict mode, streaming and Batches; eligible for zero data retention. Anthropic says selection worsens beyond 30–50 tools.
   - Sources: [Tool search tool](https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-search-tool), [Features overview](https://platform.claude.com/docs/en/build-with-claude/overview) (2026-10-08).
3. **Models.** Both variants work on Fable 5/5.1, Mythos 5/5.1, Opus 5.5/5/4.8/4.7/4.6/4.5, Sonnet 5.5/4.6/4.5 and Haiku 5.5/4.5. They don't work on Opus 4.1 or anything earlier. Source: [Tool search tool](https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-search-tool#model-compatibility) (2026-10-08).
4. **Cost.**
   - Anthropic doesn't charge for tool search as a separate server tool. Definitions that a search loads are billed as ordinary input tokens.
   - The tool-use system prompt adds 286 tokens on the 5.5 models.
   - Sonnet 5.5 costs $2 per million input tokens and $0.10 per million cache-read tokens. Haiku 5.5 costs $0.10 and $0.01 for prompts up to 100k tokens.
   - The AI Gateway adds no markup.
   - Deferred tools are not part of the cached prompt prefix, and discovered tools are added later in the conversation, so the prompt cache survives. Editing tool definitions, by contrast, clears the whole cache.
   - Sources: [Tool search tool](https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-search-tool#usage), [Pricing](https://platform.claude.com/docs/en/about-claude/pricing), [Tool use with prompt caching](https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-use-with-prompt-caching), [AI Gateway pricing](https://vercel.com/docs/ai-gateway/pricing) (2026-10-08).
   - *My estimate, unsourced:* at ~200 tokens per door, 150 doors loaded up front ≈ 30k tokens per step (≈$0.003 cached, $0.075 cache write on Sonnet 5.5) versus ~1–2k with search. Money is immaterial for one user; context and accuracy are the gain.
5. **Platforms.** Tool search is generally available on the Claude API, Claude Platform on AWS, Bedrock, Google Cloud and Foundry. On Bedrock it works only through InvokeModel, not Converse. Sources: [Features overview](https://platform.claude.com/docs/en/build-with-claude/overview), [Tool search tool](https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-search-tool) (2026-10-08).
6. **AI SDK provider.**
   - Documented: `toolSearchBm25_20251119()`/`toolSearchRegex_20251119()`, `deferLoading`, and custom search where `toModelOutput` returns `{type:'custom', providerOptions:{anthropic:{type:'tool-reference', toolName}}}`; the 5.5 models are listed.
   - In the published `@ai-sdk/anthropic` 4.0.76 source, `deferLoading` becomes `defer_loading` and the server tool types are sent, with no beta header for them. Version 3.0.128 (`ai-v6` tag) contains the same code.
   - Sources: [AI SDK Anthropic provider](https://ai-sdk.dev/providers/ai-sdk-providers/anthropic#tool-search), [npm @ai-sdk/anthropic 4.0.76](https://www.npmjs.com/package/@ai-sdk/anthropic/v/4.0.76) (2026-10-08).
7. **AI SDK 7's own tool search.**
   - `ai` 7 (not v6) exports `toolSearch()` with `deferLoading: true` on each tool, and that includes tools from `client.tools()`. It ranks by keyword by default, or accepts a custom `search` callback.
   - In direct mode, discovered tools are added to the provider's tool list, which "can invalidate the cached prompt prefix". In code mode with `toolDiscovery:'conversation'`, the tool definitions stay unchanged and the cache is kept.
   - Discovered tools last one generation (Anthropic-native ones persist across turns).
   - Sources: [AI SDK Tool Search](https://ai-sdk.dev/docs/ai-sdk-core/tool-search), `ai` 7.0.133 source (2026-10-08).
8. **Known AI SDK problems.**
   - Anthropic can send a search result in the *next* response; the SDK has handled this since [PR #11931](https://github.com/vercel/ai/pull/11931).
   - [#21919](https://github.com/vercel/ai/issues/21919) is still **open** and was reproduced on `claude-sonnet-5-5` on 2026-10-01. If you save the conversation as UI messages and replay it with `convertToModelMessages`, that delayed result moves position, so every later turn misses the prompt cache. The fixes, [#21924](https://github.com/vercel/ai/pull/21924) and [#21971](https://github.com/vercel/ai/pull/21971), have not been merged (2026-10-08).
9. **AI Gateway.**
   - The AI SDK Gateway docs say provider-executed tools work by importing the provider's tool definitions. The caveat that some "may not work through AI Gateway" is about tools that need account-specific configuration, such as Claude Agent Skills; tool search needs none. No Vercel page mentions tool search.
   - Vercel's CLI is indirect first-party evidence. In `vercel` 63.1.0, `vercel ai-gateway setup` (the older `ai-gateway coding-agents setup` is a hidden alias) writes `ENABLE_TOOL_SEARCH: "true"` into Claude Code's settings, together with `ANTHROPIC_BASE_URL=https://ai-gateway.vercel.sh/claude-code`. That is a dedicated path, not the generic Messages base URL `https://ai-gateway.vercel.sh`. Claude Code otherwise turns tool search off behind other hosts "since most proxies don't forward `tool_reference` blocks", so Vercel is effectively saying that path forwards them.
   - Counter-evidence: Vercel's Anthropic Messages API page tells Claude Agent SDK users to set `CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS=1` "when routing through providers like Bedrock or Vertex AI that reject those fields" (beta headers and beta tool-schema fields). That setting keeps Claude Code's tool search off.
   - `@ai-sdk/gateway` 4.0.108 forwards the whole call to the Gateway server, including provider tools and each tool's `providerOptions`. Pass-through therefore depends on the Gateway's server-side Anthropic adapter.
   - None of this shows the `@ai-sdk/gateway` route working.
   - Sources: [AI SDK Gateway: provider-executed tools](https://ai-sdk.dev/providers/ai-sdk-providers/ai-gateway#provider-executed-tools), [Claude Code MCP docs](https://code.claude.com/docs/en/mcp), [npm vercel 63.1.0](https://www.npmjs.com/package/vercel/v/63.1.0), [Anthropic Messages API with AI Gateway](https://vercel.com/docs/ai-gateway/sdks-and-apis/anthropic-messages-api) (2026-10-08).
10. **Gateway routing.**
    - The Gateway serves the Claude 5.5 models from four providers: `anthropic`, `bedrock`, `claudeaws` and `vertexAnthropic`.
    - By default every provider routes globally. Pinning a region (`providerOptions.gateway.inferenceRegion`) is opt-in and costs 10% more. `anthropic` offers only a US pin, `bedrock` offers US and EU (eu-central-1), `vertexAnthropic` offers US and EU, and `claudeaws` offers none.
    - `providerOptions.gateway.only` and `order` restrict this per request at no cost. A team-wide allowlist costs $0.10 per 1,000 successful requests.
    - *Secondary evidence:* a user reported in December 2025 that Gateway-to-Bedrock rejected provider-defined tool schemas ([#11439](https://github.com/vercel/ai/issues/11439)).
    - Sources: [Gateway endpoints API](https://ai-gateway.vercel.sh/v1/models/anthropic/claude-sonnet-5.5/endpoints), [Provider routing](https://vercel.com/docs/ai-gateway/models-and-providers/provider-options), [Regional inference](https://vercel.com/docs/ai-gateway/security-and-compliance/regional-inference), [AI Gateway pricing](https://vercel.com/docs/ai-gateway/pricing) (2026-10-08).
11. **Fallback economics.**
    - A custom client-side search that returns `tool_reference` blocks keeps the caching benefit of `defer_loading` ([Tool search tool](https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-search-tool#custom-tool-search-implementation)).
    - The Gateway lists `google/gemini-embedding-001` at $0.15 per million tokens and `voyage/voyage-4-lite` at $0.02. Embedding all 150 descriptors (about 30k tokens) would cost under $0.01 ([Gateway models API](https://ai-gateway.vercel.sh/v1/models), 2026-10-08).
    - midday's `toolpick` swaps `activeTools` at every step. The SDK then sends only the active tools, so the tool list changes every step and the whole cache is lost each time (`apps/api/src/chat/tools.ts`; [Tool use with prompt caching](https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-use-with-prompt-caching)).

## Implications for Nech

- **B24 brief, step S1 (spike, about one session):** call Haiku 5.5 through `@ai-sdk/gateway` with BM25 search and three deferred dummy tools, using `only:['anthropic']`, then `['claudeaws']`, then `['bedrock']` (expected to fail).
  - Check `tool_search_tool_result` returns, a second turn works and `usage.cache_read_input_tokens` > 0. On failure use fallback (a)/(b); keep D36.
- **B24 brief, runtime:**
  - Build on AI SDK 7, not midday's v6.
  - Remove `toolpick`, `prepareStep`/`activeTools` and `@ai-sdk/openai`.
  - Give every door tool from `client.tools()` the setting `providerOptions.anthropic.deferLoading: true`, except an `alwaysLoad` set of 3–5 doors, for example `transactions_search`, `accounts_list` and `insights_summary`.
  - Cache breakpoint on a non-deferred tool; `gateway: { only: ['anthropic','claudeaws'] }` on the assistant route.
- **B24 brief, conversation history:** until #21919 is fixed, store the turns as model messages (`response.messages`), not as UI messages. Alternatively, pin an AI SDK release that includes #21924 or #21971.
- **ADR 0011 (MCP seam) and B05 (doors registry):** add `alwaysLoad` and keyword-rich descriptions to door descriptors; prefix tool names by bounded context (`envelopes_*`, `trips_*`), as Anthropic recommends; list tool categories in the system prompt.
- **D62 evalite:** add a discovery-recall eval (expected door in `tool_reference` results or calls per golden prompt), comparing BM25, regex and a custom index.
- **D36 / env inventory:** no Gemini or OpenAI keys are needed. The model IDs on the Gateway use dots (`anthropic/claude-sonnet-5.5`, according to the models API), so the `model-ids` gate should validate against that list.
- **Plan text:** R14 in the plan should read R16.

## Unresolved

- Whether the `@ai-sdk/gateway` route passes tool search through, per upstream (`anthropic`, `claudeaws`, `bedrock`, `vertexAnthropic`) — needs a Gateway key and the S1 spike.
- Residency. On the Gateway, `anthropic` and `claudeaws` route globally by default and cannot be pinned to the EU (`anthropic` has only a US pin, at +10%). Only `bedrock` and `vertexAnthropic` can be pinned to the EU, and those are the routes most likely to reject tool search. Whether global routing fits the residency stance is a human decision. Whether EU Bedrock or Vertex passes tool search through needs the spike.
- Real door-descriptor token size (replaces the finding-4 estimate) — measure after B05.
- When #21924 or #21971 will ship.
- The rate limit behind `too_many_requests`, which is not documented.

## Sources

- https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-search-tool (2026-10-08)
- https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-use-with-prompt-caching (2026-10-08)
- https://platform.claude.com/docs/en/about-claude/pricing (2026-10-08)
- https://platform.claude.com/docs/en/build-with-claude/overview (2026-10-08)
- https://ai-sdk.dev/providers/ai-sdk-providers/anthropic#tool-search (source: github.com/vercel/ai `content/providers/01-ai-sdk-providers/05-anthropic.mdx`, 2026-10-08)
- https://ai-sdk.dev/docs/ai-sdk-core/tool-search (2026-10-08)
- https://ai-sdk.dev/providers/ai-sdk-providers/ai-gateway#provider-executed-tools (2026-10-08)
- npm tarballs: `@ai-sdk/anthropic` 4.0.76 and 3.0.128, `ai` 7.0.133 and 6.0.302, `@ai-sdk/gateway` 4.0.108, `vercel` 63.1.0 (2026-10-08)
- https://github.com/vercel/ai/issues/21919, /issues/11849, /pull/11931, /pull/21924, /pull/21971, /issues/16245, /issues/11439, /issues/13337 (2026-10-08)
- https://vercel.com/docs/ai-gateway/models-and-providers/provider-options (2026-10-08)
- https://vercel.com/docs/ai-gateway/pricing (2026-10-08)
- https://vercel.com/docs/ai-gateway/inputs-and-tools/tool-use (2026-10-08)
- https://vercel.com/docs/ai-gateway/sdks-and-apis/anthropic-messages-api (2026-10-08)
- https://vercel.com/docs/ai-gateway/security-and-compliance/regional-inference (2026-10-08)
- https://ai-gateway.vercel.sh/v1/models and https://ai-gateway.vercel.sh/v1/models/anthropic/claude-sonnet-5.5/endpoints (2026-10-08)
- https://code.claude.com/docs/en/mcp (2026-10-08)

## Verification

2026-10-08 · adversarial re-check against the primary sources (Anthropic docs pages, the AI SDK docs, the published npm tarballs `@ai-sdk/anthropic` 4.0.76/3.0.128, `ai` 7.0.133/6.0.302, `@ai-sdk/gateway` 4.0.108 and `vercel` 63.1.0, the GitHub API for vercel/ai, the live Gateway models API and the Vercel docs). Result: **11 verified, 2 corrected, 0 refuted.**

| # | Claim | Verdict | Note |
|---|---|---|---|
| 1 | API shape, `defer_loading`, at least one non-deferred tool or 400, no beta header | Verified | The quick-start cURL sends only `anthropic-version`. vercel/ai #16245 was closed after the beta header turned out not to be needed. |
| 2 | Limits: 10,000 deferred, 5 by default (`limit` 1–10,000), regex 200, BM25 500, no `cache_control` on deferred tools | Verified | Quoted from "Limits" and "Prompt caching". |
| 3 | Models: 5.5 family back to 4.5; not Opus 4.1 or earlier | Verified | The table also lists Mythos 5/5.1 (added). |
| 4 | Not metered separately; loaded definitions billed as input | Verified | "Tool search isn't metered as a separate server tool." Pricing figures (Sonnet 5.5 $2/$0.10, Haiku 5.5 $0.10/$0.01 up to 100k tokens, 286-token tool prompt) match the pricing page. |
| 5 | Deferred tools sit outside the cached prefix; editing tool definitions clears the whole cache | Verified | From the "Tool use with prompt caching" table. |
| 6 | GA on Claude API, Claude Platform on AWS, Bedrock (InvokeModel only), Google Cloud and Foundry; ZDR eligible | Verified | Features overview, "Tool infrastructure" row. |
| 7 | `@ai-sdk/anthropic` 4.0.76 / 3.0.128 implement tool search and map `deferLoading` to `defer_loading` | Verified | In both tarballs the tool-search cases add no beta. Only `inputExamples` and `allowedCallers` add `advanced-tool-use-2025-11-20`. |
| 8 | vercel/ai #21919 is open and the fix PRs are unmerged | Verified | #21919 is open. #21924 and #21971 are open and unmerged. The bot's live reproduction ran on `claude-sonnet-5-5` on 2026-10-01. |
| 9 | No Vercel doc confirms tool search through the Gateway | Verified, with context | The "may not work" caveat is about tools that need account-specific configuration. Added: Vercel tells users routing Claude Code to Bedrock or Vertex to strip beta fields, and `@ai-sdk/gateway` forwards tools and their `providerOptions` to the server. |
| 10 | Vercel CLI sets `ENABLE_TOOL_SEARCH=true` behind the Gateway | **Corrected** | The command is `vercel ai-gateway setup`; `coding-agents setup` is a hidden alias. It points Claude Code at a dedicated `/claude-code` base URL, so this is evidence for that path only, not for the generic Messages endpoint. |
| 11 | Four Claude providers on the Gateway; `only` per request is free; team-wide allowlist $0.10 per 1,000 | **Corrected** | The provider list and prices hold. The finding's "`anthropic` (US only)" was a misreading: routing is global by default, and `inference_regions` lists opt-in pins (+10%). `anthropic` has a US pin only; EU pins exist only on `bedrock` and `vertexAnthropic`. |
| 12 | AI SDK 7 `toolSearch()`: direct mode can invalidate the cache; code mode with `toolDiscovery:'conversation'` keeps it | Verified | `toolSearch` is in the `ai` 7.0.133 typings and absent from 6.0.302. |
| 13 | Gateway embeddings: `gemini-embedding-001` $0.15/M, `voyage-4-lite` $0.02/M | Verified | Live `/v1/models`. |

Also checked: #11439 (its body notes that Gateway-to-Bedrock rejected the provider-defined tool schema; the main bug was closed on 2026-01-05), Gateway "no markup", and the plan's "R14 verifies" typo (line 326 of the plan of record).

**What changed:**
- **Answer:** the Gateway step went from "probably fine" to "plausible but unproven". The CLI evidence now names the `/claude-code` path, and Vercel's Bedrock/Vertex beta-stripping advice is added.
- **Gateway pin:** the `only: ['anthropic','claudeaws']` recommendation stands and is better supported.
- **Finding 9:** adds the counter-evidence and how `@ai-sdk/gateway` forwards requests.
- **Finding 10:** the residency framing is fixed.
- **S1 spike:** now covers `claudeaws` as well.
- **Residency (Unresolved):** the item is restated. `anthropic` and `claudeaws` route globally and cannot be pinned to the EU.
- **Not re-checked:** midday's `toolpick` and `activeTools` behaviour (`apps/api/src/chat/tools.ts`), which is not decision-critical.
