// Mac 本地 PM2 备用守护配置
module.exports = {
  apps: [
    {
      name: "openpick-worker",
      script: "packages/worker-core/src/index.ts",
      interpreter: "bun",
      interpreter_args: "--env-file=.env",
      exec_mode: "fork",
      instances: 1,
      autorestart: true,
      // 2 GiB
      max_memory_restart: "2G",
      kill_timeout: 15000,
      restart_delay: 5000,
      env: {
        NODE_ENV: "production",
      },
    },
  ],
};
