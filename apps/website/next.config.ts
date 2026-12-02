import type { NextConfig } from "next";
import path from "node:path";

const monorepoRoot = path.resolve(import.meta.dirname, "../..");

const nextConfig: NextConfig = {
  poweredByHeader: false,
  outputFileTracingRoot: monorepoRoot,
  turbopack: {
    root: monorepoRoot,
  },
  // allseasonsolar.net is the canonical site for organic search. This site
  // stays live for ad and campaign traffic but asks search engines not to
  // index any of it, so the two domains stop competing for the same searches.
  // robots.txt still allows crawling: Google has to fetch a page to see this.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [{ key: "X-Robots-Tag", value: "noindex" }],
      },
    ];
  },
};

export default nextConfig;
