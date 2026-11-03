type Snapshot = Readonly<Record<string, string>>;

export type AdoptionEvidence = {
  readonly candidate: string;
  readonly checkedCandidate: string;
  readonly inputDigest: string;
  readonly checkedDigest: string;
  readonly ownerException: boolean;
  readonly companionCommitted: boolean;
  readonly profileGenerated: boolean;
  readonly ciPinsAccepted: boolean;
  readonly proofPassed: boolean;
  readonly existingGatesPassed: boolean;
  readonly before: Snapshot;
  readonly after: Snapshot;
};

export type AdoptionDecision =
  | { readonly kind: "blocked"; readonly reasons: readonly string[] }
  | { readonly kind: "fresh_run_allowed" };

export function adoptionDecision(input: AdoptionEvidence): AdoptionDecision {
  const reasons: string[] = [];
  if (input.candidate !== input.checkedCandidate) reasons.push("candidate_changed");
  if (input.inputDigest !== input.checkedDigest) reasons.push("inputs_changed");
  for (const requirement of [
    "ownerException",
    "companionCommitted",
    "profileGenerated",
    "ciPinsAccepted",
    "proofPassed",
    "existingGatesPassed",
  ] as const) {
    if (!input[requirement]) reasons.push(requirement);
  }
  const names = Object.keys(input.before).sort();
  if (
    names.length === 0 ||
    names.length !== Object.keys(input.after).length ||
    names.some(
      (name) => !Object.hasOwn(input.after, name) || input.before[name] !== input.after[name],
    )
  )
    reasons.push("preservation_failed");
  return reasons.length > 0 ? { kind: "blocked", reasons } : { kind: "fresh_run_allowed" };
}
