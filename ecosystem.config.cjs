const fs = require("node:fs");
const path = require("node:path");

const dockerEntry = path.resolve(__dirname, ".output/server/index.mjs");
const monorepoEntry = path.resolve(__dirname, "apps/web/.output/server/index.mjs");
const r2InventoryScript = path.resolve(__dirname, "scripts/cleanup-r2-media.js");
const webServerScript = fs.existsSync(dockerEntry)
  ? ".output/server/index.mjs"
  : fs.existsSync(monorepoEntry)
    ? "apps/web/.output/server/index.mjs"
    : ".output/server/index.mjs";

/**
 * 生产环境 PM2 守护进程配置（统一使用 Bun 运行前端 SSR + Nitro 服务端）
 * - Docker 运行镜像中构建产物位于 `.output/server/index.mjs`
 * - 本地 Turborepo 单仓库中 `pnpm build` 产物位于 `apps/web/.output/server/index.mjs`
 * ai-worker 由本地桌面端（apps/worker-desktop）或 GitHub Actions 独立触发，不跟随 Web 容器常驻启动。
 */
module.exports = {
  apps: [
    {
      name: "openpick-web",
      script: webServerScript,
      interpreter: "bun",
      exec_mode: "fork",
      instances: 1,
      autorestart: true,
      max_memory_restart: "512M",
      kill_timeout: 5000,
      env: {
        NODE_ENV: "production",
        HOST: "0.0.0.0",
        PORT: "3000",
      },
    },
    ...(fs.existsSync(r2InventoryScript) && process.env.R2_BUCKET ? [{
      name: "openpick-r2-inventory",
      script: r2InventoryScript,
      interpreter: "bun",
      args: "--summary-only",
      exec_mode: "fork",
      instances: 1,
      autorestart: false,
    }] : []),
  ],
};
