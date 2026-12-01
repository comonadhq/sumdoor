import { BRAND_RULES, FAVICON_16_ARCH_PATH } from "@sumdoor/ui/brand";
import { BRAND_SURFACE_LIGHT } from "@sumdoor/ui/brand/palette";
import { ImageResponse } from "next/og";

export const size = { width: 32, height: 32 };
export const contentType = "image/png";

export default function Icon() {
  const { background, foreground } = BRAND_SURFACE_LIGHT;
  return new ImageResponse(
    <svg width="32" height="32" viewBox="0 0 16 16" fill="none" role="img" aria-label="Sumdoor">
      <rect width="16" height="16" rx={BRAND_RULES.faviconCornerRadius} fill={foreground} />
      <path
        d={FAVICON_16_ARCH_PATH}
        stroke={background}
        strokeWidth={BRAND_RULES.faviconArchStrokeWidth}
        strokeLinecap="butt"
      />
    </svg>,
    { ...size },
  );
}
