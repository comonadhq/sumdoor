import { SOURCE_LOCALE } from "@sumdoor/i18n/locales";
import type { CSSProperties, ReactNode } from "react";

import {
  EMAIL_BRAND,
  EMAIL_MARK_1X_DATA_URI,
  EMAIL_MARK_2X_DATA_URI,
  EMAIL_MARK_ALT,
  EMAIL_MARK_HEIGHT,
  EMAIL_MARK_WIDTH,
  EMAIL_WORDMARK,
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
  borderBottomWidth: "1px",
  borderBottomStyle: "solid",
};

const MARK_IMG: CSSProperties = {
  display: "inline-block",
  verticalAlign: "middle",
  borderRadius: "6px",
  borderWidth: "1px",
  borderStyle: "solid",
};

const WORDMARK: CSSProperties = {
  display: "inline-block",
  verticalAlign: "middle",
  marginLeft: "8px",
  fontSize: "20px",
  fontWeight: 600,
  letterSpacing: "-0.04em",
};

const CODE: CSSProperties = {
  fontSize: "24px",
  fontWeight: 700,
  letterSpacing: "4px",
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace',
};

const THEME_CSS = `
:root { color-scheme: light dark; supported-color-schemes: light dark; }
.sumdoor-body { background-color: ${EMAIL_BRAND.light.background}; color: ${EMAIL_BRAND.light.foreground}; }
.sumdoor-header { border-bottom-color: ${EMAIL_BRAND.light.border}; }
.sumdoor-wordmark { color: ${EMAIL_BRAND.light.foreground}; }
.sumdoor-mark { border-color: ${EMAIL_BRAND.light.border}; background-color: ${EMAIL_BRAND.light.background}; }
@media (prefers-color-scheme: dark) {
  .sumdoor-body { background-color: ${EMAIL_BRAND.dark.background}; color: ${EMAIL_BRAND.dark.foreground}; }
  .sumdoor-header { border-bottom-color: ${EMAIL_BRAND.dark.border}; }
  .sumdoor-wordmark { color: ${EMAIL_BRAND.dark.foreground}; }
  .sumdoor-mark { border-color: ${EMAIL_BRAND.dark.border}; background-color: ${EMAIL_BRAND.light.background}; }
}
`.trim();

export function Layout({
  preview,
  children,
}: {
  readonly preview: string;
  readonly children: ReactNode;
}) {
  return (
    <html lang={new Intl.Locale(SOURCE_LOCALE).language}>
      <head>
        <meta content="text/html; charset=UTF-8" httpEquiv="Content-Type" />
        <meta name="color-scheme" content="light dark" />
        <meta name="supported-color-schemes" content="light dark" />
        <style>{THEME_CSS}</style>
      </head>
      <body className="sumdoor-body" style={BODY}>
        <div data-skip-in-text="true" style={HIDDEN}>{`${preview}${PREVIEW_PADDING}`}</div>
        <div style={CONTAINER}>
          <div data-skip-in-text="true" className="sumdoor-header" style={HEADER}>
            <img
              src={EMAIL_MARK_1X_DATA_URI}
              srcSet={`${EMAIL_MARK_1X_DATA_URI} 1x, ${EMAIL_MARK_2X_DATA_URI} 2x`}
              alt={EMAIL_MARK_ALT}
              width={EMAIL_MARK_WIDTH}
              height={EMAIL_MARK_HEIGHT}
              className="sumdoor-mark"
              style={MARK_IMG}
            />
            <span className="sumdoor-wordmark" style={WORDMARK}>
              {EMAIL_WORDMARK}
            </span>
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
