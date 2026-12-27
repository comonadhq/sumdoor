import type { MessageKey } from "@sumdoor/i18n";

import type { CategoryColour } from "./door-types";

export const CATEGORY_COLOURS = [
  "chart-1",
  "chart-2",
  "chart-3",
  "chart-4",
  "chart-5",
  "chart-6",
  "chart-7",
  "chart-8",
] as const satisfies readonly CategoryColour[];

export const COLOUR_CLASSES = {
  "chart-1": { icon: "text-chart-1", swatch: "bg-chart-1" },
  "chart-2": { icon: "text-chart-2", swatch: "bg-chart-2" },
  "chart-3": { icon: "text-chart-3", swatch: "bg-chart-3" },
  "chart-4": { icon: "text-chart-4", swatch: "bg-chart-4" },
  "chart-5": { icon: "text-chart-5", swatch: "bg-chart-5" },
  "chart-6": { icon: "text-chart-6", swatch: "bg-chart-6" },
  "chart-7": { icon: "text-chart-7", swatch: "bg-chart-7" },
  "chart-8": { icon: "text-chart-8", swatch: "bg-chart-8" },
} as const satisfies Record<CategoryColour, { readonly icon: string; readonly swatch: string }>;

export const COLOUR_MESSAGE_KEYS = {
  "chart-1": "categories.colour.green",
  "chart-2": "categories.colour.blue",
  "chart-3": "categories.colour.ochre",
  "chart-4": "categories.colour.red",
  "chart-5": "categories.colour.teal",
  "chart-6": "categories.colour.purple",
  "chart-7": "categories.colour.grey",
  "chart-8": "categories.colour.lime",
} as const satisfies Record<CategoryColour, MessageKey>;
