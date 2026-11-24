import { BRAND_RULES, MARK_SVG_PATH } from "@nech/ui/brand";
import { BRAND_SURFACE_LIGHT } from "@nech/ui/brand/palette";
import { ImageResponse } from "next/og";

export const size = { width: 32, height: 32 };
export const contentType = "image/png";

export default function Icon() {
  const { background, foreground } = BRAND_SURFACE_LIGHT;
  return new ImageResponse(
    <svg width="32" height="32" viewBox="0 0 24 24" fill="none" role="img" aria-label="Nech">
      <rect width="24" height="24" rx={BRAND_RULES.cornerRadiusUnits} fill={foreground} />
      <path
        d={MARK_SVG_PATH}
        stroke={background}
        strokeWidth={BRAND_RULES.archStrokeWidth}
        strokeLinecap="square"
        strokeLinejoin="miter"
      />
    </svg>,
    { ...size },
  );
}
