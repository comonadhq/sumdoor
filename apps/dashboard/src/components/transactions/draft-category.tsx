"use client";

import { useQuery } from "@tanstack/react-query";

import { useTRPC } from "../../trpc/client";
import { CategoryPicker } from "../categories/category-picker";

export function DraftCategory({
  id,
  select,
}: {
  readonly id: string | null;
  readonly select: (id: string) => void;
}) {
  const trpc = useTRPC();
  const { data } = useQuery(trpc.categories.list.queryOptions());
  const current = data?.state === "ready" ? data.data.find((category) => category.id === id) : null;
  return <CategoryPicker placement="sheet" current={current ?? null} onSelect={select} />;
}
