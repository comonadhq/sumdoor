import { expect, test } from "bun:test";

import { adoptionDecision, type AdoptionEvidence } from "./proof-adoption";

const evidence = (): AdoptionEvidence => ({
  candidate: "1".repeat(40),
  checkedCandidate: "1".repeat(40),
  inputDigest: "2".repeat(64),
  checkedDigest: "2".repeat(64),
  ownerException: true,
  companionCommitted: true,
  profileGenerated: true,
  ciPinsAccepted: true,
  proofPassed: true,
  existingGatesPassed: true,
  before: { ledger: "3".repeat(64), userFiles: "4".repeat(64) },
  after: { ledger: "3".repeat(64), userFiles: "4".repeat(64) },
});

test("[control:adoption-admission] current complete evidence permits only a fresh run", () => {
  expect(adoptionDecision(evidence())).toEqual({ kind: "fresh_run_allowed" });
  for (const requirement of [
    "ownerException",
    "companionCommitted",
    "profileGenerated",
    "ciPinsAccepted",
    "proofPassed",
    "existingGatesPassed",
  ] as const) {
    expect(adoptionDecision({ ...evidence(), [requirement]: false })).toEqual({
      kind: "blocked",
      reasons: [requirement],
    });
  }
  expect(
    adoptionDecision({
      ...evidence(),
      candidate: "5".repeat(40),
      inputDigest: "6".repeat(64),
      ownerException: false,
    }),
  ).toEqual({
    kind: "blocked",
    reasons: ["candidate_changed", "inputs_changed", "ownerException"],
  });
});

test("[control:adoption-current] changed candidate or inputs refuse old evidence", () => {
  expect(adoptionDecision({ ...evidence(), candidate: "5".repeat(40) })).toEqual({
    kind: "blocked",
    reasons: ["candidate_changed"],
  });
  expect(adoptionDecision({ ...evidence(), inputDigest: "6".repeat(64) })).toEqual({
    kind: "blocked",
    reasons: ["inputs_changed"],
  });
});

test("[control:adoption-preserve] changed bytes or inventory refuse admission", () => {
  const inheritedInventory: Record<string, string> = {
    userFiles: "4".repeat(64),
    foreignFile: "6".repeat(64),
  };
  Object.setPrototypeOf(inheritedInventory, { ledger: "3".repeat(64) });
  const changedInventories: readonly AdoptionEvidence["after"][] = [
    { ledger: "5".repeat(64), userFiles: "4".repeat(64) },
    { ledger: "3".repeat(64) },
    { ...evidence().after, foreignFile: "6".repeat(64) },
    {},
    inheritedInventory,
  ];
  for (const after of changedInventories) {
    expect(adoptionDecision({ ...evidence(), after })).toEqual({
      kind: "blocked",
      reasons: ["preservation_failed"],
    });
  }
  expect(adoptionDecision({ ...evidence(), before: {}, after: {} })).toEqual({
    kind: "blocked",
    reasons: ["preservation_failed"],
  });
});
