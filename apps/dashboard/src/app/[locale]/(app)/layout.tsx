import { Suspense } from "react";

import { GlobalSheetsProvider } from "../../../components/sheets/global-sheets-provider";
import { TRPCReactProvider } from "../../../trpc/client";
import { POST_QUERIES } from "../../../trpc/server";

export default function AppLayout({ children }: LayoutProps<"/[locale]">) {
  return (
    <TRPCReactProvider postQueries={POST_QUERIES}>
      {children}
      <Suspense fallback={null}>
        <GlobalSheetsProvider />
      </Suspense>
    </TRPCReactProvider>
  );
}
