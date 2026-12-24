import type { CategoryColour } from "@sumdoor/db/vocabularies";

const COLOURS = [
  "chart-1",
  "chart-2",
  "chart-3",
  "chart-4",
  "chart-5",
  "chart-6",
  "chart-7",
  "chart-8",
] as const satisfies readonly CategoryColour[];

function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193);
  }
  return hash >>> 0;
}

/** The colour of a Category with no chosen colour: the token with the highest hash before its slug. */
export function categoryColour(slug: string): CategoryColour {
  return COLOURS.reduce<CategoryColour>(
    (best, colour) => (fnv1a(`${colour}:${slug}`) > fnv1a(`${best}:${slug}`) ? colour : best),
    "chart-1",
  );
}
