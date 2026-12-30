"use client";
import { translateDocs as t } from "@sumdoor/i18n/docs";
import { Input } from "@ui-sdk/react/input";
import Link from "next/link";
import { useState } from "react";

import type { inventory } from "./lib/inventory";

export function ToolList({ tools }: { readonly tools: typeof inventory }) {
  const [query, setQuery] = useState("");
  const term = query.trim().toLowerCase();
  const matches = tools.filter((tool) =>
    [tool.name, tool.title, tool.operationId, tool.scope, tool.rest].some((field) =>
      field.toLowerCase().includes(term),
    ),
  );
  return (
    <div className="not-prose tool-list min-h-[75svh]">
      <label htmlFor="tool-search" className="font-medium">
        {t("docs.tools.search")}
      </label>
      <Input
        type="search"
        id="tool-search"
        value={query}
        onValueChange={setQuery}
        className="mt-2 h-9 w-full min-w-0 rounded-md border border-fd-muted-foreground bg-transparent px-3 py-1 text-base focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fd-foreground md:text-sm"
      />
      <p role="status" className="my-3 text-sm text-fd-muted-foreground">
        {t("docs.tools.count", { count: matches.length, total: tools.length })}
      </p>
      <ul>
        {matches.map((tool) => (
          <li
            key={tool.name}
            id={tool.name}
            className="scroll-mt-28 border-t border-fd-border py-4"
          >
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <a
                href={`#${tool.name}`}
                className="font-mono font-semibold underline underline-offset-4"
              >
                {tool.name}
              </a>
              <code className="text-sm">{tool.scope}</code>
            </div>
            <p className="my-2">{tool.title}</p>
            <Link
              prefetch={false}
              href={`/developers/rest#v1/${tool.operationId}`}
              className="font-mono text-sm underline underline-offset-4"
            >
              {tool.rest}
            </Link>
            <p className="mt-2 text-sm text-fd-muted-foreground">
              {t("docs.tools.flags", {
                readOnly: String(tool.readOnly),
                confirm: String(tool.confirm),
                destructive: String(tool.destructive),
              })}
            </p>
          </li>
        ))}
      </ul>
    </div>
  );
}
