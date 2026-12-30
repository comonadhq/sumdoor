import type { ReactNode } from "react";

export const AI_CLIENT_LINKS = {
  claude:
    "https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp",
  chatgpt: "https://chatgpt.com/plugins",
} as const;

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
        renderOptionalStep({ id: "first_data" }),
      ),
  },
  {
    id: "ai_client",
    block: "B09",
    render: () =>
      import("../get-started/render").then(({ renderOptionalStep }) =>
        renderOptionalStep({ id: "ai_client", links: AI_CLIENT_LINKS }),
      ),
  },
  {
    id: "inbox_address",
    block: "B19",
    render: () =>
      import("../get-started/render").then(({ renderOptionalStep }) =>
        renderOptionalStep({ id: "inbox_address" }),
      ),
  },
  /* lane: spine */
];
