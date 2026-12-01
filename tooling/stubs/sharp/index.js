// Sumdoor serves its Next.js apps on Vercel, whose image optimiser does not use sharp, and never
// optimises images in-process (DS-63; ADR 0002 rows 10–11 already refuse it for logos).
// This stub keeps sharp's LGPL libvips binaries out of bun.lock; it is not a detector. Next's
// `/_next/image` route catches this throw and serves the original image unoptimised, with no log
// line, in `next dev` and `next start`; the throw surfaces only where Next calls sharp with no
// fallback, such as blur placeholders for static image imports in a webpack `next build`.
throw new Error(
  "sharp is stubbed in Sumdoor (DS-63): images are optimised on Vercel, never in-process. Render logos as a plain <img loading=lazy referrerpolicy=origin>; in-process image work needs a decision first.",
);
