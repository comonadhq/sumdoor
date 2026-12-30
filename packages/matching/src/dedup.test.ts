import { describe, expect, test } from "bun:test";

import { pairKey } from "@sumdoor/ledger/candidates";

import {
  evaluateDuplicates,
  readControls,
  readHistories,
  readThresholds,
} from "../../../tooling/eval/duplicates";
import {
  assignPendingLinks,
  type DuplicateRefusal,
  type DuplicateRow,
  scoreDuplicateCandidate,
} from "./index";

const rules = readThresholds();
const first: DuplicateRow = {
  id: "a",
  accountId: "11111111-1111-4111-8111-111111111111",
  spaceId: "one",
  provider: "saltedge",
  currency: "EUR",
  amountMinor: -500,
  description: "Coffee Shop",
  effectiveDate: "2024-02-27",
  bookedDate: "2024-02-27",
  status: "posted",
  synthetic: false,
};
const second = { ...first, id: "b" };
const otherAccount = "22222222-2222-4222-8222-222222222222";

function score(a: DuplicateRow, b: DuplicateRow, dismissed?: ReadonlySet<string>) {
  const result = scoreDuplicateCandidate(a, b, rules, dismissed);
  expect(scoreDuplicateCandidate(b, a, rules, dismissed)).toEqual(result);
  return result;
}

describe("[control:B21-IDENTITY] stable references", () => {
  test("the Provider ID precedes amount changes, bank references and flags", () => {
    const row = {
      ...first,
      providerTxnId: "transaction",
      providerBankRef: "ref",
      bankRefSupported: true,
    };
    expect(score(row, { ...row, id: "b", amountMinor: -501, duplicated: true })).toEqual({
      kind: "identity",
      tier: 1,
      evidence: "provider_txn_id",
    });
    expect(score(row, { ...row, id: "b", synthetic: true })).toEqual({
      kind: "refusal",
      reason: "synthetic",
    });
    expect(score(row, { ...row, id: "b", accountId: otherAccount })).toEqual({
      kind: "refusal",
      reason: "different_account",
    });
  });

  test("only an advertised Salt Edge bank reference survives a change of Provider ID", () => {
    const a = { ...first, bankRefSupported: true, providerTxnId: "old", providerBankRef: " ref " };
    const b = { ...second, bankRefSupported: true, providerTxnId: "new", providerBankRef: "ref" };
    expect(score(a, { ...b, possibleDuplicate: true })).toEqual({
      kind: "identity",
      tier: 1.5,
      evidence: "provider_bank_ref",
    });
    expect(score(a, { ...b, bankRefSupported: false })).toMatchObject({
      kind: "proposal",
      tier: 4,
    });
    expect(score({ ...a, provider: "plaid" }, { ...b, provider: "plaid" })).toMatchObject({
      kind: "proposal",
      tier: 4,
    });
    for (const description of ["Coffee Shop", "SQ *Coffee Shop"])
      expect(score(a, { ...b, description, providerBankRef: "other" })).toEqual({
        kind: "refusal",
        reason: "conflicting_reference",
      });
  });

  test("absent or blank references supply no identity", () => {
    const a = { ...first, providerTxnId: " ", bankRefSupported: true, providerBankRef: "  " };
    for (const providerBankRef of [null, "  ", "ref"]) {
      expect(score(a, { ...a, id: "b", providerBankRef })).toMatchObject({
        kind: "proposal",
        tier: 4,
      });
    }
  });
});

describe("[control:P8-DEDUP] duplicate proposals", () => {
  test("provider flags give ordered evidence and take priority over the fingerprint", () => {
    for (const [row, flags] of [
      [{ duplicated: true }, ["duplicated"]],
      [{ possibleDuplicate: true }, ["extra.possible_duplicate"]],
      [{ duplicated: true, possibleDuplicate: true }, ["duplicated", "extra.possible_duplicate"]],
    ] as const) {
      expect(score(first, { ...second, ...row })).toEqual({
        kind: "proposal",
        tier: 3,
        aId: "a",
        bId: "b",
        pairKey: pairKey("a", "b"),
        score: 1,
        evidence: { sameAmount: true, daysApart: 0, descriptorSimilarity: 1, providerFlags: flags },
      });
    }
    expect(score({ ...first, duplicated: true, provider: "csv" }, second)).toMatchObject({
      kind: "proposal",
      tier: 4,
    });
    expect(score(first, { ...second, duplicated: true }, new Set([pairKey("b", "a")]))).toEqual({
      kind: "refusal",
      reason: "dismissed",
    });
  });

  test("booked dates decide the inclusive window even when Effective dates disagree", () => {
    for (const [inside, outside] of [
      ["2024-02-24", "2024-02-23"],
      ["2024-03-01", "2024-03-02"],
    ] as const) {
      for (const description of [" COFFEE\tSHOP ", "PAYPAL *COFFEE SHOP"]) {
        const b = { ...second, description, bookedDate: inside, effectiveDate: "2024-02-01" };
        expect(score(first, b)).toEqual({
          kind: "proposal",
          tier: description.startsWith(" ") ? 4 : 5,
          aId: "a",
          bId: "b",
          pairKey: pairKey("a", "b"),
          score: 1,
          evidence: { sameAmount: true, daysApart: 3, descriptorSimilarity: 1 },
        });
        expect(
          score(first, { ...b, bookedDate: outside, effectiveDate: first.effectiveDate }),
        ).toEqual({ kind: "refusal", reason: "outside_window" });
        expect(scoreDuplicateCandidate(first, b, { ...rules, windowDays: 2 })).toMatchObject({
          reason: "outside_window",
        });
      }
    }
  });

  test("tier 5 admits three of five trigrams and refuses 599 of 1000 before rounding", () => {
    expect(score({ ...first, description: "ab" }, { ...second, description: "AB X" })).toEqual({
      kind: "proposal",
      tier: 5,
      aId: "a",
      bId: "b",
      pairKey: pairKey("a", "b"),
      score: 0.6,
      evidence: { sameAmount: true, daysApart: 0, descriptorSimilarity: 0.6 },
    });
    const words = Array.from({ length: 497 }, (_, i) => String.fromCodePoint(0x4e00 + i));
    const a = { ...first, description: ["AB", ...words.slice(0, 298)].join(" ") };
    const b = { ...second, description: ["AB", "XY", ...words].join(" ") };
    expect(
      scoreDuplicateCandidate(a, b, { ...rules, minDescriptorSimilarity: 0.599 }),
    ).toMatchObject({ tier: 5, score: 0.599 });
    expect(score(a, b)).toEqual({ kind: "refusal", reason: "below_similarity" });
  });

  test.each([
    [{ accountId: "not-a-uuid" }, "invalid_account_id"],
    [{ currency: "XX" }, "invalid_currency"],
    [{ currency: "GB1" }, "invalid_currency"],
    [{ currency: "gbp" }, "invalid_currency"],
  ] as const)("both review tiers refuse invalid fingerprint fields %j", (fields, reason) => {
    for (const description of ["Coffee Shop", "PAYPAL *Coffee Shop"]) {
      expect(score({ ...first, ...fields }, { ...second, ...fields, description })).toEqual({
        kind: "refusal",
        reason,
      });
    }
  });

  test("both review tiers require distinct, visible, real Transactions with comparable money", () => {
    const changes: [Partial<DuplicateRow>, DuplicateRefusal["reason"]][] = [
      [{ id: first.id }, "self_pair"],
      [{ accountId: otherAccount }, "different_account"],
      [{ spaceId: "other" }, "different_space"],
      [{ currency: "USD" }, "different_currency"],
      [{ amountMinor: null }, "invalid_amount"],
      [{ amountMinor: -500.5 }, "invalid_amount"],
      [{ amountMinor: Number.MAX_SAFE_INTEGER + 1 }, "invalid_amount"],
      [{ amountMinor: 500 }, "opposite_sign"],
      [{ amountMinor: -501 }, "unequal_amount"],
      [{ synthetic: true }, "synthetic"],
      [{ held: true }, "hidden"],
      [{ removedAt: "2024-02-28" }, "hidden"],
      [{ supersededById: "new" }, "hidden"],
      [{ mergedIntoId: "new" }, "hidden"],
      [{ status: "excluded" }, "hidden"],
      [{ status: "needs_review" }, "hidden"],
      [{ description: null }, "blank_descriptor"],
      [{ description: "  " }, "blank_descriptor"],
      [{ bookedDate: null }, "invalid_date"],
      [{ bookedDate: "2024-02-30" }, "invalid_date"],
    ];
    for (const description of ["Coffee Shop", "PAYPAL *Coffee Shop"]) {
      for (const [change, reason] of changes)
        expect(score(first, { ...second, description, ...change })).toEqual({
          kind: "refusal",
          reason,
        });
    }
  });
});

test("[control:P8-DUPLICATES] both tiers meet their independent precision and recall floors", () => {
  const perfect = { pairs: 35, fp: 0, misses: 0, precision: 1, recall: 1, passed: true };
  expect(evaluateDuplicates()).toEqual({
    pairs: 35,
    failures: [],
    metrics: [
      { ...perfect, ...rules.tier4, tier: 4, tp: 6 },
      { ...perfect, ...rules.tier5, tier: 5, tp: 8 },
    ],
  });
});

test("[control:B21-CONTROLS] booked dates decide exact and fuzzy matches in both directions", () => {
  const evidence = readControls().map(({ id, a, b }) => {
    const result = score(a, b);
    if (result.kind === "refusal") return [id, result.reason];
    if (result.kind !== "proposal") throw new Error(id);
    return [id, result.tier, result.evidence.daysApart, result.score];
  });
  expect(evidence).toEqual([
    ["s2-01", 4, 3, 1],
    ["s2-02", 4, 3, 1],
    ["s2-03", "outside_window"],
    ["s2-04", "outside_window"],
    ["s2-05", 5, 3, 0.6],
    ["s2-06", 5, 3, 2 / 3],
    ["s2-07", "outside_window"],
    ["s2-08", "outside_window"],
    ["s2-09", "below_similarity"],
    ["s2-10", "below_similarity"],
    ["s2-11", "blank_descriptor"],
    ["s2-12", "blank_descriptor"],
    ["s2-13", "different_account"],
  ]);
});

test("I18 replays all eight T10 histories and abstains when the descriptor is empty", () => {
  let matched = 0;
  let missing = 0;
  for (const source of readHistories().values()) {
    for (const row of source) {
      const a = { ...first, ...row, effectiveDate: row.bookedDate };
      const result = scoreDuplicateCandidate(a, { ...a, id: "replay" }, rules);
      if (row.description === "") {
        expect(result).toEqual({ kind: "refusal", reason: "blank_descriptor" });
        missing++;
      } else {
        expect(result).toMatchObject({ kind: "proposal", tier: 4 });
        matched++;
      }
    }
  }
  expect({ matched, missing }).toEqual({ matched: 1595, missing: 377 });
});

const pending: DuplicateRow = {
  ...first,
  status: "pending",
  bookedDate: null,
  providerTxnId: "temporary",
  method: "card_purchase",
  paymentChannel: "in store",
  description: "PENDING - SQ *COFFEE SHOP",
};
const posted: DuplicateRow = {
  ...second,
  providerTxnId: "temporary",
  bookedDate: "2024-03-15",
  effectiveDate: "2024-03-01",
  description: "PAYPAL *Coffee Shop",
};

describe("[control:B21-PENDING] pending links", () => {
  test("Plaid names its predecessor even when the descriptor, date and amount change", () => {
    const a = { ...pending, provider: "plaid" as const };
    const b = {
      ...posted,
      provider: "plaid" as const,
      providerTxnId: "new",
      pendingProviderId: "temporary",
      description: "other",
      amountMinor: -800,
      effectiveDate: "2024-03-10",
    };
    expect(score(a, b)).toEqual({
      kind: "carry",
      tier: 2,
      pendingId: "a",
      postedId: "b",
      amountChanged: true,
      evidence: "pending_provider_id",
    });
    expect(score({ ...a, providerTxnId: null }, b)).toEqual({
      kind: "refusal",
      reason: "missing_reference",
    });
    expect(
      score(a, {
        ...b,
        pendingProviderId: "other",
        description: "Coffee Shop",
        amountMinor: -500,
        effectiveDate: a.effectiveDate,
      }),
    ).toEqual({ kind: "refusal", reason: "conflicting_reference" });
  });

  test("[control:B21-PLAID-SIGN] reject an opposite-sign reference before a weaker guess", () => {
    const a = { ...pending, provider: "plaid" as const };
    const b = {
      ...posted,
      provider: "plaid" as const,
      providerTxnId: "new",
      pendingProviderId: a.providerTxnId,
      amountMinor: 500,
    };
    const guess = { ...posted, id: "guess", provider: "plaid" as const, providerTxnId: "guess" };
    expect(score(a, b)).toEqual({ kind: "refusal", reason: "opposite_sign" });
    const outcome = assignPendingLinks([a, b, guess], rules);
    expect(outcome).toMatchObject({
      links: [],
      review: [{ pendingId: a.id, postedId: b.id, reason: "opposite_sign" }],
    });
    expect(assignPendingLinks([guess, b, a], rules)).toEqual(outcome);
  });

  test("unstable Salt Edge pending IDs do not give identity and the booked date can be absent", () => {
    expect(score(pending, posted)).toEqual({
      kind: "carry",
      tier: "2b",
      pendingId: "a",
      postedId: "b",
      amountChanged: false,
      evidence: { daysApart: 3, descriptorSimilarity: 1, amountDifferenceMinor: 0 },
    });
    expect(
      score(
        { ...pending, description: "PENDING Coffee Shop" },
        { ...posted, description: "COFFEE SHOP LONDON" },
      ),
    ).toMatchObject({ kind: "carry", tier: "2b", evidence: { descriptorSimilarity: 12 / 19 } });
    expect(
      score({ ...pending, description: "PENDING AB" }, { ...posted, description: "SQ *AB X" }),
    ).toMatchObject({ kind: "carry", tier: "2b", evidence: { descriptorSimilarity: 0.6 } });
    expect(score({ ...pending, description: "AB" }, { ...posted, description: "AB XY" })).toEqual({
      kind: "refusal",
      reason: "below_similarity",
    });
  });

  test("tip comparison uses exact minor units, including the last unit at 25 percent", () => {
    expect(score(pending, { ...posted, amountMinor: -625 })).toMatchObject({
      kind: "carry",
      tier: "2b",
      amountChanged: true,
      evidence: { amountDifferenceMinor: 125 },
    });
    for (const amountMinor of [-626, -499])
      expect(score(pending, { ...posted, amountMinor })).toEqual({
        kind: "refusal",
        reason: "unequal_amount",
      });
    for (const change of [{ method: "payment" }, { paymentChannel: "online" }])
      expect(score({ ...pending, ...change }, { ...posted, amountMinor: -501 })).toEqual({
        kind: "refusal",
        reason: "unequal_amount",
      });
    expect(
      scoreDuplicateCandidate(
        pending,
        { ...posted, amountMinor: -625 },
        { ...rules, maxTipPercent: 24 },
      ),
    ).toMatchObject({ reason: "unequal_amount" });
    expect(
      score(
        { ...pending, amountMinor: -7205759403792793 },
        { ...posted, amountMinor: -Number.MAX_SAFE_INTEGER },
      ),
    ).toMatchObject({ kind: "carry", amountChanged: true });
    expect(
      score(
        { ...pending, amountMinor: -7205759403792792 },
        { ...posted, amountMinor: -Number.MAX_SAFE_INTEGER },
      ),
    ).toEqual({ kind: "refusal", reason: "unequal_amount" });
  });

  test("a tip requires consistent card and channel evidence on both rows", () => {
    for (const change of [
      { method: "ach", paymentChannel: "online" },
      { method: "ach" },
      { paymentChannel: "online" },
    ]) {
      expect(score(pending, { ...posted, ...change, amountMinor: -625 })).toEqual({
        kind: "refusal",
        reason: "unequal_amount",
      });
    }
  });

  test("the posted row can supply missing card and channel evidence for a tip", () => {
    const tip = {
      ...posted,
      amountMinor: -625,
      method: "card_purchase",
      paymentChannel: "in store",
    };
    for (const change of [
      { method: null, paymentChannel: null },
      { method: null },
      { paymentChannel: null },
    ]) {
      expect(score({ ...pending, ...change }, tip)).toMatchObject({
        kind: "carry",
        tier: "2b",
        amountChanged: true,
        evidence: { amountDifferenceMinor: 125 },
      });
    }
  });

  test("tier 2b reports positive zero for a change from negative zero to zero", () => {
    const result = score({ ...pending, amountMinor: -0 }, { ...posted, amountMinor: 0 });
    if (result.kind !== "carry" || result.tier !== "2b") throw new Error("expected tier 2b");
    expect(Object.is(result.evidence.amountDifferenceMinor, 0)).toBe(true);
  });

  test("a failed pending link never falls through to a flag or fingerprint", () => {
    const a = { ...pending, bookedDate: first.bookedDate, description: "Coffee Shop" };
    const b = { ...second, duplicated: true };
    const changes: [Partial<DuplicateRow>, DuplicateRefusal["reason"]][] = [
      [{ provider: "csv" }, "not_provider"],
      [{ provider: "plaid" }, "different_provider"],
      [{ amountMinor: 500 }, "opposite_sign"],
      [{ effectiveDate: "2024-03-02" }, "outside_window"],
      [{ effectiveDate: "2024-02-30" }, "invalid_date"],
      [{ status: "pending" }, "pending_pair"],
      [{ supersededById: "linked" }, "hidden"],
      [{ synthetic: true }, "synthetic"],
      [{ description: "PENDING - PAYPAL *" }, "blank_descriptor"],
    ];
    for (const [change, reason] of changes)
      expect(score(a, { ...b, ...change })).toEqual({ kind: "refusal", reason });
    expect(
      score(
        { ...a, bankRefSupported: true, providerBankRef: "old" },
        { ...b, bankRefSupported: true, providerBankRef: "different" },
      ),
    ).toEqual({ kind: "refusal", reason: "conflicting_reference" });
  });
});

describe("[control:B21-ASSIGN] one-to-one assignment", () => {
  test("only advertised Salt Edge references block a tier 2b match", () => {
    const a = { ...pending, bankRefSupported: true, providerBankRef: "REF-A" };
    const b = { ...posted, bankRefSupported: true, providerBankRef: "REF-B" };
    expect(score(a, b)).toEqual({ kind: "refusal", reason: "conflicting_reference" });
    expect(assignPendingLinks([b, a], rules)).toEqual({ links: [], review: [] });
    for (const other of [
      { ...b, bankRefSupported: false },
      { ...b, providerBankRef: null },
    ])
      expect(assignPendingLinks([a, other], rules)).toMatchObject({
        links: [{ tier: "2b", pendingId: "a", postedId: "b" }],
        review: [],
      });
  });

  test("pending identity matches require review for changed amounts and ties", () => {
    for (const [tier, fields] of [
      [1, { provider: "plaid", providerTxnId: "stable" }],
      [1.5, { bankRefSupported: true, providerBankRef: "ref" }],
    ] as const) {
      const a = { ...pending, ...fields };
      const b = { ...posted, ...fields };
      expect(assignPendingLinks([a, b], rules)).toMatchObject({
        links: [{ tier, pendingId: "a", postedId: "b" }],
        review: [],
      });
      expect(assignPendingLinks([a, { ...b, amountMinor: -625 }], rules)).toMatchObject({
        links: [],
        review: [{ tier, reason: "amount_changed" }],
      });
      expect(assignPendingLinks([a, b, { ...b, id: "c" }], rules)).toMatchObject({
        links: [],
        review: [
          { tier, postedId: "b", reason: "tie" },
          { tier, postedId: "c", reason: "tie" },
        ],
      });
    }
  });

  test("rank by descriptor, amount difference and Effective date before reserving both rows", () => {
    const near = { ...posted, effectiveDate: pending.effectiveDate };
    const tip = { ...near, id: "c", amountMinor: -501 };
    const drift = { ...near, id: "d", description: "Coffee Shop London" };
    const far = { ...posted, id: "e" };
    const winner = (rows: DuplicateRow[]) => {
      const result = assignPendingLinks([pending, ...rows], rules);
      expect(assignPendingLinks([pending, ...rows].reverse(), rules)).toEqual(result);
      return result;
    };
    expect(winner([drift, tip])).toMatchObject({
      links: [],
      review: [{ pendingId: "a", postedId: "c", reason: "amount_changed" }],
    });
    expect(winner([drift, tip, far])).toMatchObject({
      links: [{ pendingId: "a", postedId: "e" }],
      review: [],
    });
    expect(winner([drift, tip, far, near])).toMatchObject({
      links: [{ pendingId: "a", postedId: "b" }],
      review: [],
    });
  });

  test("a tie on either side reserves the contested rows for review, even with a weaker alternative", () => {
    for (const rival of [
      { ...posted, id: "c" },
      { ...pending, id: "c" },
    ]) {
      const weak = { ...posted, id: "d", description: "Coffee Shop London" };
      const result = assignPendingLinks([pending, posted, rival, weak], rules);
      expect(result.links).toEqual([]);
      expect(result.review.map((row) => [row.pendingId, row.postedId, row.reason])).toEqual([
        ["a", "b", "tie"],
        rival.status === "posted" ? ["a", "c", "tie"] : ["c", "b", "tie"],
      ]);
      expect(assignPendingLinks([weak, rival, posted, pending], rules)).toEqual(result);
    }
  });

  test("a changed Plaid amount and an identity claim both precede weaker guesses", () => {
    const a = { ...pending, provider: "plaid" as const, providerTxnId: "stable" };
    const b = {
      ...posted,
      provider: "plaid" as const,
      providerTxnId: "new",
      pendingProviderId: "stable",
      amountMinor: -800,
    };
    const c = { ...b, id: "c", amountMinor: -500, pendingProviderId: null };
    expect(assignPendingLinks([a, b, c], rules)).toMatchObject({
      links: [],
      review: [{ tier: 2, pendingId: "a", postedId: "b", reason: "amount_changed" }],
    });
    expect(assignPendingLinks([a, b, { ...c, providerTxnId: "stable" }], rules)).toMatchObject({
      links: [{ kind: "identity", tier: 1, pendingId: "a", postedId: "c" }],
      review: [],
    });
  });

  test("an explicit predecessor takes priority and the remaining rows can still link", () => {
    const a = { ...pending, provider: "plaid" as const, providerTxnId: "p1" };
    const b = {
      ...posted,
      provider: "plaid" as const,
      providerTxnId: "t1",
      pendingProviderId: "p1",
      description: "other",
    };
    const c = { ...a, id: "c", providerTxnId: "p2" };
    const d = {
      ...b,
      id: "d",
      providerTxnId: "t2",
      pendingProviderId: null,
      description: "Coffee Shop",
    };
    const result = assignPendingLinks([d, c, b, a], rules);
    expect(result.review).toEqual([]);
    expect(result.links.map((row) => [row.pendingId, row.postedId, row.tier])).toEqual([
      ["a", "b", 2],
      ["c", "d", "2b"],
    ]);
  });
});

test("[control:B21-RESERVED] a second pending row cannot claim a posted row on replay", () => {
  const prior = { ...pending, supersededById: posted.id };
  const late = { ...pending, id: "late" };
  for (const rows of [
    [prior, posted, late],
    [late, posted, prior],
  ]) {
    expect(assignPendingLinks(rows, rules)).toEqual({ links: [], review: [] });
  }
});

test("[control:B21-PREFIX] a missing booked date and a processor prefix use the Effective date", () => {
  for (const prefix of ["PENDING ", "PENDING - ", "SQ *", "PAYPAL *", "PENDING - PAYPAL *"]) {
    const before = { ...pending, description: prefix + "Cafe" };
    const after = { ...posted, description: "Cafe", amountMinor: -625 };
    expect(assignPendingLinks([after, before], rules)).toMatchObject({
      links: [],
      review: [
        {
          tier: "2b",
          reason: "amount_changed",
          evidence: { descriptorSimilarity: 1, daysApart: 3 },
        },
      ],
    });
    expect(assignPendingLinks([before, { ...after, amountMinor: -626 }], rules)).toEqual({
      links: [],
      review: [],
    });
  }
});
