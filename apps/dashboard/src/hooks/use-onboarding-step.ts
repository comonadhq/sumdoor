"use client";

import { useQueryState } from "nuqs";
import {
  type OnboardingStep,
  onboardingNextParser,
  onboardingStepParser,
  sanitizeOnboardingNext,
} from "../lib/search-params/onboarding";

export function useOnboardingStep(defaultStep: OnboardingStep) {
  const [step, setStep] = useQueryState(
    "step",
    onboardingStepParser.withDefault(defaultStep).withOptions({ clearOnDefault: false }),
  );
  const [rawNext] = useQueryState("next", onboardingNextParser);
  const safeNext = sanitizeOnboardingNext(rawNext);

  return {
    step,
    setStep,
    safeNext,
  };
}
