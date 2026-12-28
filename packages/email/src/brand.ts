// Source: docs/product/design-system.md §6; ADR 0007 D1 and D6 (DZ-90).
// The one sanctioned home for literal hexes, mirrored from packages/ui/src/styles/globals.css by brand.test.ts.
export const EMAIL_BRAND = {
  light: {
    background: "#ffffff",
    foreground: "#121212",
    card: "#f7f6f3",
    muted: "#e8e6e1",
    mutedForeground: "#616161",
    border: "#dad8d2",
    primary: "#121212",
    primaryForeground: "#fafafa",
    positiveInk: "#137538",
    warningInk: "#a84d08",
    infoInk: "#1d4ed8",
    dangerInk: "#b91c1c",
  },
  dark: {
    background: "#0d0d0d",
    foreground: "#fafafa",
    card: "#121212",
    muted: "#1c1c1c",
    mutedForeground: "#8a8a8a",
    border: "#282828",
    primary: "#fafafa",
    primaryForeground: "#121212",
    positiveInk: "#4ade80",
    warningInk: "#fbbf24",
    infoInk: "#60a5fa",
    dangerInk: "#f87171",
  },
} as const;

export const EMAIL_TOKEN_MAP = {
  background: "--background",
  foreground: "--foreground",
  card: "--card",
  muted: "--muted",
  mutedForeground: "--muted-foreground",
  border: "--border",
  primary: "--primary",
  primaryForeground: "--primary-foreground",
  positiveInk: "--positive-ink",
  warningInk: "--warning-ink",
  infoInk: "--info-ink",
  dangerInk: "--danger-ink",
} as const satisfies Record<keyof typeof EMAIL_BRAND.light, string>;

export const EMAIL_MARK_ALT = "Sumdoor";
export const EMAIL_MARK_WIDTH = 24;
export const EMAIL_MARK_HEIGHT = 24;

export const EMAIL_MARK_1X_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAABgAAAAYCAYAAADgdz34AAAAsElEQVR42u2WwQ3DIAxFGSFiIDZgF9ZgAjZgEu6ZgUlcPpJbCyVNS+Kc8qUvWXbiZzjEMUbIWhua12aaNN4NZlRLLicbb4EWCbiy+Rsir4WUHLSm/5xCsXn3T4AYI9VaiYUYuUsAOWfaE2qnAJiSlVIi7303YtbRSb4C+FrQcKwxBM9MA1iYeqwhx5oCyAZHgK36A3gANwCcc1RK6Ub8b10C1D/XugtHfWXesvQ1f1tewPtNXE44Q0gAAAAASUVORK5CYII=";

export const EMAIL_MARK_2X_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAYAAABXAvmHAAABWUlEQVR42u2a0Y2DMAyGPQMTwAYswg6MwDPL9I0NeO4QTMAEYQNf/lN6ulKgCaQpRrZkCYU48RfsRCQh2pAsy3KrjdW7VWOVE6lxfaLvnELFOX5L6PA7vXmD2Ip14tEO+Sq1j/N8cq0lO78M4WLeCAIwTzlxsoT1Tuz/o89CNSc310oFaMgtGFIB7iQseV+SmT7VeFmWXFXVr+L5U/1EBYCzXdfxNE08F5ThHeqcDqAoCu77nn0FdWFzCgA4MgwDhwpsYkDQN5yPCXEIYC1sxnHktm3/khjPKFsLp68AwLElgbNrNni3JEcSezcAZpQQ57cg0FZygPlUiRDxtZ2HE9pKCoCFac/ob32FvYsdxYr/kDg+aq8ACqAACqAACqAACqAACqAA0QDMnt2Ixw/7Q0N2F47az7cWxW/uit9el33AIf6I6RKHfOKPWS9x0H2JqwaXuOwh7brND8KLBhDynPs3AAAAAElFTkSuQmCC";

export const EMAIL_MARK_1X_DATA_URI = `data:image/png;base64,${EMAIL_MARK_1X_BASE64}`;
export const EMAIL_MARK_2X_DATA_URI = `data:image/png;base64,${EMAIL_MARK_2X_BASE64}`;

export const EMAIL_WORDMARK = "sumdoor";
