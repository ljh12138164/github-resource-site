import { defineConfig } from "nitro";

const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "x-frame-options": "DENY",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
};

export default defineConfig({
  serverDir: "./server",
  preset: "bun",
  compressPublicAssets: {
    gzip: true,
    brotli: true,
  },
  routeRules: {
    "/**": { headers: SECURITY_HEADERS },
    "/": {
      cache: false,
      headers: {
        ...SECURITY_HEADERS,
        "cache-control": "public, max-age=0, s-maxage=300, stale-while-revalidate=3600",
      },
    },
    "/catalog": {
      cache: false,
      headers: {
        ...SECURITY_HEADERS,
        "cache-control": "public, max-age=0, s-maxage=300, stale-while-revalidate=3600",
      },
    },
    "/favicon.svg": {
      headers: {
        ...SECURITY_HEADERS,
        "cache-control": "public, max-age=86400",
      },
    },
    "/manifest.webmanifest": {
      headers: {
        ...SECURITY_HEADERS,
        "cache-control": "public, max-age=86400, s-maxage=86400",
      },
    },
    "/software/**": {
      cache: false,
      headers: {
        ...SECURITY_HEADERS,
        "cache-control": "public, max-age=0, s-maxage=1800, stale-while-revalidate=86400",
      },
    },
    "/api/**": {
      cache: false,
      headers: SECURITY_HEADERS,
    },
  },
});
