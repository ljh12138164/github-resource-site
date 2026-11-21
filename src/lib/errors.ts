export async function responseError(response: Response) {
  try {
    const data: unknown = await response.json();
    if (data && typeof data === "object" && "error" in data && typeof data.error === "string") return data.error;
  } catch { /* The server may be unavailable before it can return JSON. */ }
  return `请求失败（${response.status}），请稍后重试。`;
}
