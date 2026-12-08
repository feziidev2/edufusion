import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The dev server only answers requests whose Origin hostname is listed here.
  // A phone or laptop on the same Wi-Fi reaches the app through the machine's
  // LAN address, so that address (and the usual home ranges) are allowed.
  allowedDevOrigins: ["192.168.100.165", "192.168.1.43", "192.168.*.*", "10.*.*.*"],
  poweredByHeader: false,
  // Security tests boot a second, isolated server instance via NEXT_DIST_DIR
  // so they never share build output (or the dev lock) with the main server.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  turbopack: {
    root: process.cwd(),
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        ],
      },
    ];
  },
};

export default nextConfig;
