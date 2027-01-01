import type { NextConfig } from "next";

// experimental.inlineCss was evaluated and rejected on Next 16.0.10: it
// removed the render-blocking stylesheet but exploded Total Blocking Time
// from ~150ms to 3-7s in Lighthouse. Re-evaluate only with measurements.
//
// Since Next 16.3, Turbopack evicts its dev caches to disk by default, so the
// old `experimental.turbopackMemoryLimit` cap for long dev sessions is gone.
const nextConfig: NextConfig = {
  // The dev badge sits where the portfolio navigator lives and pollutes
  // review screenshots; errors still surface in the console and overlay.
  devIndicators: false,
  typescript: {
    // Type errors still fail the build: `pnpm build` runs TypeScript 7
    // (`next typegen && tsc --noEmit`) before `next build`, in ~3 s.
    // Next's own check would use the package named `typescript`, which here
    // is TypeScript 6's API kept for ESLint, and takes ~2 minutes.
    ignoreBuildErrors: true,
  },
};

export default nextConfig;
