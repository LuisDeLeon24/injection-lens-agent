import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ["pg", "unpdf"],
  outputFileTracingExcludes: {
    "*": ["./docs/eval/**", "./docs/measured/**"],
  },
  outputFileTracingIncludes: {
    "/api/actions": ["./policy/capability.json"],
    "/api/ctf": ["./policy/capability.json"],
    "/api/health": ["./policy/capability.json"],
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async rewrites() {
    return [
      { source: "/scan", destination: "/api/scan" },
      { source: "/traces/:id", destination: "/api/traces/:id" },
      { source: "/guarded-fetch", destination: "/api/guarded-fetch" },
      { source: "/demo", destination: "/api/demo" },
      { source: "/health", destination: "/api/health" },
    ];
  },
};

export default nextConfig;
