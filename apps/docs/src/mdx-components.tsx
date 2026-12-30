import { translateDocs as t } from "@sumdoor/i18n/docs";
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
          {t("docs.rest.fullScreen")}
        </Link>{" "}
        · <a href={`${origin}/openapi.json`}>{t("docs.rest.liveSpec")}</a>
      </p>
      <iframe
        className="w-full rounded-md border border-fd-border"
        height="540"
        title={t("docs.rest.frameTitle")}
        src="/developers/rest"
      />
    </>
  );
}

function ToolInventory() {
  return (
    <>
      <p>
        {t("docs.tools.inventory", { count: inventory.filter((tool) => !tool.binary).length })}{" "}
        {t("docs.tools.restDownload")} {t("docs.tools.mcpDownload")}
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
