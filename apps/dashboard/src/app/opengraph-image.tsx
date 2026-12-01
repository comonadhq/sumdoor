import { BRAND_RULES, MARK_SVG_PATH, WORDMARK_SVG_PATH } from "@sumdoor/ui/brand";
import { BRAND_SURFACE_LIGHT } from "@sumdoor/ui/brand/palette";
import { ImageResponse } from "next/og";

export const alt = "Sumdoor — Personal finance across every account, currency and country.";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function OpenGraphImage() {
  const tokens = BRAND_SURFACE_LIGHT;
  return new ImageResponse(
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        backgroundColor: tokens.background,
        color: tokens.foreground,
        padding: "72px 80px",
        fontFamily: "system-ui, -apple-system, sans-serif",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: "18px" }}>
        <svg width="56" height="56" viewBox="0 0 24 24" fill="none" role="img" aria-label="Sumdoor">
          <rect
            width="24"
            height="24"
            rx={BRAND_RULES.cornerRadiusUnits}
            fill={tokens.foreground}
          />
          <path
            d={MARK_SVG_PATH}
            stroke={tokens.background}
            strokeWidth={BRAND_RULES.archStrokeWidth}
            strokeLinecap="square"
            strokeLinejoin="miter"
          />
        </svg>
        <svg
          width="191"
          height="56"
          viewBox="0 0 82 24"
          fill="none"
          role="img"
          aria-label="Sumdoor"
        >
          <path d={WORDMARK_SVG_PATH} fill={tokens.foreground} fillRule="evenodd" />
        </svg>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: "20px", maxWidth: "880px" }}>
        <div
          style={{
            fontSize: "52px",
            fontWeight: 600,
            lineHeight: 1.12,
            letterSpacing: "-0.03em",
          }}
        >
          Personal finance across every account, currency and country.
        </div>
        <div style={{ fontSize: "24px", color: tokens.mutedForeground }}>
          Single-user, multi-currency ledger, allocation flow, bills calendar and payoff planner.
        </div>
      </div>

      <div
        style={{
          display: "flex",
          borderTop: `1px solid ${tokens.border}`,
          paddingTop: "24px",
          fontSize: "20px",
          color: tokens.mutedForeground,
        }}
      >
        app.sumdoor.com
      </div>
    </div>,
    { ...size },
  );
}
