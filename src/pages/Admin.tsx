import { useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import type { InferResponseType } from "hono/client";
import { ArrowUpRight } from "lucide-react";
import { Link } from "react-router-dom";
import { PRESET_TAGS, softwareInput, type SoftwarePackage } from "../../shared/software.ts";
import { Badge } from "../components/ui/badge.tsx";
import { Button } from "../components/ui/button.tsx";
import { Card } from "../components/ui/card.tsx";
import { Input, Textarea } from "../components/ui/input.tsx";
import { api } from "../lib/api.ts";
import { responseError } from "../lib/errors.ts";

type AdminData = InferResponseType<typeof api.api.admin.software.$get, 200>;
type Item = AdminData["items"][number];

const fields = [
  { name: "slug", label: "标识 slug（小写英文与连字符）", value: "", type: "text", wide: false, placeholder: "例如 localsend" },
  { name: "name", label: "软件名称", value: "", type: "text", wide: false, placeholder: "例如 LocalSend" },
  { name: "category", label: "分类", value: "办公效率", type: "text", wide: false, placeholder: "例如 文件传输" },
  { name: "platform", label: "支持平台", value: "Windows", type: "text", wide: false, placeholder: "例如 Windows / macOS" },
  { name: "version", label: "版本", value: "", type: "text", wide: false, placeholder: "例如 v1.18.2" },
  { name: "license", label: "许可证", value: "", type: "text", wide: false, placeholder: "例如 MIT" },
  { name: "stars", label: "GitHub Stars", value: "0", type: "number", wide: false, placeholder: "例如 55000" },
  { name: "summary", label: "一句话简介", value: "", type: "text", wide: true, placeholder: "说明核心用途" },
  { name: "repositoryUrl", label: "GitHub 仓库地址", value: "", type: "url", wide: true, placeholder: "https://github.com/owner/repo" },
  { name: "officialUrl", label: "官方发布页或下载地址", value: "", type: "url", wide: true, placeholder: "https://github.com/owner/repo/releases" },
  { name: "previewImageUrl", label: "软件快照图地址（可留空自动提取）", value: "", type: "url", wide: true, placeholder: "https://raw.githubusercontent.com/..." },
  { name: "baiduUrl", label: "备用网盘地址（可留空）", value: "", type: "url", wide: true, placeholder: "https://..." },
  { name: "pan123Url", label: "123云盘地址（可留空）", value: "", type: "url", wide: true, placeholder: "https://www.123pan.com/s/..." },
  { name: "sha256", label: "主包 SHA-256 校验值（可留空）", value: "", type: "text", wide: true, placeholder: "64 位十六进制哈希" },
] as const;

export default function Admin() {
  const [token, setToken] = useState("");
  const [showToken, setShowToken] = useState(false);
  const [connected, setConnected] = useState(false);
  const [items, setItems] = useState<Item[]>([]);
  const [packages, setPackages] = useState<SoftwarePackage[]>([]);
  const [backfillText, setBackfillText] = useState("");
  const [filterText, setFilterText] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "published" | "draft">("all");
  const [editing, setEditing] = useState<Item | null>(null);
  const [revision, setRevision] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const tokenInputRef = useRef<HTMLInputElement>(null);
  const editorSectionRef = useRef<HTMLElement>(null);

  const headers = { Authorization: `Bearer ${token}` };

  const visibleItems = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    return items.filter((item) => {
      if (statusFilter === "published" && !item.published) return false;
      if (statusFilter === "draft" && item.published) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.slug.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q)
      );
    });
  }, [items, filterText, statusFilter]);

  const editingPackages = useMemo(
    () => (editing ? packages.filter((p) => p.softwareId === editing.id) : []),
    [packages, editing],
  );

  async function load() {
    const response = await api.api.admin.software.$get({}, { headers });
    if (!response.ok) throw new Error(await responseError(response));
    const data = await response.json();
    setItems(data.items);
    setPackages((data.packages ?? []) as SoftwarePackage[]);
    setConnected(true);
  }

  async function connect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await load();
    } catch (reason) {
      setConnected(false);
      setError(reason instanceof Error ? reason.message : "验证失败，请重试。");
      window.setTimeout(() => {
        tokenInputRef.current?.focus();
        tokenInputRef.current?.select();
      }, 0);
    } finally {
      setBusy(false);
    }
  }

  function confirmDiscardIfDirty(): boolean {
    if (!dirty) return true;
    return window.confirm("当前表单还有未保存的修改，确定放弃吗？");
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setMessage("");
    const form = new FormData(event.currentTarget);
    const values = Object.fromEntries(fields.map((field) => [field.name, String(form.get(field.name) ?? "")]));
    const rawTags = String(form.get("tags") ?? "")
      .split(/[,，、\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const parsed = softwareInput.safeParse({
      ...values,
      tags: Array.from(new Set(rawTags)).slice(0, 8),
      description: form.get("description"),
      readme: form.get("readme") ?? "",
      aiSummary: form.get("aiSummary") ?? "",
      baiduBlocked: form.get("baiduBlocked") === "on",
      published: form.get("published") === "on",
    });
    if (!parsed.success) {
      setError(parsed.error.issues.map((issue) => `${issue.path.join(".")}：${issue.message}`).join("；"));
      return;
    }
    setBusy(true);
    try {
      const response = editing
        ? await api.api.admin.software[":id"].$put({ param: { id: String(editing.id) }, json: parsed.data }, { headers })
        : await api.api.admin.software.$post({ json: parsed.data }, { headers });
      if (!response.ok) throw new Error(await responseError(response));
      await load();
      setEditing(null);
      setDirty(false);
      setRevision((value) => value + 1);
      setMessage(editing ? "已保存修改。" : "已添加新软件。");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "保存失败，请重试。");
    } finally {
      setBusy(false);
    }
  }

  async function runAdminItemAction(kind: "sync-readme" | "sync-packages" | "sync-meta" | "summarize") {
    if (!editing) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const response =
        kind === "sync-readme"
          ? await api.api.admin.software[":id"]["sync-readme"].$post({ param: { id: String(editing.id) } }, { headers })
          : kind === "sync-packages"
            ? await api.api.admin.software[":id"]["sync-packages"].$post({ param: { id: String(editing.id) } }, { headers })
            : kind === "sync-meta"
              ? await api.api.admin.software[":id"]["sync-meta"].$post({ param: { id: String(editing.id) } }, { headers })
              : await api.api.admin.software[":id"].summarize.$post({ param: { id: String(editing.id) } }, { headers });
      if (!response.ok) throw new Error(await responseError(response));
      const payload = await response.json();
      await load();
      setEditing(payload.item);
      setDirty(false);
      setRevision((v) => v + 1);
      setMessage(
        kind === "sync-readme"
          ? "已从 GitHub 拉取最新 README。"
          : kind === "sync-packages"
            ? "已同步 GitHub Release 多平台安装包与 SHA-256。"
            : kind === "sync-meta"
              ? "已同步 GitHub Star 数、最近活跃时间与界面快照。"
              : "已用本地模型生成 AI 概要。",
      );
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "操作失败，请重试。");
    } finally {
      setBusy(false);
    }
  }

  async function handleBackfillBaidu() {
    if (!editing || !backfillText.trim()) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const response = await api.api.admin.software[":id"]["backfill-baidu"].$post(
        {
          param: { id: String(editing.id) },
          json: { text: backfillText.trim() },
        },
        { headers },
      );
      if (!response.ok) throw new Error(await responseError(response));
      const payload = await response.json();
      await load();
      setEditing(payload.item);
      setBackfillText("");
      setDirty(false);
      setRevision((v) => v + 1);
      setMessage(`已自动解析并回填 ${payload.boundCount} 条备用网盘分享链接。`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "网盘链接回填失败");
    } finally {
      setBusy(false);
    }
  }

  async function togglePublish(item: Item) {
    setError("");
    setMessage("");
    setBusy(true);
    try {
      const {
        id: _id,
        clickCount: _clicks,
        updatedAt: _updatedAt,
        pushedAt: _pushedAt,
        readmeUpdatedAt: _rAt,
        aiSummaryUpdatedAt: _aAt,
        aiSummaryModel: _m,
        ...rest
      } = item;
      const response = await api.api.admin.software[":id"].$put(
        { param: { id: String(item.id) }, json: { ...rest, published: !item.published } },
        { headers },
      );
      if (!response.ok) throw new Error(await responseError(response));
      await load();
      if (editing?.id === item.id) {
        setEditing({ ...item, published: !item.published });
        setRevision((v) => v + 1);
        setDirty(false);
      }
      setMessage(!item.published ? `${item.name} 已发布。` : `${item.name} 已下架。`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "状态更新失败，请重试。");
    } finally {
      setBusy(false);
    }
  }

  function startCreate() {
    if (!confirmDiscardIfDirty()) return;
    setEditing(null);
    setDirty(false);
    setRevision((value) => value + 1);
    setError("");
    setMessage("");
    editorSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function startEdit(item: Item) {
    if (editing?.id !== item.id && !confirmDiscardIfDirty()) return;
    setEditing(item);
    setDirty(false);
    setRevision((value) => value + 1);
    setError("");
    setMessage("");
    editorSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  return (
    <div className="bg-paper">
      <div className="max-w-[1120px] mx-auto px-6 max-[720px]:px-4">
        <section className="flex flex-wrap items-center justify-between gap-4 border-b border-ink-faint py-6" aria-labelledby="admin-heading">
          <div>
            <h1 id="admin-heading" className="detail-title m-0 font-bold text-ink">
              目录维护
            </h1>
            <p className="mt-1.5 mb-0 text-[15px] text-ink-muted">
              同步多端安装包、README、网盘分享链接与 AI 概要。
            </p>
          </div>
          {connected && (
            <div className="flex flex-wrap items-center gap-3">
              <span className="pr-2 font-mono tabular-nums text-[15px] font-semibold">共 {items.length} 条</span>
              <Button type="button" variant="secondary" size="sm" onClick={startCreate}>
                新增软件
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  if (!confirmDiscardIfDirty()) return;
                  setToken("");
                  setConnected(false);
                  setItems([]);
                  setPackages([]);
                  setEditing(null);
                  setDirty(false);
                  setError("");
                  setMessage("");
                }}
              >
                退出
              </Button>
            </div>
          )}
        </section>

        {error && (
          <div className="mt-3 px-4 py-3 rounded-xl border border-signal bg-signal-bg text-ink text-sm font-semibold" role="alert">
            {error}
          </div>
        )}
        {message && (
          <div className="mt-3 px-4 py-3 rounded-xl border border-verified bg-verified-bg text-verified-text text-sm font-semibold" role="status">
            {message}
          </div>
        )}

        {!connected ? (
          <section className="py-10 max-[720px]:py-6">
            <Card className="max-w-[460px] p-6 max-[720px]:p-4">
              <form className="flex flex-col gap-4" onSubmit={connect}>
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="token" className="text-sm font-semibold text-ink">
                    管理口令
                  </label>
                  <div className="flex items-stretch gap-2">
                    <Input
                      id="token"
                      ref={tokenInputRef}
                      className="flex-1"
                      type={showToken ? "text" : "password"}
                      autoComplete="off"
                      required
                      aria-invalid={Boolean(error)}
                      placeholder="输入管理口令…"
                      value={token}
                      onChange={(event) => {
                        setToken(event.target.value);
                        if (error) setError("");
                      }}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => setShowToken((prev) => !prev)}
                      className="shrink-0"
                    >
                      {showToken ? "隐藏" : "显示"}
                    </Button>
                  </div>
                </div>
                <p className="m-0 text-sm leading-[1.6] text-ink-muted">
                  口令只留在当前页面内存中，刷新或关闭页面即失效。
                </p>
                <div className="pt-1">
                  <Button type="submit" size="lg" disabled={busy}>
                    {busy ? "验证中…" : "登录"}
                  </Button>
                </div>
              </form>
            </Card>
          </section>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-[minmax(320px,38%)_minmax(0,1fr)] border-b border-ink-faint min-h-[540px]">
            <section
              className="lg:border-r lg:border-b-0 border-b border-ink-faint"
              aria-label="已录入软件列表"
            >
              <div className="flex flex-col gap-3 py-4 pr-4 max-lg:pr-0 border-b border-ink-faint">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h2 className="m-0 text-sm font-bold tracking-[0.06em] text-ink-muted">目录列表</h2>
                  <span className="text-xs text-ink-muted">点击一条记录修改或同步</span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Input
                    type="search"
                    value={filterText}
                    onChange={(e) => setFilterText(e.target.value)}
                    placeholder="筛选名称或 slug…"
                    className="flex-1 min-w-[140px] h-9 text-sm"
                    aria-label="筛选后台列表"
                  />
                  <div className="flex items-center gap-1">
                    {(
                      [
                        ["all", "全部"],
                        ["published", "已发布"],
                        ["draft", "草稿"],
                      ] as const
                    ).map(([key, label]) => (
                      <Button
                        key={key}
                        type="button"
                        variant={statusFilter === key ? "default" : "outline"}
                        size="xs"
                        onClick={() => setStatusFilter(key)}
                      >
                        {label}
                      </Button>
                    ))}
                  </div>
                </div>
              </div>
              <div className="flex flex-col divide-y divide-ink-faint">
                {visibleItems.map((item) => {
                  const active = editing?.id === item.id;
                  const pkgCount = packages.filter((p) => p.softwareId === item.id).length;
                  return (
                    <div
                      key={item.id}
                      className={`flex flex-wrap items-center justify-between gap-3 py-4 pr-4 max-lg:pr-0 transition-colors hover:bg-paper-dim ${
                        active ? "bg-paper-dim outline-[1.5px] outline-signal -outline-offset-[1.5px] pl-3 rounded-xl" : ""
                      }`}
                    >
                      <div className="min-w-0 flex flex-col gap-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-base font-bold">{item.name}</span>
                          <Badge variant={item.published ? "verified" : "default"}>
                            {item.published ? "已发布" : "草稿"}
                          </Badge>
                        </div>
                        <div className="flex flex-wrap gap-x-3 gap-y-1 font-mono text-xs text-ink-muted">
                          <span>{item.slug}</span>
                          <span>{item.version}</span>
                          <span>{pkgCount} 个包</span>
                          <span>{item.aiSummary ? "已 AI 总结" : "待 AI 总结"}</span>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          disabled={busy}
                          onClick={() => void togglePublish(item)}
                        >
                          {item.published ? "下架" : "发布"}
                        </Button>
                        <Button
                          type="button"
                          variant="secondary"
                          size="xs"
                          onClick={() => startEdit(item)}
                        >
                          编辑
                        </Button>
                      </div>
                    </div>
                  );
                })}
                {visibleItems.length === 0 && (
                  <div className="py-8 text-sm text-ink-muted">没有匹配的记录。</div>
                )}
              </div>
            </section>

            <section ref={editorSectionRef} className="lg:pl-6 py-4" aria-label={editing ? `编辑 ${editing.name}` : "新增软件"}>
              <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-ink-faint">
                <h2 className="m-0 text-sm font-bold tracking-[0.06em] text-ink-muted">
                  {editing ? `编辑 · ${editing.name}` : "新增软件"}
                </h2>
                <div className="flex flex-wrap items-center gap-2">
                  {editing && (
                    <>
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        disabled={busy}
                        onClick={() => void runAdminItemAction("sync-packages")}
                      >
                        同步多端安装包 ({editingPackages.length})
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        disabled={busy}
                        onClick={() => void runAdminItemAction("sync-meta")}
                      >
                        同步 Star/快照
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        disabled={busy}
                        onClick={() => void runAdminItemAction("sync-readme")}
                      >
                        拉取 README
                      </Button>
                      <Button
                        type="button"
                        variant="default"
                        size="xs"
                        disabled={busy}
                        onClick={() => void runAdminItemAction("summarize")}
                      >
                        AI 生成概要
                      </Button>
                    </>
                  )}
                  {editing?.published && (
                    <Link
                      className="inline-flex items-center gap-1 text-xs font-semibold text-signal-hover pl-2"
                      to={`/software/${editing.slug}`}
                      target="_blank"
                    >
                      <span>打开详情页</span>
                      <ArrowUpRight size={13} />
                    </Link>
                  )}
                </div>
              </div>

              {editing && (
                <Card className="mt-4 p-4 flex flex-col gap-2.5">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="text-xs font-bold tracking-[0.04em] text-ink">
                      粘贴备用网盘分享文本自动回填（支持带提取码或指定文件名）
                    </span>
                    <span className="font-mono text-xs text-ink-muted">
                      自动归一化分享链接与提取码
                    </span>
                  </div>
                  <div className="flex flex-wrap sm:flex-nowrap gap-2">
                    <Input
                      type="text"
                      value={backfillText}
                      onChange={(e) => setBackfillText(e.target.value)}
                      placeholder="粘贴包含分享链接与提取码的文本…"
                      className="flex-1 h-9 text-xs"
                    />
                    <Button
                      type="button"
                      size="sm"
                      disabled={busy || !backfillText.trim()}
                      onClick={() => void handleBackfillBaidu()}
                      className="shrink-0"
                    >
                      解析并回填
                    </Button>
                  </div>
                </Card>
              )}

              <form
                key={editing ? `edit-${editing.id}-${revision}` : `new-${revision}`}
                className="py-5 pb-10"
                onChange={() => setDirty(true)}
                onSubmit={save}
              >
                <fieldset className="border-0 m-0 p-0 flex flex-col gap-5" disabled={busy}>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-5 gap-y-4">
                    {fields.map((field) => (
                      <label
                        className={`flex flex-col gap-1.5 text-sm font-semibold text-ink ${field.wide ? "col-span-full" : ""}`}
                        key={field.name}
                      >
                        <span>{field.label}</span>
                        <Input
                          name={field.name}
                          type={field.type}
                          placeholder={field.placeholder}
                          defaultValue={editing ? String(editing[field.name]) : field.value}
                        />
                      </label>
                    ))}

                    <label className="flex flex-col gap-1.5 text-sm font-semibold text-ink col-span-full">
                      <span>软件标签（用逗号分隔，或由「AI 生成概要」自动打标；预设标签：{PRESET_TAGS.join("、")}）</span>
                      <Input
                        name="tags"
                        type="text"
                        placeholder="例如：局域网传输, 跨平台, 隐私离线"
                        defaultValue={editing?.tags?.join(", ") ?? ""}
                      />
                    </label>

                    <label className="flex flex-col gap-1.5 text-sm font-semibold text-ink col-span-full">
                      <span>AI 总结概要（中文，可选；留空将由本地模型任务生成并自动打标）</span>
                      <Textarea
                        className="resize-y"
                        name="aiSummary"
                        rows={4}
                        defaultValue={editing?.aiSummary ?? ""}
                      />
                    </label>

                    <label className="flex flex-col gap-1.5 text-sm font-semibold text-ink col-span-full">
                      <span>备用补充说明（无 README 时回退显示）</span>
                      <Textarea
                        className="resize-y"
                        name="description"
                        rows={3}
                        defaultValue={editing?.description ?? ""}
                      />
                    </label>

                    <details className="col-span-full rounded-xl border border-ink-faint p-3">
                      <summary className="cursor-pointer text-sm font-semibold text-ink">
                        原版 README 内容（{editing?.readme ? `${editing.readme.length} 字` : "未拉取"}）
                      </summary>
                      <Textarea
                        className="mt-3 resize-y font-mono text-xs leading-[1.6]"
                        name="readme"
                        rows={8}
                        defaultValue={editing?.readme ?? ""}
                      />
                    </details>
                  </div>

                  <div className="flex flex-wrap items-center gap-6">
                    <label className="inline-flex items-center gap-2.5 min-h-[44px] text-[15px] font-semibold cursor-pointer">
                      <input
                        className="w-[18px] h-[18px] accent-signal"
                        name="published"
                        type="checkbox"
                        defaultChecked={editing?.published ?? true}
                      />
                      <span>发布到前台目录</span>
                    </label>
                    <label className="inline-flex items-center gap-2.5 min-h-[44px] text-[15px] font-semibold cursor-pointer">
                      <input
                        className="w-[18px] h-[18px] accent-signal"
                        name="baiduBlocked"
                        type="checkbox"
                        defaultChecked={editing?.baiduBlocked ?? false}
                      />
                      <span>跳过备用网盘自动同步</span>
                    </label>
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    <Button type="submit" size="lg" disabled={busy}>
                      {busy ? "保存中…" : editing ? "保存修改" : "添加软件"}
                    </Button>
                    {editing && (
                      <Button type="button" variant="outline" size="lg" onClick={startCreate}>
                        取消编辑
                      </Button>
                    )}
                  </div>
                </fieldset>
              </form>
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
