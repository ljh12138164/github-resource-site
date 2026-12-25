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
  handlers: [
    { route: "/.well-known/mcp/server-card.json", method: "GET", handler: "./server/mcp-server-card.ts" },
    { route: "/.well-known/ard.json", method: "GET", handler: "./server/ai-catalog.ts" },
    { route: "/.well-known/ai-catalog.json", method: "GET", handler: "./server/ai-catalog.ts" },
  ],
  compressPublicAssets: {
    gzip: true,
    brotli: true,
  },
  routeRules: {
    "/**": { headers: SECURITY_HEADERS },
    "/": { cache: false, headers: SECURITY_HEADERS },
    "/catalog": { cache: false, headers: SECURITY_HEADERS },
    "/category/**": { cache: false, headers: SECURITY_HEADERS },
    "/software/**": { cache: false, headers: SECURITY_HEADERS },
    "/collections": { cache: false, headers: SECURITY_HEADERS },
    "/collections/**": { cache: false, headers: SECURITY_HEADERS },
    "/compare": { cache: false, headers: SECURITY_HEADERS },
    "/compare/**": { cache: false, headers: SECURITY_HEADERS },
    "/zh": { cache: false, headers: SECURITY_HEADERS },
    "/zh/**": { cache: false, headers: SECURITY_HEADERS },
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
    "/og/**": {
      cache: false,
      headers: {
        ...SECURITY_HEADERS,
        "cache-control": "public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800",
      },
    },
    "/api/**": {
      cache: false,
      headers: SECURITY_HEADERS,
    },
  },
});
