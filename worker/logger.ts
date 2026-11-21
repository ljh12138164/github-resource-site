export type LogLevel = "info" | "warn" | "error";

/** 将日志统一格式化为带 ISO 时间戳、级别、流水线阶段与可选 JSON 指标的单行文本，便于容器/systemd 采集 */
function formatEntry(level: LogLevel, stage: string, message: string, meta?: Record<string, unknown>): string {
  const ts = new Date().toISOString();
  const suffix = meta && Object.keys(meta).length > 0 ? ` ${JSON.stringify(meta)}` : "";
  return `[${ts}] [ai-worker/${level}] [${stage}] ${message}${suffix}`;
}

/** Worker 统一日志器，按流水线阶段（lifecycle / discover / packages / readme / langchain / sweep）输出结构化记录 */
export const workerLogger = {
  info(stage: string, message: string, meta?: Record<string, unknown>) {
    console.log(formatEntry("info", stage, message, meta));
  },
  warn(stage: string, message: string, meta?: Record<string, unknown>) {
    console.warn(formatEntry("warn", stage, message, meta));
  },
  error(stage: string, message: string, meta?: Record<string, unknown>) {
    console.error(formatEntry("error", stage, message, meta));
  },
};
