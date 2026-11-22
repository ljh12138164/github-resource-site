import { defineConfig } from "nitro";

export default defineConfig({
  serverDir: "./server",
  preset: "bun",
  routeRules: {
    "/": { cache: false },
    "/catalog": { cache: false },
    "/software/**": { cache: false, headers: { "cache-control": "no-store" } },
    "/api/**": { cache: false },
    "/admin": { cache: false },
    "/admin/**": { cache: false },
  },
});
