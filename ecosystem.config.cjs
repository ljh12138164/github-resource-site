/**
 * 生产环境 PM2 守护进程配置（统一使用 Bun 运行前端 SSR + Nitro 服务端）
 * ai-worker 由本地或 GitHub Actions 独立触发，不跟随 Web 容器常驻启动。
 */
module.exports = {
  apps: [
    {
      name: "openpick-web",
      script: ".output/server/index.mjs",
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
  ],
};
