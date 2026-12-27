import { expect, test } from "bun:test";
import { join } from "node:path";

import { ShapesIcon } from "@sumdoor/ui/components/icons";
import { YAML } from "bun";
import { z } from "zod";

import { categoryIcon } from "./category-icons";

const SEED = join(
  import.meta.dir,
  "../../../../../packages/supabase/supabase/seed/reference/categories.yaml",
);

test("[control:B10-S4-ICONS] each icon of the seeded Categories has its own drawing", async () => {
  const seeded = z
    .array(z.object({ icon: z.string().optional() }))
    .parse(YAML.parse(await Bun.file(SEED).text()));
  const names = [...new Set(seeded.flatMap(({ icon }) => icon ?? []))];
  expect(names.length).toBeGreaterThan(50);
  expect(names.filter((name) => categoryIcon(name) === ShapesIcon)).toEqual([]);
});

test("no icon, an icon that the map does not hold and an object key give the general drawing", () => {
  expect([null, "axolotl", "toString"].map(categoryIcon)).toEqual([
    ShapesIcon,
    ShapesIcon,
    ShapesIcon,
  ]);
});
