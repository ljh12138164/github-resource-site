/**
 * Mac 本地 PM2 备用守护配置（推荐优先使用 `apps/worker-desktop` Electron 桌面应用，内置控制台且免开 3810 端口）：
 * 1. openpick-worker：采集 / 版本更新 / AI 总结 / 百度网盘 / 123云盘 / 定时 baidu:check 与本地状态页
 * 2. openpick-xunlei：独立迅雷持久化 Chrome 全自动同步进程（失败以退出码 78 单独停止，绝不影响 openpick-worker）
 */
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
    {
      name: "openpick-xunlei",
      script: "scripts/xunlei-browser-sync.ts",
      args: "--all --publish --daemon --interval-ms=1800000",
      interpreter: "bun",
      interpreter_args: "--env-file=.env",
      exec_mode: "fork",
      instances: 1,
      autorestart: true,
      // 迅雷登录过期、安全验证或转存/上传/分享失败时以 78 退出：PM2 仅停止迅雷进程，主 Worker 不受影响
      stop_exit_codes: [78],
      max_memory_restart: "1G",
      kill_timeout: 15000,
      restart_delay: 10000,
      env: {
        NODE_ENV: "production",
      },
    },
  ],
};
