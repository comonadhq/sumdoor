"use client";

import { Lockup, Mark } from "@sumdoor/ui/brand";
import { ScrollArea } from "@sumdoor/ui/components/scroll-area";
import { cn, focusRingInset } from "@sumdoor/ui/lib/utils";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { MainMenu } from "./main-menu";

export function Sidebar() {
  const [expanded, setExpanded] = useState(false);
  const asideRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const node = asideRef.current;
    if (node === null) return;
    const expand = () => setExpanded(true);
    const collapse = () => setExpanded(false);
    node.addEventListener("mouseenter", expand);
    node.addEventListener("mouseleave", collapse);
    return () => {
      node.removeEventListener("mouseenter", expand);
      node.removeEventListener("mouseleave", collapse);
    };
  }, []);

  return (
    <aside
      ref={asideRef}
      data-slot="sidebar"
      data-expanded={expanded ? "true" : "false"}
      onFocusCapture={() => setExpanded(true)}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setExpanded(false);
        }
      }}
      className={cn(
        "fixed inset-y-0 left-0 z-30 hidden flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground motion-safe:transition-[width] md:flex",
        expanded ? "w-60 shadow-sheet" : "w-rail",
      )}
    >
      <div className="flex h-header shrink-0 items-center border-b border-sidebar-border px-4">
        <Link href="/" className={cn("inline-flex items-center rounded-md p-1", focusRingInset)}>
          {expanded ? <Lockup /> : <Mark size={24} />}
        </Link>
      </div>
      <ScrollArea className="flex-1">
        <MainMenu expanded={expanded} />
      </ScrollArea>
    </aside>
  );
}
