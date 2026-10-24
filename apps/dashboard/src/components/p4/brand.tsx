const ARCH = "M8 17.5V11a4 4 0 0 1 8 0v6.5";
const FAVICON_GLYPH = "M4 12V8a4 4 0 0 1 8 0v4h-2V8a2 2 0 0 0-4 0v4z";

export function Mark({ size = 32 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" role="img" aria-label="Nech">
      <rect width="24" height="24" rx="6" className="fill-foreground" />
      <path
        d={ARCH}
        fill="none"
        strokeWidth="2.25"
        strokeLinecap="square"
        className="stroke-background"
      />
    </svg>
  );
}

export function FaviconMark({ size = 16 }: { size?: 16 | 32 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" role="img" aria-label="Nech">
      <rect width="16" height="16" rx="4" className="fill-foreground" />
      <path d={FAVICON_GLYPH} className="fill-background" />
    </svg>
  );
}

export function Wordmark({ height = 24 }: { height?: number }) {
  return (
    <svg
      width={(height * 84) / 24}
      height={height}
      viewBox="0 0 84 24"
      className="overflow-visible"
      role="img"
      aria-label="Nech"
    >
      <rect width="24" height="24" rx="6" className="fill-foreground" />
      <path
        d={ARCH}
        fill="none"
        strokeWidth="2.25"
        strokeLinecap="square"
        className="stroke-background"
      />
      <text
        x="32"
        y="19"
        className="fill-foreground font-sans font-semibold"
        style={{ fontSize: 22, letterSpacing: "-0.04em" }}
      >
        nech
      </text>
    </svg>
  );
}
