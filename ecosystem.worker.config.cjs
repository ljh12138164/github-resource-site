/**
 * Mac 本地 ai-worker PM2 守护配置（运行采集/AI 总结/百度网盘/123云盘、定时 baidu:check 子进程与本地状态页，不启动 Web SSR）
 * 启动前需已执行 `pnpm build` 生成 `.output/worker/index.mjs` 并在同目录配置 `.env`。
 */
module.exports = {
  apps: [
    {
      name: "openpick-worker",
      script: ".output/worker/index.mjs",
      interpreter: "bun",
      interpreter_args: "--env-file=.env",
      exec_mode: "fork",
      instances: 1,
      autorestart: true,
      // 78 表示网盘分享链接创建/鉴权失败等致命配置异常，PM2 收到后直接停止任务、不再循环重启
      stop_exit_codes: [78],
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
