// Nech serves its Next.js apps on Vercel, whose image optimiser does not use sharp, and never
// optimises images itself (ADR 0002). Resolving sharp means something tried to optimise locally.
throw new Error(
  "sharp is stubbed in Nech (DS-63): image optimisation runs on Vercel, not in-process.",
);
