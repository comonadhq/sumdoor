import type { ReactNode } from "react";

import { type AccountPlaceFiller, fillersOf } from "./registry";

export function HeaderPlace({
  places,
  children,
}: {
  readonly places: readonly AccountPlaceFiller[];
  readonly children: ReactNode;
}) {
  const [filler] = fillersOf("header", places);
  if (filler === undefined) return children;
  const Filler = filler.component;
  return <Filler />;
}
