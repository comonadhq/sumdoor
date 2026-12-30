import defaultMdxComponents from "fumadocs-ui/mdx";
import type { MDXComponents } from "mdx/types";
import Link from "next/link";

import { inventory } from "./lib/inventory";
import { DEFAULT_API_URL, safeOrigin } from "./lib/origins";
import { ToolList } from "./tool-list";

function RestReference() {
  const origin = safeOrigin(process.env.NEXT_PUBLIC_API_URL, DEFAULT_API_URL);
  return (
    <>
      <p>
        <Link href="/developers/rest" prefetch={false}>
          Full-screen Scalar
        </Link>{" "}
        · <a href={`${origin}/openapi.json`}>Live OpenAPI JSON</a>
      </p>
      <iframe
        className="w-full rounded-md border border-fd-border"
        height="540"
        title="Sumdoor REST reference"
        src="/developers/rest"
      />
    </>
  );
}

function ToolInventory() {
  return (
    <>
      <p>
        The public inventory includes {inventory.filter((tool) => !tool.binary).length} standard
        Doors and the document download. REST streams the file. MCP returns a short-lived signed
        URL.
      </p>
      <ToolList tools={inventory} />
    </>
  );
}

export function getMDXComponents(components?: MDXComponents): MDXComponents {
  return {
    ...defaultMdxComponents,
    RestReference,
    ToolInventory,
    ...components,
  };
}
