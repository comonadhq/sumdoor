import type { CSSProperties, ReactNode } from "react";
import {
  EMAIL_BRAND,
  EMAIL_MARK_2X_DATA_URI,
  EMAIL_MARK_ALT,
  EMAIL_MARK_HEIGHT,
  EMAIL_MARK_WIDTH,
} from "../brand";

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

const BODY: CSSProperties = {
  margin: 0,
  padding: "24px 16px",
  backgroundColor: EMAIL_BRAND.light.background,
  color: EMAIL_BRAND.light.foreground,
  fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
  fontSize: "14px",
  lineHeight: "20px",
};

const CONTAINER: CSSProperties = {
  maxWidth: "560px",
  margin: "0 auto",
};

const HEADER: CSSProperties = {
  paddingBottom: "20px",
  marginBottom: "20px",
  borderBottom: `1px solid ${EMAIL_BRAND.light.border}`,
};

const MARK_IMG: CSSProperties = {
  display: "inline-block",
  verticalAlign: "middle",
  borderRadius: "6px",
};

const WORDMARK: CSSProperties = {
  display: "inline-block",
  verticalAlign: "middle",
  marginLeft: "8px",
  fontSize: "20px",
  fontWeight: 600,
  letterSpacing: "-0.04em",
  color: EMAIL_BRAND.light.foreground,
};

const CODE: CSSProperties = {
  fontSize: "24px",
  fontWeight: 700,
  letterSpacing: "4px",
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace',
};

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
      <body style={BODY}>
        <div data-skip-in-text="true" style={HIDDEN}>{`${preview}${PREVIEW_PADDING}`}</div>
        <div style={CONTAINER}>
          <div data-skip-in-text="true" style={HEADER}>
            <img
              src={EMAIL_MARK_2X_DATA_URI}
              alt={EMAIL_MARK_ALT}
              width={EMAIL_MARK_WIDTH}
              height={EMAIL_MARK_HEIGHT}
              style={MARK_IMG}
            />
            <span style={WORDMARK}>nech</span>
          </div>
          {children}
        </div>
      </body>
    </html>
  );
}

export function Code({ children }: { readonly children: string }) {
  return <p style={CODE}>{children}</p>;
}
