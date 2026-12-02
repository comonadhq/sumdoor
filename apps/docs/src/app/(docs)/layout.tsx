import { DocsLayout } from "fumadocs-ui/layouts/docs";
import type { ReactNode } from "react";

import { DEFAULT_API_URL, DEFAULT_APP_URL, safeOrigin } from "../../lib/origins";
import { source } from "../../lib/source";

export default function Layout({ children }: { readonly children: ReactNode }) {
  const apiUrl = safeOrigin(process.env.NEXT_PUBLIC_API_URL, DEFAULT_API_URL);
  const appUrl = safeOrigin(process.env.NEXT_PUBLIC_APP_URL, DEFAULT_APP_URL);
  return (
    <DocsLayout
      tree={source.getPageTree()}
      nav={{
        title: "Sumdoor Docs",
        url: "/",
      }}
      links={[
        { text: "Dashboard", url: appUrl, external: true },
        { text: "OpenAPI", url: `${apiUrl}/openapi.json`, external: true },
      ]}
    >
      {children}
    </DocsLayout>
  );
}
