export function MarkArch({ size = 32 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" role="img" aria-label="Nech mark, arch">
      <rect width="24" height="24" rx="6" className="fill-foreground" />
      <path
        d="M8 17.5V11a4 4 0 0 1 8 0v6.5"
        fill="none"
        strokeWidth="2.25"
        strokeLinecap="square"
        className="stroke-background"
      />
    </svg>
  );
}

export function MarkLedger({ size = 32 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" role="img" aria-label="Nech mark, ledger">
      <rect width="24" height="24" rx="6" className="fill-foreground" />
      <rect x="6" y="7" width="12" height="2" className="fill-background" />
      <rect x="6" y="11" width="9" height="2" className="fill-background" />
      <rect x="6" y="15" width="5" height="2" className="fill-background" />
    </svg>
  );
}

export function Wordmark({ height = 28 }: { height?: number }) {
  return (
    <svg
      height={height}
      viewBox="0 0 104 28"
      role="img"
      aria-label="Nech"
      className="overflow-visible"
    >
      <rect y="2" width="24" height="24" rx="6" className="fill-foreground" />
      <path
        d="M8 19.5V13a4 4 0 0 1 8 0v6.5"
        fill="none"
        strokeWidth="2.25"
        strokeLinecap="square"
        className="stroke-background"
      />
      <text
        x="32"
        y="21"
        className="fill-foreground font-sans font-semibold"
        style={{ fontSize: 22, letterSpacing: "-0.04em" }}
      >
        nech
      </text>
    </svg>
  );
}
