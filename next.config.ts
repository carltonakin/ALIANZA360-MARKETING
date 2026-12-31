import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Keep a local release build independent of the currently running server.
  distDir: process.env.CRM_LOCAL_RELEASE === "1" ? ".next-local" : ".next",
  images: {
    remotePatterns: [
      {
        protocol: "https",
        hostname: "res.cloudinary.com",
        port: "",
        pathname: "/**",
        search: "",
      },
    ],
  },
};

export default nextConfig;
