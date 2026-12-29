import { workerLogger } from "./logger.ts";

const TRANSIENT_SITE_ERROR_RE =
  /timeout|timed out|aborted|fetch failed|ECONNRESET|ETIMEDOUT|ECONNREFUSED|EPIPE|EAI_AGAIN|ENOTFOUND|UND_ERR_|socket|network|terminated|HTTP\s+(?:408|429|5\d\d)\b/i;

/** 判断线上站点 HTTP 状态码是否属于可自动重试的临时网关/限流故障（不包含确定性应用 500 与 507 配额满） */
export function isRetryableSiteStatus(status: number): boolean {
  return (
    status === 408 ||
    status === 429 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    (status >= 520 && status <= 530)
  );
}

/** 判断线上站点 HTTP 状态码是否属于可重试的临时故障（含 Cloudflare 520–530 回源超时/525 握手失败；排除 507 配额已满） */
export function isTransientSiteStatus(status: number): boolean {
  return status === 408 || status === 429 || (status >= 500 && status <= 599 && status !== 507);
}

/** 判断线上站点请求抛出的异常是否属于可重试的瞬时网络/超时/5xx 故障 */
export function isTransientSiteError(error: unknown, httpStatus?: number): boolean {
  if (typeof httpStatus === "number" && isTransientSiteStatus(httpStatus)) {
    return true;
  }
  if (!error) return false;
  if (error instanceof Error) {
    if (error.name === "TimeoutError" || error.name === "AbortError") {
      return true;
    }
    if (TRANSIENT_SITE_ERROR_RE.test(error.message)) {
      return true;
    }
    const cause = (error as { cause?: unknown }).cause;
    if (cause && cause !== error && isTransientSiteError(cause)) {
      return true;
    }
    return false;
  }
  return TRANSIENT_SITE_ERROR_RE.test(String(error));
}

/**
 * 仅对确定性的内容/合规/格式失败持久化写入发现拒绝缓存；
 * 瞬时网络超时、Cloudflare 525 等临时故障不得把 AI 已审核通过的优质软件永久拉黑。
 */
export function shouldPersistDiscoverRejection(error: unknown): boolean {
  return !isTransientSiteError(error);
}

export interface SiteRetryOptions {
  timeoutMs?: number;
  maxAttempts?: number;
  baseDelayMs?: number;
  isStopping?: () => boolean;
  signal?: AbortSignal;
  label?: string;
  onRetry?: (attempt: number, maxAttempts: number, reason: string) => void;
  fetchImpl?: typeof fetch;
}

async function sleepWithCancel(ms: number, isStopping?: () => boolean, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || isStopping?.() || signal?.aborted) return;
  const step = Math.min(250, ms);
  let remaining = ms;
  while (remaining > 0) {
    if (isStopping?.() || signal?.aborted) return;
    await new Promise((resolve) => setTimeout(resolve, Math.min(step, remaining)));
    remaining -= step;
  }
}

function createAttemptSignal(timeoutMs: number, externalSignal?: AbortSignal): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!externalSignal) return timeoutSignal;
  if (typeof AbortSignal.any === "function") {
    return AbortSignal.any([externalSignal, timeoutSignal]);
  }
  return timeoutSignal;
}

/**
 * 带退避重试的线上站点 HTTP 请求（用于应对 Cloudflare 跨洋回源偶发 525 / 握手卡死 / 瞬时断连）。
 * 仅重试幂等读取或本身幂等的 `/api/worker/ingest` 写入；对 4xx（除 408/429）立即返回不重试。
 */
export async function fetchSiteWithRetry(
  url: string | URL,
  init: RequestInit = {},
  options: SiteRetryOptions = {},
): Promise<Response> {
  const timeoutMs = options.timeoutMs ?? 20_000;
  const maxAttempts = Math.max(1, options.maxAttempts ?? 3);
  const baseDelayMs = options.baseDelayMs ?? 1_500;
  const fetchImpl = options.fetchImpl ?? fetch;
  const label = options.label ?? (url instanceof URL ? url.pathname : String(url));

  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (options.isStopping?.() || options.signal?.aborted) {
      throw new Error("请求已中止");
    }
    try {
      const res = await fetchImpl(url, {
        ...init,
        signal: createAttemptSignal(timeoutMs, options.signal),
      });
      if (isRetryableSiteStatus(res.status) && attempt < maxAttempts) {
        const reason = `HTTP ${res.status}`;
        void res.body?.cancel().catch(() => {});
        options.onRetry?.(attempt, maxAttempts, reason);
        if (!options.onRetry) {
          workerLogger.warn("remote-http", `${label} 临时失败 (${reason})，即将重试 (${attempt}/${maxAttempts})`);
        }
        await sleepWithCancel(baseDelayMs * attempt, options.isStopping, options.signal);
        continue;
      }
      return res;
    } catch (error) {
      lastError = error;
      if (options.isStopping?.() || options.signal?.aborted) {
        throw error;
      }
      if (!isTransientSiteError(error) || attempt >= maxAttempts) {
        throw error;
      }
      const reason = error instanceof Error ? error.message : String(error);
      options.onRetry?.(attempt, maxAttempts, reason);
      if (!options.onRetry) {
        workerLogger.warn("remote-http", `${label} 临时异常 (${reason})，即将重试 (${attempt}/${maxAttempts})`);
      }
      await sleepWithCancel(baseDelayMs * attempt, options.isStopping, options.signal);
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError ?? `${label} 请求失败`));
}

/** 带重试的线上 JSON 读取（同时覆盖响应体流式读取中断与 Cloudflare 5xx/超时） */
export async function fetchSiteJsonWithRetry<T>(
  url: string | URL,
  init: RequestInit = {},
  options: SiteRetryOptions = {},
): Promise<T> {
  const maxAttempts = Math.max(1, options.maxAttempts ?? 3);
  const baseDelayMs = options.baseDelayMs ?? 1_500;
  const label = options.label ?? (url instanceof URL ? url.pathname : String(url));

  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetchSiteWithRetry(url, init, {
        ...options,
        maxAttempts: 1,
      });
      if (!res.ok) {
        const err = new Error(`${label} HTTP ${res.status}`);
        void res.body?.cancel().catch(() => {});
        if (isRetryableSiteStatus(res.status) && attempt < maxAttempts) {
          lastError = err;
          options.onRetry?.(attempt, maxAttempts, `HTTP ${res.status}`);
          if (!options.onRetry) {
            workerLogger.warn("remote-http", `${label} 返回 HTTP ${res.status}，即将重试 (${attempt}/${maxAttempts})`);
          }
          await sleepWithCancel(baseDelayMs * attempt, options.isStopping, options.signal);
          continue;
        }
        throw err;
      }
      return (await res.json()) as T;
    } catch (error) {
      lastError = error;
      if (options.isStopping?.() || options.signal?.aborted) {
        throw error;
      }
      if (!isTransientSiteError(error) || attempt >= maxAttempts) {
        throw error;
      }
      const reason = error instanceof Error ? error.message : String(error);
      options.onRetry?.(attempt, maxAttempts, reason);
      if (!options.onRetry) {
        workerLogger.warn("remote-http", `${label} 读取临时失败 (${reason})，即将重试 (${attempt}/${maxAttempts})`);
      }
      await sleepWithCancel(baseDelayMs * attempt, options.isStopping, options.signal);
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError ?? `${label} 读取失败`));
}
