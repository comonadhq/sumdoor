import { TRPCReactProvider } from "../../../trpc/client";
import { POST_QUERIES } from "../../../trpc/server";

export default function AppLayout({ children }: LayoutProps<"/[locale]">) {
  return <TRPCReactProvider postQueries={POST_QUERIES}>{children}</TRPCReactProvider>;
}
