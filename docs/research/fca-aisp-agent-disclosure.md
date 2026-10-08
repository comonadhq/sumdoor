# R9 — FCA AISP-agent disclosure wording and EU contracting-party positions

**What:** The FCA rules for being an agent of an account information service provider (AISP) under Salt Edge's Partner model; the Dutch and German positions on who must hold the account information service (AIS) licence; and draft disclosure wording for Comonad Limited.
**Why:** T8, G6 and the B32 copy are blocked on this (D25, D47).
**How:** I read primary sources only (FCA, legislation.gov.uk, Salt Edge, DNB, BaFin, EBA), all accessed on 2026-10-08. This is research, not legal advice.

## Answer

**UK.** Nech's dashboard is an AIS (PERG 15 Q25A). Comonad needs no registration of its own only as **Salt Edge Limited's agent**, on three conditions:
- Comonad is on the FCA Register **before any live service** (reg 34(1); Approach Document 5.31).
- The **AIS agreement is between the user and Salt Edge**.
- The agency is **made clear to the user**. Comonad may never provide, or appear to provide, AIS in its own name (PERG Q25A; reg 34(16)).

Salt Edge's *Terms of Delegated AIS (UK)* already work this way. The FCA Register (checked 2026-10-08) lists Salt Edge Limited as a Registered Account Information Service Provider (AIS only, since 25/03/2019) with 12 current agents, each with its own FRN, the latest effective 02 Sept 2026. The agent route is therefore in active use.

**NL and DE.** Both regulators put the licence on **whoever contracts with the account holder for AIS**. A downstream party that receives data from a licensed AISP the user has contracted with is outside scope. BaFin adds two conditions: the downstream party must not itself promise AIS, and must never hold the user's bank credentials. Comonad therefore needs no NL/DE licence only if an **EU-licensed Salt Edge entity** contracts with the user. That is not confirmed: Salt Edge's published agent terms cover only UK-PSRs accounts.

**What this decides:**
- **D25:** the UK agent model is confirmed.
- **D47:** Comonad is joint controller with Salt Edge for some processing, and sole controller once it holds the data.
- **G6:** Salt Edge Partner means **UK accounts only** until Salt Edge confirms its EU basis in writing.
- **B32:** live UK use is blocked until Comonad is on the Register.

### Disclosure text (UK; for a UK solicitor to approve; `[FRN]` = Comonad's agent reference)

**Onboarding** (bank-connect step, before the redirect to Salt Edge, with an unticked checkbox):
> Bank connections in Nech are an account information service provided to you by Salt Edge Limited, which is registered with the Financial Conduct Authority under the Payment Services Regulations 2017 (FRN 822499). Comonad Limited, which runs Nech, provides this service as Salt Edge's agent and is listed as its agent on the FCA Register (FRN [FRN]). Your agreement for this service is with Salt Edge. ☐ I agree to Salt Edge's [Terms of Delegated Account Information Services] and have read its [Privacy Notice].

**Privacy policy** (a "Bank connections" section):
> When you connect a bank account, Salt Edge Limited (company 11178811; FCA FRN 822499) gets your account information with your explicit consent and shares it with us. It does this under its own terms, which form your agreement with Salt Edge. Comonad Limited acts as Salt Edge's agent. For connection identifiers, the account data passed to us and your enquiries, Salt Edge and Comonad Limited are joint controllers. We are your contact point for data-protection requests and breach notices about that processing, and you can also contact Salt Edge directly. Once we receive your account data, Comonad Limited is its controller under this policy.

**Marketing** (footer, pricing and landing pages):
> Bank connections are provided by Salt Edge Limited, registered with the Financial Conduct Authority under the Payment Services Regulations 2017 (FRN 822499). Comonad Limited (Nech) is Salt Edge's registered agent (FRN [FRN]) and is not itself an authorised payment institution or registered account information service provider.

**Do not:** use the FCA logo; call Nech "FCA-regulated" or "FCA-authorised"; say "Nech connects to your bank" without naming Salt Edge; use Salt Edge's logo without written permission; claim EU bank connections.

## Findings

1. **PERG 15.3 Q25A** (last updated 01/01/2021):
   - Registration is needed by whoever gives the user consolidated account information, "including through an agent".
   - An agent "cannot provide or purport to provide account information services in its own right", and it "must be clear to the customer" that it is an agent, for example by showing the principal's branding.
   - The AIS agreement must be between the customer and the principal.

   [PERG 15.3](https://handbook.fca.org.uk/handbook/perg15/perg15s3), 2026-10-08.
2. **FCA Approach Document v8** (May 2026):
   - The AIS agreement "should make clear that the agent is providing AIS … on the AISP's … behalf" (5.8).
   - The agent application goes through Connect. It needs each director's name, NI number, date and place of birth, a fit-and-proper check, the Companies House number and any LEI (5.12–5.25).
   - The FCA decides within **two months** of a complete application (5.28), and no service may start before the agent is on the Register (5.31).
   - No firm may use the FCA logo (7.2).
   - Annex 3 gives the standard status sentence: "[Name] is registered with the Financial Conduct Authority under the Payment Services Regulations 2017…".
   - All charges and Schedule 4 details must be disclosed (8.136–8.137).
   - An agent is distinct from a third party, which receives data from an AISP to provide a *different* service such as credit scoring (5.9). It is also distinct from a TSP, which has no direct relationship with the consumer (5.10). Neither needs registration. A consolidated dashboard is the AIS itself (PERG Q25A), so neither route fits Nech.

   [PDF](https://www.fca.org.uk/publication/finalised-guidance/fca-approach-payment-services-electronic-money-2017.pdf), 2026-10-08.
3. **PSRs 2017 reg 34(1) and (16):**
   - A RAISP may not use an agent "unless the agent is included on the register".
   - Its agents must "inform payment service users of the agency arrangement".
   - RAISPs were added to these provisions by SI 2017/1173.

   [legislation.gov.uk](https://www.legislation.gov.uk/uksi/2017/752/regulation/34), 2026-10-08.
4. **Salt Edge Terms of Delegated AIS (UK)**, 6 Oct 2023:
   - The app provider is Salt Edge's "Agent", "registered by the FCA". Salt Edge is responsible for the AIS the agent provides.
   - Salt Edge Limited is company 11178811, FRN **822499**.
   - The terms cover only "payment accounts that are in scope of the UK Payment Services Regulations 2017", and English law applies.
   - The app provider "may apply fees" for the AIS.
   - No display wording is prescribed.

   [Terms](https://www.saltedge.com/legal/delegated_ais_uk_terms), 2026-10-08.
5. **Salt Edge Delegated AIS UK Privacy Notice**, 6 Oct 2023:
   - The app provider is controller of data after it is shared.
   - The two are **joint controllers** for identifiers, payment-account data and enquiries.
   - The **app provider handles Arts 15–22 rights requests and Art 34 breach notices**.

   I found no EU version of either document; the site's routes include only the UK pair. [Notice](https://www.saltedge.com/legal/delegated_ais_uk_privacy_policy), 2026-10-08.
6. **Salt Edge public pages:**
   - The docs define a Partner as "not possessing an Open Banking license". The AIS go-live checklist ("Partner related") requires a verified user email before creating a Customer. The End User License Terms requirement appears only in the **PIS** go-live checklist, not the AIS one. *(Corrected in verification.)*
   - The Partner page claims "2,500+ banks across the EU" but names no EU entity.
   - The footer says "authorized". The FCA Register shows Salt Edge Limited as a *Registered* Account Information Service Provider, so Nech's copy should say "registered".

   [Docs](https://docs.saltedge.com/v6/), [Partner Program](https://www.saltedge.com/products/account_information/partner_program), 2026-10-08.
7. **DNB (NL)**, 12 Nov 2019:
   - "A licence requirement applies if a party enters into a contract or agreement with an account holder."
   - An outsourced retriever that can see personal payment data is presumed to contract with the user, so it needs a licence.
   - A party that only categorises data is outside PSD2 if the user has an AIS agreement with the other AIS provider that retrieves the raw data. That provider, as the contracting party, is the one that needs the licence (same page, Answer 1).

   [DNB](https://www.dnb.nl/en/sector-information/open-book-supervision/laws-and-eu-regulations/psd2/account-information-services-licence-requirements-in-cases-involving-outsourcing-or-multiple-parties/), 2026-10-08.
8. **BaFin (DE) ZAG guidance notes**, as of July 2024. A party in a split arrangement is not providing AIS if it:
   - does not itself promise AIS ("nicht selbst … verspricht");
   - never gets the user's bank credentials;
   - receives the data from a licensed AISP, which presupposes that the account holder has "eine eigene vertragliche Beziehung" with that AISP.

   Separately, § 25(2) ZAG requires the institution to ensure its agent tells users its status "vor oder während der Aufnahme der Geschäftsbeziehung". [Merkblatt ZAG](https://www.bafin.de/SharedDocs/Veroeffentlichungen/DE/Merkblatt/mb_111222_zag.html), [§ 25 ZAG](https://www.gesetze-im-internet.de/zag_2018/__25.html), 2026-10-08.
9. **PSD2 and the EBA:**
   - Art 19(7) requires agents to tell users they act on the institution's behalf.
   - But Art 33(1) exempts AIS-only firms from Section 2, which contains Art 19. Whether an EU AISP can use agents at all is therefore textually doubtful.
   - EBA Q&A 2019_4507 nonetheless assumes AIS providers can use agents.

   [Art 19](https://www.legislation.gov.uk/eudr/2015/2366/article/19), [Art 33](https://www.legislation.gov.uk/eudr/2015/2366/article/33), [Q&A](https://www.eba.europa.eu/single-rule-book-qa/qna/view/publicId/2019_4507), 2026-10-08.

## Implications for Nech

- **T3:** Salt Edge files Comonad's agent application through Connect; Comonad supplies the director, company and LEI details. Ask Salt Edge in writing about its EU entity, EU users' terms, brand use, agent fees and its own filing lead time. Salt Edge's AIS go-live checklist also requires a verified user email before a Salt Edge Customer is created.
- **G11 / B32:** Plan for up to 2 months of FCA review. Live UK use starts only once Comonad appears under FRN 822499's "connected" firms.
- **D49 / ADR 0009:** Replace `eula_accepted_at` with `ais_terms_id` (`saltedge-delegated-uk-2023-10-06`), `ais_terms_accepted_at` and `ais_jurisdiction`. Salt Edge's docs require EULA acceptance only for PIS, so the Delegated AIS terms are the right record for AIS.
- **D47 / T8 / B25:** Record the joint-controller role, and state the essence of the joint arrangement in the privacy policy (UK GDPR Art 26).
- **B34:** Rights-request and breach flows cover Comonad's single-contact-point duty.
- **G6 / ADR 0008:** Salt Edge Partner means UK accounts only at launch. NL and DE need either an EU-licensed Salt Edge entity that contracts with the user, or Plaid's EU entity.
- **G7:** A Nech fee covering bank connections is an AIS fee and must be shown in the terms and on the pricing page.

## Unresolved

- Which EU-licensed Salt Edge entity, if any, serves Partners' EU users? This needs a written answer from Salt Edge.
- Can a UK company be an EU AISP's agent? Does PSD2 Art 33(1) rule the agent route out for AIS-only firms? This needs EU counsel.
- Salt Edge's agent fees and how long Salt Edge takes to file are unknown. (The FCA Register check is done: see Verification.)
- The private Partner agreement may add wording or branding rules.
- Does BaFin treat a UK provider serving German residents as active "im Inland"? I found no primary source.
- A UK solicitor must sign off the wording (the legal-opinion scope of D25).

## Sources

- https://handbook.fca.org.uk/handbook/perg15/perg15s3
- https://www.fca.org.uk/publication/finalised-guidance/fca-approach-payment-services-electronic-money-2017.pdf
- https://www.legislation.gov.uk/uksi/2017/752/regulation/34
- https://www.saltedge.com/legal/delegated_ais_uk_terms
- https://www.saltedge.com/legal/delegated_ais_uk_privacy_policy
- https://docs.saltedge.com/v6/
- https://www.saltedge.com/products/account_information/partner_program
- https://www.dnb.nl/en/sector-information/open-book-supervision/laws-and-eu-regulations/psd2/account-information-services-licence-requirements-in-cases-involving-outsourcing-or-multiple-parties/
- https://www.bafin.de/SharedDocs/Veroeffentlichungen/DE/Merkblatt/mb_111222_zag.html
- https://www.gesetze-im-internet.de/zag_2018/__25.html
- https://www.legislation.gov.uk/eudr/2015/2366/article/19 ; https://www.legislation.gov.uk/eudr/2015/2366/article/33
- https://www.eba.europa.eu/single-rule-book-qa/qna/view/publicId/2019_4507
- https://register.fca.org.uk/s/firm?id=0010X00004H79yQQAR (FCA Register, Salt Edge Limited, FRN 822499)

## Verification

**Date:** 2026-10-08. An adversarial verifier re-opened every cited primary source. It also opened the FCA Register entry for FRN 822499 in a headless browser. It did not rely on the researcher's notes.

| # | Claim | Verdict | Evidence |
|---|---|---|---|
| K1 | PERG 15.3 Q25A: a dashboard is an AIS; an agent cannot provide or appear to provide AIS in its own right; the agency must be clear to the customer (for example through the principal's branding); the AIS agreement is between the customer and the principal | Verified | Wording matches; page last updated 01/01/2021 |
| K2 | PSRs reg 34(1): no AIS through an agent unless the agent is on the register. Reg 34(16): agents must tell users about the agency | Verified | Current revised text; RAISPs were added by SI 2017/1173 with effect from 13.1.2018 |
| K3 | Approach Document v8 (May 2026) paragraphs 5.8, 5.12–5.25, 5.28, 5.31, 7.2, Annex 3 and 8.136–8.137 | Verified | Read in the downloaded PDF; the version-control table confirms "May 2026 (version 8)" |
| K4 | Salt Edge Delegated AIS (UK) Terms dated 6 Oct 2023: app provider is the FCA-registered agent; FRN 822499; company 11178811; scope limited to UK-PSRs accounts; English law; app provider may charge fees | Verified | Salt Edge is responsible for the agent's AIS only "in the scope strictly mandated by the applicable laws" |
| K5 | Delegated AIS UK Privacy Notice: joint controllers for identifiers, payment-account data and enquiries; app provider is the single contact point for Arts 15–22 requests and Art 34 breach notices, and controller after sharing | Verified | The user may also contact Salt Edge directly; the draft privacy text already says so |
| K6 | DNB: the licence falls on the party that contracts with the account holder; an outsourced retriever with access to payment data is presumed to contract and needs a licence; a party doing only further processing is outside PSD2 | Verified | DNB says the user must have an AIS contract with "the other" AIS provider. That provider is licensed by inference from Answer 1. Finding 7 wording made more precise |
| K7 | BaFin Merkblatt ZAG (Stand Juli 2024), three cumulative conditions plus the user's "eigene vertragliche Beziehung" with a licensed or registered AISP | Verified | German wording matches |
| K8 | § 25(2) ZAG: agent status must be disclosed before or at the start of the relationship | Verified | The duty is on the institution to ensure that the agent informs the user. Finding 8 wording made more precise |
| K9 | PSD2 Art 33(1) exempts AIS-only firms from Sections 1 and 2; Art 19 is in Section 2; EBA Q&A 2019_4507 assumes AIS providers use agents and remain liable | Verified | Art 33(1) keeps Arts 14–15 and listed points of Art 5. Q&A answer para 2 states the liability |
| K10 | Salt Edge publishes no EU delegated-AIS terms or privacy notice, and its Partner page names no EU entity | Verified (inference) | Page source references only `delegated_ais_uk_*`; `/legal/delegated_ais_eu_terms` and `/legal/delegated_ais_eu_privacy_policy` return 404. The Partner page names only Salt Edge Limited |
| F6a | Salt Edge docs: Partners must verify users' email **and** get End User License Terms acceptance | **Corrected** | Email verification is in the AIS go-live checklist. The EULA requirement is only in the **PIS** go-live checklist |
| F6b | Salt Edge is *registered*, not authorised, so Nech's copy should say "registered" | Verified | FCA Register: "Registered Account Information Service Provider, Since 25/03/2019"; permitted activity "8. Account information services" only |

**What changed**
- Finding 6: EULA requirement placed correctly (PIS only). Implications D49 and T3 updated to match: the Delegated AIS terms are the AIS record, and a verified email is required before a Salt Edge Customer is created.
- Findings 7 and 8: wording made more precise (DNB "the other AIS provider"; § 25(2) duty sits with the institution). Substance unchanged.
- Finding 2: added Approach Document 5.9–5.10. The "third party" and "TSP" routes need no registration but do not fit a consolidated dashboard, so the agent route stands.
- Answer and Unresolved: the FCA Register is now checked. Salt Edge Limited (FRN 822499) is a RAISP with 12 current agents (e.g. effective 18 Aug 2026 and 02 Sept 2026) and 7 previous ones, each with its own FRN. This confirms the route works in practice and that Comonad would get its own FRN. That Unresolved item is removed.
- No claim refuted. The Answer's conclusions on D25, D47, G6 and B32 are unchanged.

**Tally:** 11 verified, 1 corrected, 0 refuted.
