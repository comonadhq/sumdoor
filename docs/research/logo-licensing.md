# R4 — Logo.dev self-hosting terms and Brandfetch free-tier rules

**What.** This note answers three questions. Which Logo.dev plan lets Nech store the files that `GET /v2/brands/logo` returns? What is Brandfetch's free Logo API allowance? Does Brandfetch tolerate a server-side `HEAD` existence check?
**Why.** The B18 logo resolution chain and the B32 mirror (`merchants.sync_logo` → Supabase Storage) were gated on these licence facts (D46; the plan's cost envelope includes "Logo.dev $33 if mirrored").
**How.** On 8 October 2026 I read both vendors' pricing pages, docs, changelogs, API reference and terms, plus Wayback snapshots that explain the earlier conflicting copies. I contacted neither vendor, so there is no written confirmation yet.

## Answer

- **Logo.dev: every plan, including Startup, now allows self-hosting** of what `GET /v2/brands/logo` returns. The pricing FAQ and the self-hosting guide both say so. The "Pro and Enterprise only" wording the earlier research found was real but is now out of date. It was live until at least 17 June 2026 (guide) and 10 July 2026 (pricing). The Wayback Machine has no later capture of either page and the changelog is silent, so the change can only be dated to between 10 July and 8 October 2026; the September 2026 API v2 launch is the likely occasion, but that is an inference. The limit is no longer the plan tier but **API credits**. A logo costs 2 credits, so Startup's $15 monthly grant covers about **750 billable logo lookups a month** (a known brand with no logo is billed too), and only Pro and Enterprise can buy more credits. The ToS (28 July 2026) does not incorporate the FAQ, licenses no logos, and is silent on keeping copies after cancellation. Written confirmation would now confirm published policy, not negotiate it.
- **Brandfetch free tier: 1,000,000 Logo API requests a month, as a soft limit.** It rose from 500K in September 2026. 500K is still the Brand Search allowance. Brandfetch's own pricing FAQ still says 500K, which is out of date.
- **A server-side `HEAD` on `cdn.brandfetch.io` is not tolerated.** The docs forbid programmatic access and say a valid client ID does not exempt a script from the `automated_traffic` redirect. GTC §2.6 bans automated extraction. The probe would also give a false answer: a 302 redirect, not a 404. The only sanctioned `HEAD` is on the Brand API, and only on paid plans.

**Decision for Nech:** Startup ($33/mo) is enough to license the B32 mirror. Keep D46's order (provider logos and the Brandfetch hotlink first, Logo.dev mirror second), but change the gate from "after written terms" to "terms snapshot recorded and confirmation email sent". Brandfetch stays a browser-only hotlink: no server probe and no storage.

## Findings

1. Logo.dev pricing FAQ: "On every plan, you can store anything the Logo.dev API returns, logo files included, and serve it from your own servers or CDN." CDN images must be loaded from `img.logo.dev` "instead of proxying or copying them." ([pricing](https://www.logo.dev/pricing), read 2026-10-08)
2. Self-hosting guide: "Every plan can self-host the images that the Logo.dev API returns." Call `GET /v2/brands/logo` from the server with the secret key, and store the file, not the expiring URL. Save the `etag` and re-download on `brand.updated`. "Don't download from the CDN to build your own copy." ([self-hosting](https://www.logo.dev/docs/platform/self-hosting), 2026-10-08)
3. History: the guide's 9 February and 17 June 2026 snapshots read "Pro and Enterprise plans include a license to store logos on your own infrastructure for as long as your subscription is active". July 2026 pricing listed "Self-host & cache logos" as a Pro feature. The September 2026 changelog shipped API v2 (logo files and webhooks). The changelog does not mention the policy change, and the Wayback Machine holds no capture of the guide after 17 June or of pricing after 10 July 2026, so the change falls between 10 July and 8 October 2026; tying it to the v2 launch is an inference. ([Wayback guide 17 Jun](https://web.archive.org/web/20260617095613/https://www.logo.dev/docs/platform/self-hosting), [Wayback pricing 10 Jul](https://web.archive.org/web/20260710111405/https://www.logo.dev/pricing), [changelog](https://www.logo.dev/docs/changelog), 2026-10-08)
4. Credits:
   - A Logo request costs 2 credits, billed once per brand domain per 24 hours.
   - `202` (still indexing) and `404` for a brand that isn't found are free, and so are retries.
   - "A brand that is found is billed, even if it has no image of the kind you asked for." The logo API reference also answers `404` when "the brand has no logo", so a `404` from `/v2/brands/logo` is not reliably free. The two pages conflict.
   - Downloads from the temporary URL are neither billed nor counted as CDN requests.
   - "One credit is 1¢" (pricing page). Monthly grants are $5 / $15 / $150 for Community / Startup / Pro.
   - Only Pro and Enterprise can buy more, at $10 per 1,000 credits.
   - When credits run out the API returns `402`; there is never an overage charge.
   - The Startup grant was raised on 30 September 2026 (the changelog says only that it "is larger" and gives no old figure).

   ([credits](https://www.logo.dev/docs/platform/credits), [pricing](https://www.logo.dev/pricing), [changelog](https://www.logo.dev/docs/changelog), 2026-10-08)
5. Plan limits:

   | Plan | API req/min | Concurrent | Webhook endpoints | Subscribed brands |
   |---|---|---|---|---|
   | Startup | 100 | 5 | 1 | 5,000 |
   | Pro | 500 | 15 | 10 | 50,000 |

   Community has no webhooks and needs attribution for commercial projects, which include anything a company owns, even before revenue. Only Brand lookups (`GET /v2/brands`, `GET /v2/brands/{id}`) subscribe to a brand automatically; "logo and brandmark lookups, search, and image downloads never subscribe you". A logo-only flow must call `PUT /v2/brands/{id}/subscription` with the `brand_id` from the logo response. At the cap the API returns `409 limit_exceeded`. ([pricing](https://www.logo.dev/pricing), [webhooks](https://www.logo.dev/docs/webhooks), [attribution](https://www.logo.dev/docs/platform/attribution), 2026-10-08)
6. The `/v2/brands/logo` response carries `brand_id`, a temporary `url`, `etag`, `blurhash`, source size and format, and `expires_at` (about a day after the lookup). `size`, `format` and `theme` are parameters of the temporary download URL, not of the API query. The route needs a secret (`sk_`) key; a publishable key is refused. A `merchant=` (card descriptor) parameter is announced, but it returns `403` for every account. ([API ref](https://www.logo.dev/docs/api-reference/logos/get-a-logo), 2026-10-08)
7. Fair use (all plans): don't fetch CDN images "from a script or a crawler"; store via the API. Bulk scraping for redistribution is not allowed, and logos remain the trademark owners' property. ([fair use](https://www.logo.dev/docs/platform/fair-use), 2026-10-08)
8. Logo.dev ToS, last updated 28 July 2026:
   - Supplemental terms bind only if they "expressly state they are part of these Terms".
   - Third-party IP is supplied "without granting of a license thereto".
   - On termination, "all rights to use and access granted hereunder shall cease immediately".
   - "Custom legal terms" are Enterprise-only.

   ([terms](https://www.logo.dev/legal/terms), [pricing](https://www.logo.dev/pricing), 2026-10-08)
9. Brandfetch Logo API: "a fair use rate limit of 1,000,000 requests per month for free". It is a soft limit; far beyond it, requests get `429 quota_exceeded`. Throughput is capped at 1,000 requests per 5 minutes per IP and 2,400 per 5 minutes per customer. ([Logo API overview](https://docs.brandfetch.com/logo-api/overview), 2026-10-08)
10. The September 2026 changelog entry "Bigger Logo API allowances" raised Free from 500,000 to 1,000,000 and Growth from 1M to 5M. Brand Search was unchanged. The pricing table agrees (Free: "Logo renders 1M/mo", "Brand searches 500K/mo"), but the pricing FAQ still says "Logo CDN and Brand Search up to 500K requests/mo each" and that Logo API images "can be cached locally". Both FAQ lines are stale and contradict the docs. ([changelog](https://docs.brandfetch.com/changelog/overview), [pricing](https://brandfetch.com/developers/pricing), [pricing.md](https://brandfetch.com/developers/pricing.md), 2026-10-08)
11. Brandfetch hotlinking:
    - Requests must carry a `Referer`. The page's `Referrer-Policy` must be `origin`, `origin-when-cross-origin`, `strict-origin`, `strict-origin-when-cross-origin` or `unsafe-url`.
    - "Programmatic access to logo images is not permitted."
    - "A valid client ID does not exempt a request from the `automated_traffic` check. A command-line fetch with a working client ID is still redirected."
    - `fallback/404` returns an empty 404, cached for up to 7 days.

    ([Logo API overview](https://docs.brandfetch.com/logo-api/overview), 2026-10-08)
12. Brand API `HEAD /v2/brands/domain/{domain}` is the sanctioned availability check and never uses quota, but it is paid-only: Free gets `403 paid_plan_required`. It reports whether Brandfetch holds the brand, not whether an icon exists. Growth costs $129/mo or $1,188/yr. ([prefetch ref](https://docs.brandfetch.com/reference/brand-api-prefetch-domain), [pricing.md](https://brandfetch.com/developers/pricing.md), 2026-10-08)
13. Brandfetch GTC (undated; Brandfetch SA, Switzerland):
    - Content is delivered "through hotlinks", or via caching only "upon specific written agreement".
    - §2.6 bans "scraping data at scale or through any automated means".
    - The GTC incorporate "product-specific guidelines".
    - Any cache licence lasts 30 days, renewed by an API call; no licence covers the logos themselves.

    The Custom plan lists "Self-hosted assets". ([terms](https://brandfetch.com/terms?mode=dev), [pricing](https://brandfetch.com/developers/pricing), 2026-10-08)

## Implications for Nech

- **D46 / decision log:** change "Logo.dev mirror after written self-host terms" to "Logo.dev mirror on Startup once the terms snapshot is recorded and the confirmation email is sent". The cost envelope stays at $33/mo.
- **New ADR "Logo sources and licences":** archive today's Logo.dev and Brandfetch terms pages; both vendors changed limits within the last month.
- **B18 `merchants.sync_logo`:**
  - Call `GET /v2/brands/logo?domain=` from Trigger/Fly only, using the secret key.
  - Download the temporary URL with `format=webp&size=256` (download-URL parameters, not API query parameters) and store it at `merchant-logos/{merchant_id}.webp`.
  - Record `logo_etag`, `logo_brand_id` and `logo_source='logodev'`.
  - Run lazily, the first time a merchant domain is seen, deduplicated per domain.
  - The API call is the sanctioned existence check. `202` and unknown-brand `404`s are free, but a known brand with no logo is billed 2 credits even though the route answers `404`. Cache misses per domain (re-check at most monthly) and count every `404` against the budget. Never probe `img.logo.dev` or `cdn.brandfetch.io` from a server.
  - On `402`, back off until the grant renews. Add a monthly guard at about 700 billable lookups.
- **B18 webhooks:** subscribe each stored brand with `PUT /v2/brands/{brand_id}/subscription` (cap 5,000 on Startup). Re-fetch when `brand.updated` lists `logo.etag`. Startup allows one endpoint, so terminate it on the Hono API and verify the signature.
- **B18 Brandfetch fallback:** browser only, using `cdn.brandfetch.io/domain/{d}/fallback/404/icon?c=…` with `onerror` falling back to a local monogram. Store the domain, never the image bytes. Keep `referrerpolicy=origin`, and make sure the site-wide `Referrer-Policy` header is never `no-referrer` or `same-origin` (security-headers session).
- **B32 NSI seed:** do not bulk-fetch logos on Startup. 5,000 brands × 2 credits = 10,000 credits, about 7 months of the Startup grant. Either seed lazily, or take one month of Pro ($150 buys 7,500 logos) and then downgrade, but only after Logo.dev confirms that stored copies survive a downgrade.
- **T8 privacy and logo notice:** hotlinked logos reveal merchant domains and the viewer's IP to Brandfetch, so list it as a recipient. This is another reason to prefer the mirror. The non-affiliation notice is still needed, because neither vendor licenses the trademarks.

## Unresolved

- **Written Logo.dev confirmation.** The owner needs to email sales@logo.dev from Comonad's account (I have no account access). Ask:
  1. Does Startup allow indefinite storage of `/v2/brands/logo` files in Supabase Storage, served publicly to Nech users?
  2. Can stored copies be kept after a downgrade or cancellation? The old wording said "as long as your subscription is active", and the ToS termination clause is broad.
  3. Is the pricing-FAQ permission binding, given the ToS clause on supplemental terms?
  4. Is a `404` from `/v2/brands/logo` for a known brand with no logo billed? The credits page and the API reference disagree.
- **Brandfetch custom setup.** If server-side access or caching is ever needed, the Custom plan's price and terms are only available from sales.
- **Trademark use.** The UK/EU position on showing logos belongs to G3 and counsel.
- **Re-check before B32.** The Brandfetch GTC is undated and its pricing FAQ is out of date.

## Sources

- https://www.logo.dev/pricing (2026-10-08)
- https://www.logo.dev/docs/platform/self-hosting (2026-10-08)
- https://www.logo.dev/docs/platform/credits (2026-10-08)
- https://www.logo.dev/docs/platform/fair-use (2026-10-08)
- https://www.logo.dev/docs/platform/attribution (2026-10-08)
- https://www.logo.dev/docs/webhooks (2026-10-08)
- https://www.logo.dev/docs/api-reference/logos/get-a-logo (2026-10-08)
- https://www.logo.dev/docs/changelog (2026-10-08)
- https://www.logo.dev/legal/terms (2026-10-08)
- https://web.archive.org/web/20260617095613/https://www.logo.dev/docs/platform/self-hosting (2026-10-08)
- https://web.archive.org/web/20260710111405/https://www.logo.dev/pricing (2026-10-08)
- https://docs.brandfetch.com/logo-api/overview (2026-10-08)
- https://docs.brandfetch.com/changelog/overview (2026-10-08)
- https://docs.brandfetch.com/reference/brand-api-prefetch-domain (2026-10-08)
- https://brandfetch.com/developers/pricing and /pricing.md (2026-10-08)
- https://brandfetch.com/terms?mode=dev (2026-10-08)

## Verification

Adversarial re-check on 2026-10-08. I re-opened every primary source cited for the ten key claims; the Wayback snapshots were fetched directly and their CDX index queried.

| # | Claim | Verdict | Note |
|---|---|---|---|
| 1 | Logo.dev pricing FAQ: every plan may store and self-serve what the API returns | Verified | Quote matches; FAQ also says to load CDN images from `img.logo.dev` "instead of proxying or copying them". |
| 2 | Self-hosting guide: "Every plan can self-host the images that the Logo.dev API returns" via `GET /v2/brands/logo` | Verified | Secret key, temporary URL, `etag`, `brand.updated` and "Don't download from the CDN" all present. Silent on retention after downgrade/cancellation. |
| 3 | Pro/Enterprise-only wording until at least 17 June 2026; July pricing listed self-hosting as Pro | Verified | 17 Jun snapshot: "Pro and Enterprise plans include a license to store logos ... for as long as your subscription is active". 10 Jul pricing: "Self-host & cache logos" on Pro. No later capture exists, so the change date is only bounded to 10 Jul – 8 Oct 2026. |
| 4 | Logo costs 2 credits per domain per 24h; 404/202 free; 1 credit = 1¢; grants $5/$15/$150; only Pro/Enterprise buy more at $10/1,000; 402, no overage | Corrected | All figures confirmed. Corrected the "404 is free" shorthand: only not-found brands are free; "a brand that is found is billed, even if it has no image", while the logo route also answers `404` for "the brand has no logo". |
| 5 | Startup: 1 webhook endpoint, 5,000 subscribed brands; Community no webhooks, attribution for company-owned projects | Verified | Pricing table and attribution page match ("Startups, including pre-launch and pre-revenue" count as commercial). |
| 6 | ToS (28 Jul 2026): supplemental terms bind only if they say so; no licence to third-party IP; rights cease on termination; custom legal terms Enterprise-only | Verified | All four quotes match. ToS is silent on caching or retaining logos. |
| 7 | Brandfetch free Logo API 1M/mo soft, up from 500K in Sept 2026; Brand Search still 500K; pricing FAQ stale | Verified | Overview, changelog ("Bigger Logo API allowances on every plan") and pricing table agree; FAQ still says "up to 500K requests/mo each". |
| 8 | Valid client ID does not exempt from `automated_traffic`; CLI fetch still redirected (302); caching/server-side access needs custom setup | Verified | Exact sentences present; also "Programmatic access to logo images is not permitted". |
| 9 | `HEAD /v2/brands/domain/{domain}` uses no quota, paid-only (`403 paid_plan_required`), reports brand held, not logo exists | Verified | 202 = not held (crawl queued), 404 = unknown/removed. |
| 10 | Brandfetch GTC: hotlink delivery, caching only by written agreement (30-day renewable licence), §2.6 bans automated scraping, guidelines incorporated | Verified | §2.1, §2.2, §2.6, §5.1 match; §5.1 licence excludes the logos themselves. GTC is undated. |

**Totals:** 9 verified, 1 corrected, 0 refuted.

**What changed in this note:**

- Answer and Finding 3: the policy-change date is now bounded to 10 July – 8 October 2026 (no Wayback capture after those dates); the link to the September v2 launch is labelled an inference.
- Answer and Finding 4: "750 new logo downloads" became "750 billable logo lookups"; added the credits-page vs API-reference conflict over `404`s for known brands without a logo.
- Finding 5: Brand lookups by id also auto-subscribe; logo lookups never do; `409 limit_exceeded` at the cap.
- Finding 6: `size`/`format`/`theme` belong on the temporary download URL; the route requires an `sk_` key.
- Implications (B18): misses are not guaranteed free, so cache them per domain and budget every `404`; the guard counts lookups, not logos.
- Unresolved: added the `404` billing question to the Logo.dev email.
- The decision is unchanged: Startup licenses the mirror; Brandfetch stays browser-only hotlink.
