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

function murmur3Finalizer(hash: number): number {
  const first = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b);
  const second = Math.imul(first ^ (first >>> 13), 0xc2b2ae35);
  return (second ^ (second >>> 16)) >>> 0;
}

function slugHash(text: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193);
  }
  return murmur3Finalizer(hash);
}

/** The colour of a Category with no chosen colour: the token with the highest hash before its slug. */
export function categoryColour(slug: string): CategoryColour {
  return COLOURS.reduce<CategoryColour>(
    (best, colour) => (slugHash(`${colour}:${slug}`) > slugHash(`${best}:${slug}`) ? colour : best),
    "chart-1",
  );
}
