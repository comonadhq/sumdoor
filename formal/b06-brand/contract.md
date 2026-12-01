# B06/S2 — Brand identity, static assets, email mirror, OG image, and CLI banner

- [criterion:brand-assets] Every required brand file (`favicon.ico`, `icon.svg`, `icon-dark.svg`, `apple-icon.png`, `brand/*`) exists in both `apps/dashboard/public` and `apps/website/public`, matches byte-for-byte, has exact PNG/ICO dimensions, and mirrors light and dark tokens from `globals.css`.
- [criterion:brand-components] `Mark`, `Wordmark`, and `Lockup` render the DZ-90 geometry and token classes with accessible names, enforce the 16px minimum mark size, and avoid duplicate accessible names inside `Lockup`.
- [criterion:brand-email] Every hex in `packages/email/src/brand.ts` mirrors `globals.css` in both themes, and the 1x/2x email mark PNGs match `apps/dashboard/public/brand/email-mark-{1x,2x}.png`.
- [criterion:brand-cli] The CLI banner outputs plain lowercase `"sumdoor\n"` on interactive TTYs with no ANSI colour escapes and outputs empty string when `--json` is set or stdout is not a TTY.
