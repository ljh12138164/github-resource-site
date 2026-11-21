import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ArrowUpRight } from "lucide-react";
import { Link, useLocation, useParams } from "react-router-dom";
import type { InferResponseType } from "hono/client";
import type { SoftwareListItem, SoftwarePackage } from "../../shared/software.ts";
import { ProjectAvatar } from "../components/ProjectAvatar.tsx";
import { ReadmeViewer } from "../components/ReadmeViewer.tsx";
import { SoftwareCard } from "../components/SoftwareCard.tsx";
import { Badge } from "../components/ui/badge.tsx";
import { Button } from "../components/ui/button.tsx";
import { Card, CardContent, CardHeader, CardTitle } from "../components/ui/card.tsx";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../components/ui/select.tsx";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../components/ui/tabs.tsx";
import { api } from "../lib/api.ts";
import {
  detectClientDevice,
  matchPackagesForDevice,
  platformMatchesDevice,
  type DetectedDevice,
} from "../lib/device.ts";
import { responseError } from "../lib/errors.ts";
import { SITE_DEFAULT_TITLE, applyDetailSeo } from "../lib/seo.ts";
import { useInitialData } from "../lib/ssr-data.ts";

type DetailResponse = InferResponseType<(typeof api.api.software)[":slug"]["$get"], 200>;
type Item = DetailResponse["item"];

export default function Detail() {
  const { slug = "" } = useParams();
  const location = useLocation();
  const fromSearch =
    location.state && typeof location.state === "object" && "fromSearch" in location.state && typeof location.state.fromSearch === "string"
      ? location.state.fromSearch
      : "";

  const initialData = useInitialData();
  const matchedDetail =
    initialData?.route === "detail" && initialData.item.slug === slug ? initialData : null;
  const matchedNotFound = initialData?.route === "not-found" && initialData.pathname === location.pathname;

  const [item, setItem] = useState<Item | null>(() => (matchedDetail?.item as Item | undefined) ?? null);
  const [packages, setPackages] = useState<SoftwarePackage[]>(() => matchedDetail?.packages ?? []);
  const [selectedVersion, setSelectedVersion] = useState<string>(
    () => matchedDetail?.item.version || matchedDetail?.packages[0]?.version || "",
  );
  const [osTab, setOsTab] = useState<string>("all");
  const [related, setRelated] = useState<SoftwareListItem[]>(() => matchedDetail?.related ?? []);
  const [device, setDevice] = useState<DetectedDevice | null>(null);
  const [error, setError] = useState(() => (matchedNotFound ? "软件不存在或已下架" : ""));
  const [loading, setLoading] = useState(!matchedDetail && !matchedNotFound);
  const [copiedKey, setCopiedKey] = useState<string>("");
  const copyTimer = useRef<number | undefined>(undefined);
  const skipInitialLoadRef = useRef(Boolean(matchedDetail || matchedNotFound));

  useEffect(() => {
    let active = true;
    void detectClientDevice().then((detected) => {
      if (active) setDevice(detected);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (skipInitialLoadRef.current) {
      skipInitialLoadRef.current = false;
      if (matchedDetail) {
        applyDetailSeo(matchedDetail.item, matchedDetail.packages);
      }
      return () => {
        document.title = SITE_DEFAULT_TITLE;
        window.clearTimeout(copyTimer.current);
      };
    }
    let cancelled = false;
    setLoading(true);
    setError("");
    setItem(null);
    setPackages([]);
    setOsTab("all");
    setRelated([]);
    setCopiedKey("");

    async function load() {
      try {
        const response = await api.api.software[":slug"].$get({ param: { slug } });
        if (!response.ok) throw new Error(await responseError(response));
        const data = await response.json();
        if (!cancelled) {
          setItem(data.item);
          const loadedPkgs = (data.packages ?? []) as SoftwarePackage[];
          setPackages(loadedPkgs);
          setSelectedVersion(data.item.version || loadedPkgs[0]?.version || "");
          applyDetailSeo(data.item, loadedPkgs);
        }
        const listRes = await api.api.software.$get({ query: {} });
        if (listRes.ok && !cancelled) {
          const all = (await listRes.json()).items.filter((entry) => entry.slug !== data.item.slug);
          const sameCat = all.filter((entry) => entry.category === data.item.category);
          const others = all.filter((entry) => entry.category !== data.item.category);
          setRelated([...sameCat, ...others].slice(0, 3));
        }
      } catch (reason) {
        if (!cancelled) setError(reason instanceof Error ? reason.message : "读取失败，请刷新重试。");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    void load();
    return () => {
      cancelled = true;
      document.title = SITE_DEFAULT_TITLE;
      window.clearTimeout(copyTimer.current);
    };
  }, [slug]);

  async function copySha256(hash: string, key: string) {
    try {
      await navigator.clipboard.writeText(hash);
      setCopiedKey(key);
      window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopiedKey(""), 2000);
    } catch {
      // Ignore clipboard failures on non-HTTPS origins.
    }
  }

  function recordLocalClick() {
    setItem((prev) => (prev ? { ...prev, clickCount: prev.clickCount + 1 } : prev));
  }

  const availableVersions = useMemo(() => {
    const list: string[] = [];
    if (item?.version) list.push(item.version);
    for (const pkg of packages) {
      if (pkg.version && !list.includes(pkg.version)) list.push(pkg.version);
    }
    return list;
  }, [packages, item]);

  const activeVersion = selectedVersion || availableVersions[0] || "";

  const latestVersionPackages = useMemo(() => {
    if (!item?.version) return packages;
    const exact = packages.filter((p) => p.version === item.version);
    return exact.length > 0 ? exact : packages;
  }, [packages, item]);

  const recommendedPackages = useMemo(
    () => (device ? matchPackagesForDevice(latestVersionPackages, device) : []),
    [latestVersionPackages, device],
  );

  const versionPackages = useMemo(
    () => (activeVersion ? packages.filter((p) => p.version === activeVersion) : packages),
    [packages, activeVersion],
  );

  const availableOsTabs = useMemo(() => {
    const set = new Set<string>();
    for (const pkg of versionPackages) set.add(pkg.os);
    return Array.from(set);
  }, [versionPackages]);

  const filteredPackages = useMemo(
    () => (osTab === "all" ? versionPackages : versionPackages.filter((p) => p.os === osTab)),
    [versionPackages, osTab],
  );

  return (
    <div className="bg-paper">
      <div className="max-w-[1120px] mx-auto px-6 max-[720px]:px-4 py-6">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4">
          <Button asChild variant="secondary" size="sm">
            <Link to={`/${fromSearch}`}>
              <ArrowLeft size={16} />
              <span>返回软件目录</span>
            </Link>
          </Button>
          {item && (
            <span className="font-mono tabular-nums text-xs text-ink-muted">
              #{String(item.id).padStart(2, "0")} · {item.slug}
            </span>
          )}
        </div>

        {loading ? (
          <div className="py-10 text-base font-medium text-ink-muted" role="status">
            <span>正在加载详情…</span>
          </div>
        ) : error ? (
          <div className="flex flex-wrap items-center gap-4 py-10 text-base font-medium text-ink" role="alert">
            <span>{error}</span>
            <Button asChild variant="outline">
              <Link to="/">回到软件目录</Link>
            </Button>
          </div>
        ) : (
          item && (
            <>
              <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_320px] gap-6 items-start">
                <div className="flex flex-col gap-5 min-w-0">
                  <Card className="p-6 max-[720px]:p-4 flex flex-col gap-5" aria-labelledby="detail-heading">
                    <div className="flex items-start gap-4">
                      <ProjectAvatar
                        key={item.repositoryUrl}
                        repositoryUrl={item.repositoryUrl}
                        name={item.name}
                        className="shrink-0 w-16 h-16 max-[720px]:w-13 max-[720px]:h-13"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h1 id="detail-heading" className="detail-title m-0 font-bold text-ink [overflow-wrap:anywhere]">
                            {item.name}
                          </h1>
                          <Badge variant="mono">{item.version}</Badge>
                          <Badge variant="mono">{item.license}</Badge>
                          <Link to={`/?category=${encodeURIComponent(item.category)}`}>
                            <Badge className="hover:border-signal-hover hover:text-ink">{item.category}</Badge>
                          </Link>
                          {(item.tags ?? []).map((tag) => (
                            <Link key={tag} to={`/?tag=${encodeURIComponent(tag)}`}>
                              <Badge variant="signal" className="hover:border-ink">
                                #{tag}
                              </Badge>
                            </Link>
                          ))}
                        </div>
                        <p className="mt-2 mb-0 text-[15px] leading-[1.65] text-ink-muted">
                          {item.summary}
                        </p>
                      </div>
                    </div>

                    {device && device.os !== "Unknown" && (
                      (() => {
                        const supported = platformMatchesDevice(item.platform, device.os);
                        if (supported === false && recommendedPackages.length === 0) {
                          return (
                            <div className="p-4 rounded-xl border border-ink-faint bg-surface-focus text-sm leading-[1.6] text-ink-muted">
                              <strong className="text-ink">系统提醒：</strong>当前识别为你正在使用{" "}
                              <span className="font-mono font-semibold text-ink">{device.label}</span>，此软件目前仅标注支持{" "}
                              <strong className="text-ink">{item.platform}</strong>。
                            </div>
                          );
                        }

                        if (recommendedPackages.length > 0) {
                          return (
                            <div className="rounded-xl border border-signal bg-signal-bg p-5 max-[720px]:p-4 flex flex-col gap-3.5">
                              <div className="flex flex-wrap items-baseline justify-between gap-2">
                                <span className="text-sm font-bold text-ink">
                                  为你当前系统匹配：<span className="font-mono text-signal-hover">{device.label}</span>
                                </span>
                                {device.ambiguousMacArch && (
                                  <span className="text-xs text-ink-muted">
                                    浏览器未暴露 Mac 芯片型号，请按 Apple Silicon (arm64) 或 Intel (x64) 选择
                                  </span>
                                )}
                              </div>

                              <div className="flex flex-col divide-y divide-ink-faint border-t border-ink-faint">
                                {recommendedPackages.map((pkg) => (
                                  <div key={pkg.id} className="pt-3.5 first:pt-3 flex flex-wrap items-center justify-between gap-3">
                                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                                      <span className="font-mono text-sm font-bold text-ink break-all">
                                        {pkg.fileName}
                                      </span>
                                      <Badge variant="mono">
                                        {pkg.os} {pkg.arch || ""} · {pkg.format}
                                      </Badge>
                                      {pkg.sizeLabel && (
                                        <span className="font-mono text-xs text-ink-muted">{pkg.sizeLabel}</span>
                                      )}
                                    </div>

                                    <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                                      <Button asChild size="sm">
                                        <a
                                          href={`/api/software/${encodeURIComponent(item.slug)}/download/official?packageId=${pkg.id}`}
                                          target="_blank"
                                          rel="noopener noreferrer"
                                          onClick={recordLocalClick}
                                        >
                                          <span>下载安装包 ({pkg.format})</span>
                                          <ArrowUpRight size={14} />
                                        </a>
                                      </Button>
                                      {(pkg.pan123Url || item.pan123Url) && (
                                        <Button asChild variant="verified" size="sm">
                                          <a
                                            href={`/api/software/${encodeURIComponent(item.slug)}/download/pan123?packageId=${pkg.id}`}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            onClick={recordLocalClick}
                                          >
                                            <span>123云盘下载</span>
                                            <ArrowUpRight size={14} />
                                          </a>
                                        </Button>
                                      )}
                                      {(pkg.baiduUrl || item.baiduUrl) && (
                                        <Button asChild variant="verified" size="sm">
                                          <a
                                            href={`/api/software/${encodeURIComponent(item.slug)}/download/baidu?packageId=${pkg.id}`}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            onClick={recordLocalClick}
                                          >
                                            <span>百度网盘下载</span>
                                            <ArrowUpRight size={14} />
                                          </a>
                                        </Button>
                                      )}
                                      {!pkg.pan123Url && !item.pan123Url && !pkg.baiduUrl && !item.baiduUrl && (
                                        <Badge className="py-1.5 px-3">暂无网盘镜像</Badge>
                                      )}
                                    </div>
                                  </div>
                                ))}
                              </div>
                            </div>
                          );
                        }

                        return (
                          <div className="p-4 rounded-xl border border-ink-faint bg-surface-focus text-sm leading-[1.55] text-ink">
                            <strong>适配建议：</strong>检测到当前设备为{" "}
                            <span className="font-mono font-semibold">{device.label}</span>，建议优先选择{" "}
                            <span className="font-medium">{device.packageHint}</span>。
                          </div>
                        );
                      })()
                    )}

                    <div className="flex flex-wrap items-center gap-2.5 pt-1">
                      <Button asChild variant="outline" size="sm">
                        <a
                          href={`/api/software/${encodeURIComponent(item.slug)}/download/official`}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={recordLocalClick}
                        >
                          <span>GitHub 官方发布页</span>
                          <ArrowUpRight size={15} />
                        </a>
                      </Button>

                      {item.pan123Url && (
                        <Button asChild variant="verified" size="sm">
                          <a
                            href={`/api/software/${encodeURIComponent(item.slug)}/download/pan123`}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={recordLocalClick}
                          >
                            <span>123云盘备用总链</span>
                            <ArrowUpRight size={15} />
                          </a>
                        </Button>
                      )}

                      {item.baiduUrl && (
                        <Button asChild variant="verified" size="sm">
                          <a
                            href={`/api/software/${encodeURIComponent(item.slug)}/download/baidu`}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={recordLocalClick}
                          >
                            <span>百度网盘备用总链</span>
                            <ArrowUpRight size={15} />
                          </a>
                        </Button>
                      )}

                      <Button asChild variant="outline" size="sm">
                        <a href={item.repositoryUrl} target="_blank" rel="noopener noreferrer">
                          <span>GitHub 仓库</span>
                          <ArrowUpRight size={15} />
                        </a>
                      </Button>
                    </div>
                  </Card>

                  <Card className="p-6 max-[720px]:p-4" aria-label="AI 项目概要">
                    <CardHeader>
                      <CardTitle>AI 概要</CardTitle>
                    </CardHeader>
                    <CardContent>
                      {item.aiSummary ? (
                        <div className="text-[15px] leading-[1.75] text-ink">
                          <ReadmeViewer content={item.aiSummary} repositoryUrl={item.repositoryUrl} />
                        </div>
                      ) : (
                        <p className="m-0 text-sm leading-[1.7] text-ink-muted">
                          本地模型概要正在排队整理中；下方已直接附上项目原版 README，也可从上方安装包列表直接下载对应系统的发行版。
                        </p>
                      )}
                    </CardContent>
                  </Card>

                  {packages.length > 0 && (
                    <Card className="p-6 max-[720px]:p-4" aria-label="全部平台安装包">
                      <Tabs value={osTab} onValueChange={setOsTab}>
                        <CardHeader>
                          <div className="flex flex-wrap items-center gap-3">
                            <CardTitle>
                              全部平台与架构安装包（{versionPackages.length}）
                            </CardTitle>
                            {availableVersions.length > 0 && (
                              <Select
                                value={activeVersion}
                                onValueChange={(ver) => {
                                  setSelectedVersion(ver);
                                  setOsTab("all");
                                }}
                              >
                                <SelectTrigger className="h-8 min-w-[140px] px-2.5 text-xs font-mono" aria-label="选择发行版本">
                                  <SelectValue placeholder="选择版本" />
                                </SelectTrigger>
                                <SelectContent>
                                  {availableVersions.map((ver) => (
                                    <SelectItem key={ver} value={ver} className="font-mono text-xs">
                                      {ver === item.version ? `${ver} (最新)` : `${ver} (历史版本)`}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            )}
                          </div>
                          <TabsList>
                            <TabsTrigger value="all">全部 ({versionPackages.length})</TabsTrigger>
                            {availableOsTabs.map((osName) => (
                              <TabsTrigger key={osName} value={osName}>
                                {osName} ({versionPackages.filter((p) => p.os === osName).length})
                              </TabsTrigger>
                            ))}
                          </TabsList>
                        </CardHeader>

                        <TabsContent value={osTab}>
                          <div className="flex flex-col divide-y divide-ink-faint max-h-[380px] overflow-y-auto pr-1">
                            {filteredPackages.map((pkg) => {
                              const copyId = `pkg-${pkg.id}`;
                              return (
                                <div key={pkg.id} className="py-3 flex flex-wrap items-center justify-between gap-3 text-sm">
                                  <div className="min-w-0 flex flex-wrap items-center gap-2">
                                    <span className="font-mono text-[13px] font-semibold text-ink break-all">
                                      {pkg.fileName}
                                    </span>
                                    <Badge variant="mono">
                                      {pkg.os} {pkg.arch || ""} · {pkg.format}
                                    </Badge>
                                    {pkg.sizeLabel && (
                                      <span className="font-mono text-xs text-ink-muted">{pkg.sizeLabel}</span>
                                    )}
                                    {pkg.sha256 && (
                                      <button
                                        type="button"
                                        onClick={() => void copySha256(pkg.sha256, copyId)}
                                        className="font-mono text-xs text-ink-muted hover:text-ink underline underline-offset-2 cursor-pointer"
                                        title={`SHA-256: ${pkg.sha256}`}
                                      >
                                        {copiedKey === copyId ? "已复制校验码" : "校验码"}
                                      </button>
                                    )}
                                  </div>

                                  <div className="flex items-center gap-2 shrink-0">
                                    <Button asChild variant="outline" size="xs">
                                      <a
                                        href={`/api/software/${encodeURIComponent(item.slug)}/download/official?packageId=${pkg.id}`}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        onClick={recordLocalClick}
                                      >
                                        直链下载
                                      </a>
                                    </Button>
                                    {(pkg.pan123Url || item.pan123Url) && (
                                      <Button asChild variant="verified" size="xs">
                                        <a
                                          href={`/api/software/${encodeURIComponent(item.slug)}/download/pan123?packageId=${pkg.id}`}
                                          target="_blank"
                                          rel="noopener noreferrer"
                                          onClick={recordLocalClick}
                                        >
                                          123云盘
                                        </a>
                                      </Button>
                                    )}
                                    {(pkg.baiduUrl || item.baiduUrl) && (
                                      <Button asChild variant="verified" size="xs">
                                        <a
                                          href={`/api/software/${encodeURIComponent(item.slug)}/download/baidu?packageId=${pkg.id}`}
                                          target="_blank"
                                          rel="noopener noreferrer"
                                          onClick={recordLocalClick}
                                        >
                                          百度网盘
                                        </a>
                                      </Button>
                                    )}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </TabsContent>
                      </Tabs>
                    </Card>
                  )}

                  <Card className="p-6 max-[720px]:p-4" aria-label="项目原版 README">
                    <CardHeader className="mb-5">
                      <CardTitle>{item.readme ? "GitHub README" : "说明"}</CardTitle>
                      <a
                        className="inline-flex items-center gap-1 text-xs font-mono text-ink-muted hover:text-signal-hover"
                        href={item.repositoryUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        <span>GitHub 原文</span>
                        <ArrowUpRight size={13} />
                      </a>
                    </CardHeader>
                    <CardContent>
                      <ReadmeViewer
                        content={item.readme || item.description}
                        repositoryUrl={item.repositoryUrl}
                      />
                    </CardContent>
                  </Card>
                </div>

                <aside className="flex flex-col gap-5 lg:sticky lg:top-6">
                  <Card className="p-5">
                    <CardHeader>
                      <CardTitle>档案参数</CardTitle>
                    </CardHeader>
                    <dl className="m-0 flex flex-col gap-3 text-sm">
                      <div className="flex items-baseline justify-between gap-3 pb-2.5 border-b border-ink-faint">
                        <dt className="text-ink-muted shrink-0">分类</dt>
                        <dd className="m-0 font-semibold text-right">
                          <Link
                            className="text-ink hover:text-signal-hover transition-colors"
                            to={`/?category=${encodeURIComponent(item.category)}`}
                          >
                            {item.category}
                          </Link>
                        </dd>
                      </div>
                      <div className="flex items-baseline justify-between gap-3 pb-2.5 border-b border-ink-faint">
                        <dt className="text-ink-muted shrink-0">最新版本</dt>
                        <dd className="m-0 font-mono tabular-nums font-semibold text-ink text-right">{item.version}</dd>
                      </div>
                      <div className="flex items-baseline justify-between gap-3 pb-2.5 border-b border-ink-faint">
                        <dt className="text-ink-muted shrink-0">开源协议</dt>
                        <dd className="m-0 font-mono text-ink text-right">{item.license}</dd>
                      </div>
                      <div className="flex items-baseline justify-between gap-3 pb-2.5 border-b border-ink-faint">
                        <dt className="text-ink-muted shrink-0">适用平台</dt>
                        <dd className="m-0 font-medium text-ink text-right">{item.platform}</dd>
                      </div>
                      <div className="flex items-baseline justify-between gap-3 pb-2.5 border-b border-ink-faint">
                        <dt className="text-ink-muted shrink-0">安装包数</dt>
                        <dd className="m-0 font-mono tabular-nums font-semibold text-ink text-right">
                          {packages.length} 个
                        </dd>
                      </div>
                      <div className="flex items-baseline justify-between gap-3">
                        <dt className="text-ink-muted shrink-0">外链点击</dt>
                        <dd className="m-0 font-mono tabular-nums font-semibold text-ink text-right">
                          {item.clickCount} 次
                        </dd>
                      </div>
                    </dl>
                  </Card>

                  <Card className="p-5">
                    <h2 className="mt-0 mb-2 text-sm font-bold tracking-[0.04em] text-ink">项目说明</h2>
                    <p className="m-0 text-xs leading-[1.65] text-ink-muted">
                      软件由原开源项目维护。系统支持、更新内容与开源协议以 GitHub 原项目和官方发布页为准，使用或分发请保留原始声明。
                    </p>
                  </Card>
                </aside>
              </div>

              {related.length > 0 && (
                <section className="mt-10 pt-8 pb-8 border-t border-ink-faint" aria-label="更多精选软件">
                  <div className="flex items-center justify-between gap-4 mb-5">
                    <h2 className="m-0 text-lg font-bold text-ink">更多开源软件</h2>
                    <Link className="text-sm font-medium text-ink-muted hover:text-signal-hover transition-colors" to="/">
                      查看全部 →
                    </Link>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
                    {related.map((entry) => (
                      <SoftwareCard key={entry.slug} item={entry} fromSearch={fromSearch} />
                    ))}
                  </div>
                </section>
              )}
            </>
          )
        )}
      </div>
    </div>
  );
}
