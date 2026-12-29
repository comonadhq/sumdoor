import type { ReactNode } from "react";

export interface OptionalOnboardingStep {
  readonly id: string;
  readonly block: string;
  readonly render: () => ReactNode;
}

// Source: B06 Settings + onboarding contract (append-only, one section per lane, no placeholders).
export const OPTIONAL_ONBOARDING_STEPS: readonly OptionalOnboardingStep[] = [
  /* lane: A */
  /* lane: B */
  /* lane: C */
  {
    id: "first_data",
    block: "B09",
    render: () =>
      import("../get-started/render").then(({ renderOptionalStep }) =>
        renderOptionalStep("first_data"),
      ),
  },
  {
    id: "ai_client",
    block: "B09",
    render: () =>
      import("../get-started/render").then(({ renderOptionalStep }) =>
        renderOptionalStep("ai_client"),
      ),
  },
  {
    id: "inbox_address",
    block: "B19",
    render: () =>
      import("../get-started/render").then(({ renderOptionalStep }) =>
        renderOptionalStep("inbox_address"),
      ),
  },
  /* lane: spine */
];
