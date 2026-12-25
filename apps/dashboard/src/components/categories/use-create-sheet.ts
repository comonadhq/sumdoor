"use client";

import { useRouter } from "next/navigation";
import { useQueryState } from "nuqs";
import { useCallback, useRef } from "react";

import { categoryCreateParser } from "../../lib/search-params/categories";

export function useCreateSheet() {
  const router = useRouter();
  const [isOpen, setIsOpen] = useQueryState("new", categoryCreateParser);
  const hasOwnHistoryStep = useRef(false);

  const open = useCallback(() => {
    hasOwnHistoryStep.current = true;
    void setIsOpen(true, { history: "push" });
  }, [setIsOpen]);

  const close = useCallback(() => {
    if (hasOwnHistoryStep.current) router.back();
    else void setIsOpen(null, { history: "replace" });
    hasOwnHistoryStep.current = false;
  }, [router, setIsOpen]);

  return { isOpen, open, close };
}
