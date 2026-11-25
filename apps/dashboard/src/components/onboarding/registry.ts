import type { ReactNode } from "react";

export interface OptionalOnboardingStep {
  readonly id: string;
  readonly block: string;
  readonly render: () => ReactNode;
}

// Source: B06 Settings + onboarding contract (append-only, one section per lane, no placeholders).
export const OPTIONAL_ONBOARDING_STEPS: readonly OptionalOnboardingStep[] = [
  // --- lane:A ---
  // --- lane:B ---
  // --- lane:C ---
  // --- lane:spine ---
];
