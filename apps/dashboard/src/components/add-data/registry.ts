import type { ReactNode } from "react";

export interface AddDataOption {
  readonly id: string;
  readonly block: string;
  readonly title: string;
  readonly render: () => ReactNode;
}

// Source: B06 Settings + onboarding contract (append-only, one section per lane, no placeholders).
export const ADD_DATA_OPTIONS: readonly AddDataOption[] = [
  // --- lane:A ---
  // --- lane:B ---
  // --- lane:C ---
  // --- lane:spine ---
];
