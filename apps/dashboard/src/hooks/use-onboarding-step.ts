"use client";

import { useQueryState } from "nuqs";

import {
  onboardingNextParser,
  type OnboardingStep,
  onboardingStepParser,
  sanitizeOnboardingNext,
} from "../lib/search-params/onboarding";

export function useOnboardingStep(defaultStep: OnboardingStep) {
  const [step, setStep] = useQueryState(
    "step",
    onboardingStepParser
      .withDefault(defaultStep)
      .withOptions({ clearOnDefault: false, shallow: false }),
  );
  const [rawNext] = useQueryState("next", onboardingNextParser);
  const safeNext = sanitizeOnboardingNext(rawNext);

  return {
    step,
    setStep,
    safeNext: safeNext ?? "/onboarding?step=first_data",
  };
}
