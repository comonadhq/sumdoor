import type { CSSProperties, ReactNode } from "react";

// Mail clients fill a short preview with the body text after it, so blanks pad the preview out.
const PREVIEW_PADDING = "\u00a0\u200c".repeat(90);

const HIDDEN: CSSProperties = {
  display: "none",
  overflowX: "hidden",
  overflowY: "hidden",
  lineHeight: "1px",
  opacity: 0,
  maxHeight: 0,
  maxWidth: 0,
};

const CODE: CSSProperties = { fontSize: "24px", fontWeight: 700, letterSpacing: "4px" };

export function Layout({
  preview,
  children,
}: {
  readonly preview: string;
  readonly children: ReactNode;
}) {
  return (
    <html lang="en-GB">
      <head>
        <meta content="text/html; charset=UTF-8" httpEquiv="Content-Type" />
      </head>
      <body>
        <div data-skip-in-text="true" style={HIDDEN}>{`${preview}${PREVIEW_PADDING}`}</div>
        {children}
      </body>
    </html>
  );
}

export function Code({ children }: { readonly children: string }) {
  return <p style={CODE}>{children}</p>;
}
