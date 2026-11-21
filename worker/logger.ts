export type LogLevel = "info" | "warn" | "error";

export interface LogEntry {
  ts: string;
  level: LogLevel;
  stage: string;
  message: string;
  meta?: Record<string, unknown>;
}

let logSink: ((entry: LogEntry) => void) | null = null;

/** 注册内存日志接收器（供本地状态监控页实时展示最近日志） */
export function setLogSink(sink: ((entry: LogEntry) => void) | null): void {
  logSink = sink;
}

/** 将日志统一格式化为带 ISO 时间戳、级别、流水线阶段与可选 JSON 指标的单行文本，便于容器/systemd 采集 */
function emit(level: LogLevel, stage: string, message: string, meta?: Record<string, unknown>): string {
  const ts = new Date().toISOString();
  logSink?.({ ts, level, stage, message, meta });
  const suffix = meta && Object.keys(meta).length > 0 ? ` ${JSON.stringify(meta)}` : "";
  return `[${ts}] [ai-worker/${level}] [${stage}] ${message}${suffix}`;
}

/** Worker 统一日志器，按流水线阶段（lifecycle / discover / packages / readme / langchain / sweep）输出结构化记录 */
export const workerLogger = {
  info(stage: string, message: string, meta?: Record<string, unknown>) {
    console.log(emit("info", stage, message, meta));
  },
  warn(stage: string, message: string, meta?: Record<string, unknown>) {
    console.warn(emit("warn", stage, message, meta));
  },
  error(stage: string, message: string, meta?: Record<string, unknown>) {
    console.error(emit("error", stage, message, meta));
  },
};
