import { defineConfig } from "vite";
import type { Plugin } from "vite";
import { nitro } from "nitro/vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { isLocalNodeIncoming } from "./server/local-only.ts";

function localAdminGuardPlugin(): Plugin {
  return {
    name: "local-admin-guard",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = req.url?.split("?")[0] ?? "/";
        if ((path === "/admin" || path.startsWith("/admin/")) && !isLocalNodeIncoming(req.headers, req.socket.remoteAddress)) {
          res.statusCode = 404;
          res.setHeader("content-type", "text/plain; charset=utf-8");
          res.end("页面不存在");
          return;
        }
        next();
      });
    },
  };
}

export default defineConfig({
  plugins: [localAdminGuardPlugin(), nitro(), tailwindcss(), react()],
});
