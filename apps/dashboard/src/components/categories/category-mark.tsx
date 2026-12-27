import { cn } from "@sumdoor/ui/lib/utils";
import { createElement } from "react";

import { categoryIcon } from "./category-icons";
import { COLOUR_CLASSES } from "./colours";
import type { CurrentCategory } from "./door-types";

export function CategoryMark({ icon, colour }: Pick<CurrentCategory, "icon" | "colour">) {
  return createElement(categoryIcon(icon), {
    "aria-hidden": true,
    className: cn("shrink-0", COLOUR_CLASSES[colour].icon),
  });
}
