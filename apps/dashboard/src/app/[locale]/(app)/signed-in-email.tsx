"use client";

import { useSuspenseQuery } from "@tanstack/react-query";

import { useTRPC } from "../../../trpc/client";

export function SignedInEmail() {
  const trpc = useTRPC();
  const { data } = useSuspenseQuery(trpc.profile.get.queryOptions());
  return <p>{data.email}</p>;
}
