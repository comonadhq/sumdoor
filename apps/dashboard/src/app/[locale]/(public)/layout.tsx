import type { Viewport } from "next";

export const viewport: Viewport = { colorScheme: "light dark" };

export default function PublicLayout({ children }: LayoutProps<"/[locale]">) {
  return children;
}
