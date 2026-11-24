"use client";

import { createContext, type ReactNode, useContext } from "react";

export interface UiLabels {
  readonly close: string;
  readonly commandTitle: string;
  readonly commandDescription: string;
}

const DEFAULT_UI_LABELS: UiLabels = {
  close: "Close",
  commandTitle: "Command menu",
  commandDescription: "Search for a command or destination.",
};

const UiLabelsContext = createContext<UiLabels>(DEFAULT_UI_LABELS);

export function UiLabelsProvider({
  labels,
  children,
}: {
  readonly labels: UiLabels;
  readonly children: ReactNode;
}) {
  return <UiLabelsContext.Provider value={labels}>{children}</UiLabelsContext.Provider>;
}

export function useUiLabels(): UiLabels {
  return useContext(UiLabelsContext);
}
