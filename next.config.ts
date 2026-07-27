import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The studio is a local-first tool: every route touches the filesystem and the
  // App Store Connect API, so nothing benefits from static generation.
  experimental: {
    // Server Actions receive whole documents (a 175-territory app doc with
    // localizations runs well past the 1 MB default).
    serverActions: { bodySizeLimit: "8mb" },
  },
  typedRoutes: true,
};

export default nextConfig;
