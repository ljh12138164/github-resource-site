import { createElement as h, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  CloudUpload,
  Compass,
  Database,
  FileText,
  Loader2,
  Package,
  Sparkles,
  Terminal,
  XCircle,
} from "lucide-react";
import type { QueueItem, QueueItemStatus, QueueName, WorkerPhase, WorkerStatusSnapshot } from "./status.ts";

const PHASE_META: Record<WorkerPhase, { label: string; tone: string }> = {
  starting: { label: "启动中", tone: "run" },
  discover: { label: "自动发现", tone: "run" },
  packages: { label: "同步安装包", tone: "run" },
  readme: { label: "拉取 README", tone: "run" },
  summarize: { label: "AI 总结打标", tone: "run" },
  baidu: { label: "百度网盘上传", tone: "run" },
  pan123: { label: "123云盘上传", tone: "run" },
  sleeping: { label: "休眠待命", tone: "ok" },
  stopping: { label: "正在优雅退出", tone: "warn" },
  stopped: { label: "已停止", tone: "mut" },
};

const QUEUE_META: Array<{ key: QueueName; title: string; icon: typeof Package }> = [
  { key: "discover", title: "自动发现", icon: Compass },
  { key: "packages", title: "安装包同步", icon: Package },
  { key: "readmes", title: "README 补拉", icon: FileText },
  { key: "summarize", title: "AI 总结打标", icon: Sparkles },
  { key: "baidu", title: "百度网盘上传", icon: CloudUpload },
  { key: "pan123", title: "123云盘上传", icon: CloudUpload },
];

const STATUS_LABEL: Record<QueueItemStatus, string> = {
  pending: "待处理",
  running: "进行中",
  done: "已完成",
  skipped: "已跳过",
  failed: "失败",
};

function formatDuration(sec: number): string {
  const hPart = Math.floor(sec / 3600);
  const mPart = Math.floor((sec % 3600) / 60);
  const sPart = sec % 60;
  return `${hPart ? `${hPart}h ` : ""}${mPart ? `${mPart}m ` : ""}${sPart}s`;
}

function StatusIcon({ status }: { status: QueueItemStatus }) {
  const props = { size: 13, strokeWidth: 2 };
  if (status === "done") return h(CheckCircle2, props);
  if (status === "running") return h(Loader2, { ...props, className: "spin" });
  if (status === "failed") return h(XCircle, props);
  return h(Clock, props);
}

function QueueCard({
  title,
  icon,
  items,
}: {
  title: string;
  icon: typeof Package;
  items: QueueItem[];
}) {
  const runningCount = items.filter((i) => i.status === "running").length;
  const doneCount = items.filter((i) => i.status === "done").length;

  return h(
    "section",
    { className: "card" },
    h(
      "div",
      { className: "card-head" },
      h("span", { className: "card-title" }, h(icon, { size: 14, strokeWidth: 2 }), title),
      h(
        "span",
        { className: "count" },
        runningCount > 0 ? `${doneCount}/${items.length} · 进行中` : `${doneCount}/${items.length}`,
      ),
    ),
    items.length === 0
      ? h("div", { className: "empty" }, "本轮队列为空")
      : h(
          "ul",
          { className: "qlist" },
          ...items.map((item) =>
            h(
              "li",
              { key: item.slug, className: `qitem ${item.status}` },
              h(
                "div",
                { className: "qleft" },
                h("div", { className: "qslug" }, item.slug),
                item.detail ? h("div", { className: "qdetail", title: item.detail }, item.detail) : null,
              ),
              h(
                "span",
                { className: `st ${item.status}` },
                h(StatusIcon, { status: item.status }),
                STATUS_LABEL[item.status],
              ),
            ),
          ),
        ),
  );
}

function WorkerDashboardBody({ snapshot }: { snapshot: WorkerStatusSnapshot }) {
  const phaseInfo = PHASE_META[snapshot.phase] ?? { label: snapshot.phase, tone: "run" };
  const nextSec = snapshot.nextSweepAt
    ? Math.max(0, Math.ceil((Date.parse(snapshot.nextSweepAt) - Date.now()) / 1000))
    : null;
  const m = snapshot.lastMetrics;

  const metaParts: ReactNode[] = [
    h("span", { key: "pid" }, `PID ${snapshot.pid}`),
    h("span", { key: "sweep" }, `第 ${snapshot.sweepCount} 轮巡检`),
    h("span", { key: "up" }, `已运行 ${formatDuration(snapshot.uptimeSec)}`),
  ];
  if (snapshot.siteUrl) {
    metaParts.push(
      h("a", { key: "site", href: snapshot.siteUrl, target: "_blank", rel: "noreferrer", className: "link" }, snapshot.siteUrl),
    );
  }
  if (snapshot.llmUrl) {
    metaParts.push(h("span", { key: "llm" }, `LLM ${snapshot.llmUrl}`));
  }
  if (nextSec !== null) {
    metaParts.push(h("span", { key: "next", className: "ok-text" }, `下轮倒计时 ${nextSec}s`));
  }

  return h(
    "div",
    { className: "stack" },
    h(
      "header",
      { className: "head" },
      h(
        "div",
        { className: "brand" },
        h(Activity, { size: 18, strokeWidth: 2 }),
        h("span", null, "OpenPick ai-worker"),
        h("span", { className: `pill ${phaseInfo.tone}` }, phaseInfo.label),
        snapshot.consecutiveFailures > 0
          ? h(
              "span",
              { className: "pill err" },
              h(AlertTriangle, { size: 12 }),
              `连续异常 ${snapshot.consecutiveFailures}`,
            )
          : null,
      ),
      h("div", { className: "meta" }, ...metaParts),
    ),
    h(
      "section",
      { className: "card spotlight" },
      h(
        "div",
        { className: "card-head" },
        h("span", { className: "card-title" }, h(Loader2, { size: 14, className: snapshot.currentTask ? "spin" : "" }), "当前正在执行的任务"),
        m
          ? h(
              "span",
              { className: "count" },
              `上轮统计：发现 ${m.discovered} · 包 ${m.packagesSynced} · README ${m.readmesSynced} · AI ${m.summarized} · 百度 ${m.baiduSynced} · 123盘 ${m.pan123Synced}（${Math.round(m.durationMs / 1000)}s）`,
            )
          : null,
      ),
      snapshot.currentTask
        ? h(
            "div",
            { className: "now" },
            h("span", { className: "pill run" }, snapshot.currentTask.stage),
            h("strong", { className: "now-slug" }, snapshot.currentTask.slug),
            h("span", { className: "now-detail" }, snapshot.currentTask.detail),
            h("span", { className: "now-time" }, `已耗时 ${(snapshot.currentTask.elapsedMs / 1000).toFixed(1)}s`),
          )
        : h(
            "div",
            { className: "empty" },
            snapshot.phase === "sleeping"
              ? `本轮任务已完成，正在休眠等待下一轮（${nextSec ?? 0}s 后继续）`
              : "当前暂无执行中的子任务",
          ),
    ),
    h(
      "div",
      { className: "grid" },
      ...QUEUE_META.map((q) =>
        h(QueueCard, { key: q.key, title: q.title, icon: q.icon, items: snapshot.queues[q.key] }),
      ),
    ),
    snapshot.history.dbPath
      ? h(
          "section",
          { className: "card" },
          h(
            "div",
            { className: "card-head" },
            h("span", { className: "card-title" }, h(Database, { size: 14 }), "SQLite 任务执行记录"),
            h("span", { className: "count", title: snapshot.history.dbPath }, snapshot.history.dbPath),
          ),
          snapshot.history.recentTasks.length === 0
            ? h("div", { className: "empty" }, "暂无已持久化的历史任务记录")
            : h(
                "div",
                { className: "hist-wrap" },
                h(
                  "table",
                  { className: "hist-table" },
                  h(
                    "thead",
                    null,
                    h(
                      "tr",
                      null,
                      h("th", null, "轮次"),
                      h("th", null, "阶段"),
                      h("th", null, "软件"),
                      h("th", null, "状态"),
                      h("th", null, "耗时"),
                      h("th", null, "详情"),
                    ),
                  ),
                  h(
                    "tbody",
                    null,
                    ...snapshot.history.recentTasks.slice(0, 20).map((row) =>
                      h(
                        "tr",
                        { key: row.id },
                        h("td", null, `#${row.sweepId}`),
                        h("td", null, row.stage),
                        h("td", { className: "hist-slug" }, row.slug),
                        h("td", { className: `st ${row.status}` }, STATUS_LABEL[row.status as QueueItemStatus] ?? row.status),
                        h(
                          "td",
                          null,
                          `${((row.status === "running" ? Math.max(row.durationMs, Date.now() - Date.parse(row.startedAt)) : row.durationMs) / 1000).toFixed(1)}s`,
                        ),
                        h("td", { className: "hist-detail", title: row.detail }, row.detail || "-"),
                      ),
                    ),
                  ),
                ),
              ),
        )
      : null,
    h(
      "section",
      { className: "card" },
      h(
        "div",
        { className: "card-head" },
        h("span", { className: "card-title" }, h(Terminal, { size: 14 }), "实时日志（最近 120 条）"),
        h("span", { className: "count" }, `${snapshot.recentLogs.length} 条`),
      ),
      h(
        "div",
        { className: "logs", id: "log-box" },
        snapshot.recentLogs.length === 0
          ? h("div", { className: "empty" }, "暂无日志")
          : snapshot.recentLogs
              .slice()
              .reverse()
              .map((entry, idx) => {
                const suffix =
                  entry.meta && Object.keys(entry.meta).length > 0 ? ` ${JSON.stringify(entry.meta)}` : "";
                return h(
                  "div",
                  { key: `${entry.ts}-${idx}`, className: `log ${entry.level}` },
                  `[${entry.ts.slice(11, 19)}] [${entry.stage}] ${entry.message}${suffix}`,
                );
              }),
      ),
    ),
  );
}

/** 使用 React `renderToStaticMarkup` 渲染实时状态片段，供页面每 2 秒局部刷新 */
export function renderWorkerStatusFragment(snapshot: WorkerStatusSnapshot): string {
  return renderToStaticMarkup(h(WorkerDashboardBody, { snapshot }));
}

const STYLES = `
:root { color-scheme: dark; --bg:#0b0e14; --card:#131922; --sub:#0e131b; --bd:#242e3d; --fg:#e6edf3; --mut:#8b949e; --ok:#3fb950; --run:#58a6ff; --warn:#d29922; --err:#f85149; }
* { box-sizing:border-box; }
body { margin:0; padding:20px; background:var(--bg); color:var(--fg); font:13px/1.5 ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace; }
.wrap { max-width:1240px; margin:0 auto; }
.toolbar { display:flex; justify-content:flex-end; align-items:center; gap:10px; margin-bottom:12px; color:var(--mut); font-size:12px; }
button { background:#1c2432; color:var(--fg); border:1px solid var(--bd); border-radius:6px; padding:5px 10px; cursor:pointer; font:inherit; }
button:hover { border-color:var(--run); }
.stack { display:grid; gap:14px; }
.head { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:12px; padding:14px 16px; background:var(--card); border:1px solid var(--bd); border-radius:10px; }
.brand { display:flex; align-items:center; gap:10px; font-size:15px; font-weight:700; }
.meta { display:flex; flex-wrap:wrap; gap:12px; color:var(--mut); font-size:12px; }
.link { color:var(--run); text-decoration:none; }
.link:hover { text-decoration:underline; }
.ok-text { color:var(--ok); }
.pill { display:inline-flex; align-items:center; gap:4px; padding:2px 9px; border-radius:999px; font-size:11px; font-weight:600; border:1px solid var(--bd); }
.pill.run { color:var(--run); border-color:rgba(88,166,255,.45); background:rgba(88,166,255,.08); }
.pill.ok { color:var(--ok); border-color:rgba(63,185,80,.45); background:rgba(63,185,80,.08); }
.pill.warn { color:var(--warn); border-color:rgba(210,153,34,.45); background:rgba(210,153,34,.08); }
.pill.err { color:var(--err); border-color:rgba(248,81,73,.45); background:rgba(248,81,73,.08); }
.pill.mut { color:var(--mut); }
.card { background:var(--card); border:1px solid var(--bd); border-radius:10px; padding:14px 16px; }
.spotlight { border-color:rgba(88,166,255,.35); }
.card-head { display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:8px; margin-bottom:10px; }
.card-title { display:inline-flex; align-items:center; gap:6px; font-size:12px; font-weight:700; color:var(--mut); text-transform:uppercase; letter-spacing:.04em; }
.count { font-size:11px; color:var(--mut); }
.now { display:flex; flex-wrap:wrap; align-items:center; gap:10px; font-size:13px; }
.now-slug { font-size:14px; color:#fff; }
.now-detail { color:var(--fg); }
.now-time { color:var(--run); margin-left:auto; }
.grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(220px,1fr)); gap:12px; }
.qlist { list-style:none; margin:0; padding:0; display:grid; gap:6px; max-height:260px; overflow:auto; }
.qitem { display:flex; justify-content:space-between; align-items:flex-start; gap:8px; padding:7px 9px; background:var(--sub); border:1px solid #1d2532; border-radius:7px; }
.qitem.running { border-color:rgba(88,166,255,.5); }
.qleft { min-width:0; }
.qslug { font-weight:600; color:var(--fg); word-break:break-all; }
.qdetail { font-size:11px; color:var(--mut); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; max-width:155px; margin-top:2px; }
.st { display:inline-flex; align-items:center; gap:4px; font-size:11px; font-weight:600; flex-shrink:0; }
.st.pending { color:var(--mut); }
.st.running { color:var(--run); }
.st.done { color:var(--ok); }
.st.skipped { color:var(--mut); opacity:.7; }
.st.failed { color:var(--err); }
.empty { color:var(--mut); font-size:12px; padding:4px 0; }
.hist-wrap { max-height:240px; overflow:auto; }
.hist-table { width:100%; border-collapse:collapse; font-size:12px; }
.hist-table th,.hist-table td { text-align:left; padding:5px 8px; border-bottom:1px solid #1d2532; }
.hist-table th { color:var(--mut); font-weight:600; position:sticky; top:0; background:var(--card); }
.hist-slug { font-weight:600; color:var(--fg); }
.hist-detail { color:var(--mut); max-width:360px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.logs { background:#080b10; border:1px solid #1d2532; border-radius:7px; padding:10px; max-height:340px; overflow:auto; font-size:12px; }
.log { white-space:pre-wrap; word-break:break-all; padding:3px 0; border-bottom:1px solid #121822; }
.log.warn { color:var(--warn); }
.log.error { color:var(--err); }
@keyframes spin { to { transform:rotate(360deg); } }
.spin { animation:spin 1.1s linear infinite; }
`;

/** 渲染完整本地监控页 HTML（首屏由 React 服务端直出，前端每 2 秒拉取 /fragment 局部更新） */
export function renderWorkerStatusPage(snapshot: WorkerStatusSnapshot): string {
  const bodyHtml = renderWorkerStatusFragment(snapshot);
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>OpenPick ai-worker 实时状态</title>
<style>${STYLES}</style>
</head>
<body>
<div class="wrap">
  <div class="toolbar">
    <span id="sync-state">每 2 秒自动刷新 · JSON 接口：<a class="link" href="/api/status" target="_blank">/api/status</a></span>
    <button id="refresh-btn" type="button">立即刷新</button>
    <button id="toggle-btn" type="button">暂停刷新</button>
  </div>
  <main id="app">${bodyHtml}</main>
</div>
<script>
let paused = false;
const appEl = document.getElementById("app");
const stateEl = document.getElementById("sync-state");
const toggleBtn = document.getElementById("toggle-btn");
const refreshBtn = document.getElementById("refresh-btn");
async function pull() {
  if (paused) return;
  try {
    const prevLog = document.getElementById("log-box");
    const prevTop = prevLog ? prevLog.scrollTop : 0;
    const res = await fetch("/fragment", { cache: "no-store" });
    if (!res.ok) throw new Error("HTTP " + res.status);
    appEl.innerHTML = await res.text();
    const nextLog = document.getElementById("log-box");
    if (nextLog) nextLog.scrollTop = prevTop;
  } catch (err) {
    stateEl.textContent = "连接已断开，等待重试...";
  }
}
toggleBtn.onclick = () => {
  paused = !paused;
  toggleBtn.textContent = paused ? "恢复刷新" : "暂停刷新";
};
refreshBtn.onclick = () => {
  const prev = paused;
  paused = false;
  pull().finally(() => { paused = prev; });
};
setInterval(pull, 2000);
</script>
</body>
</html>`;
}
