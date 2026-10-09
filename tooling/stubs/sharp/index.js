// Nech serves its Next.js apps on Vercel, whose image optimiser does not use sharp, and never
// optimises images in-process (DS-63; ADR 0002 rows 10–11 already refuse it for logos).
// Resolving sharp means something tried to optimise locally.
throw new Error(
  "sharp is stubbed in Nech (DS-63): image optimisation runs on Vercel, not in-process.",
);
