import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ExternalLink,
  Eye,
  EyeOff,
  Layers,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Star,
  Trash2,
  Zap,
} from 'lucide-react';
import type {
  WorkerSoftwareListItem,
  WorkerSoftwareListResponse,
} from '@openpick/shared/worker';
import type { DesktopStateSnapshot } from '../../shared/ipc.ts';
import { SoftwareEditorModal } from '../components/SoftwareEditorModal.tsx';
import type { RunActionFn } from '../types.ts';

interface CatalogAdminPageProps {
  state: DesktopStateSnapshot;
  busyAction: string | null;
  runAction: RunActionFn;
  onShowToast: (msg: string) => void;
}

type PublishedFilter = 'all' | 'true' | 'false';
type MirrorFilter =
  | 'all'
  | 'missing_baidu'
  | 'missing_pan123'
  | 'missing_xunlei'
  | 'has_any';

export function CatalogAdminPage({
  state,
  busyAction,
  runAction,
  onShowToast,
}: CatalogAdminPageProps) {
  const [data, setData] = useState<WorkerSoftwareListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [searchDraft, setSearchDraft] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [publishedFilter, setPublishedFilter] =
    useState<PublishedFilter>('all');
  const [mirrorFilter, setMirrorFilter] = useState<MirrorFilter>('all');
  const [editorState, setEditorState] = useState<
    { mode: 'create' } | { mode: 'edit'; id: number } | null
  >(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [rowBusyId, setRowBusyId] = useState<number | null>(null);

  const loadList = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await window.openpickDesktop.listCatalogSoftware({
        q: searchQuery || undefined,
        published: publishedFilter,
        mirror: mirrorFilter,
        limit: 300,
      });
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [searchQuery, publishedFilter, mirrorFilter]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  const handleTogglePublished = async (item: WorkerSoftwareListItem) => {
    setRowBusyId(item.id);
    try {
      const nextPublished = !item.published;
      await window.openpickDesktop.updateCatalogSoftware(item.id, {
        published: nextPublished,
      });
      onShowToast(
        `${item.name} 已${nextPublished ? '上架发布' : '下架为草稿'}`,
      );
      await loadList();
    } catch (err) {
      onShowToast(err instanceof Error ? err.message : String(err));
    } finally {
      setRowBusyId(null);
    }
  };

  const handleDeleteSoftware = async (item: WorkerSoftwareListItem) => {
    setRowBusyId(item.id);
    try {
      await window.openpickDesktop.deleteCatalogSoftware(item.id);
      setConfirmDeleteId(null);
      onShowToast(`已删除软件：${item.name} (${item.slug})`);
      await loadList();
    } catch (err) {
      onShowToast(err instanceof Error ? err.message : String(err));
    } finally {
      setRowBusyId(null);
    }
  };

  const stats = data?.stats ?? {
    total: 0,
    published: 0,
    draft: 0,
    missingBaidu: 0,
    missingPan123: 0,
    missingXunlei: 0,
  };

  const siteBase = state.env.siteUrl.replace(/\/+$/, '');

  return (
    <div className="space-y-4">
      <section className="rounded-xl border border-[#242e3d] bg-[#131922] p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Layers className="h-4 w-4 text-sky-400" />
              <h2 className="text-sm font-semibold text-white">
                线上软件资源后台管理（CRUD）
              </h2>
              {siteBase && (
                <span className="font-mono-code rounded-md border border-[#242e3d] bg-[#0e131b] px-2 py-0.5 text-[11px] text-slate-400">
                  {siteBase}
                </span>
              )}
            </div>
            <p className="mt-1 text-xs text-slate-400">
              复用内置 WORKER_TOKEN 直连线上 `/api/worker/software`
              接口进行增删改查、上下架、标签与网盘维护，同时保留所有原有 Worker
              与迅雷自动化功能。
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadList()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#2d3b4e] bg-[#17202c] px-3 py-1.5 text-xs font-medium text-slate-100 hover:border-sky-400/60 disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`}
              />
              刷新列表
            </button>
            <button
              type="button"
              onClick={() => setEditorState({ mode: 'create' })}
              className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/50 bg-sky-500/20 px-3.5 py-1.5 text-xs font-semibold text-sky-100 hover:bg-sky-500/30"
            >
              <Plus className="h-3.5 w-3.5" />
              新增软件
            </button>
          </div>
        </div>

        {/* 统计卡片（支持点击快捷筛选） */}
        <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
          <button
            type="button"
            onClick={() => {
              setPublishedFilter('all');
              setMirrorFilter('all');
            }}
            className={`rounded-lg border p-2.5 text-left transition ${
              publishedFilter === 'all' && mirrorFilter === 'all'
                ? 'border-sky-500/50 bg-sky-500/10'
                : 'border-[#1d2532] bg-[#0e131b] hover:border-[#2d3b4e]'
            }`}
          >
            <div className="text-[11px] text-slate-400">全部软件</div>
            <div className="font-mono-code mt-1 text-lg font-bold text-white">
              {stats.total}
            </div>
          </button>
          <button
            type="button"
            onClick={() => {
              setPublishedFilter('true');
              setMirrorFilter('all');
            }}
            className={`rounded-lg border p-2.5 text-left transition ${
              publishedFilter === 'true' && mirrorFilter === 'all'
                ? 'border-emerald-500/50 bg-emerald-500/10'
                : 'border-[#1d2532] bg-[#0e131b] hover:border-[#2d3b4e]'
            }`}
          >
            <div className="text-[11px] text-slate-400">已发布</div>
            <div className="font-mono-code mt-1 text-lg font-bold text-emerald-400">
              {stats.published}
            </div>
          </button>
          <button
            type="button"
            onClick={() => {
              setPublishedFilter('false');
              setMirrorFilter('all');
            }}
            className={`rounded-lg border p-2.5 text-left transition ${
              publishedFilter === 'false'
                ? 'border-amber-500/50 bg-amber-500/10'
                : 'border-[#1d2532] bg-[#0e131b] hover:border-[#2d3b4e]'
            }`}
          >
            <div className="text-[11px] text-slate-400">草稿/下架</div>
            <div className="font-mono-code mt-1 text-lg font-bold text-amber-300">
              {stats.draft}
            </div>
          </button>
          <button
            type="button"
            onClick={() => {
              setPublishedFilter('all');
              setMirrorFilter('missing_pan123');
            }}
            className={`rounded-lg border p-2.5 text-left transition ${
              mirrorFilter === 'missing_pan123'
                ? 'border-sky-500/50 bg-sky-500/10'
                : 'border-[#1d2532] bg-[#0e131b] hover:border-[#2d3b4e]'
            }`}
          >
            <div className="text-[11px] text-slate-400">缺 123云盘</div>
            <div className="font-mono-code mt-1 text-lg font-bold text-sky-300">
              {stats.missingPan123}
            </div>
          </button>
          <button
            type="button"
            onClick={() => {
              setPublishedFilter('all');
              setMirrorFilter('missing_xunlei');
            }}
            className={`rounded-lg border p-2.5 text-left transition ${
              mirrorFilter === 'missing_xunlei'
                ? 'border-cyan-500/50 bg-cyan-500/10'
                : 'border-[#1d2532] bg-[#0e131b] hover:border-[#2d3b4e]'
            }`}
          >
            <div className="text-[11px] text-slate-400">缺迅雷网盘</div>
            <div className="font-mono-code mt-1 text-lg font-bold text-cyan-300">
              {stats.missingXunlei}
            </div>
          </button>
          <button
            type="button"
            onClick={() => {
              setPublishedFilter('all');
              setMirrorFilter('missing_baidu');
            }}
            className={`rounded-lg border p-2.5 text-left transition ${
              mirrorFilter === 'missing_baidu'
                ? 'border-violet-500/50 bg-violet-500/10'
                : 'border-[#1d2532] bg-[#0e131b] hover:border-[#2d3b4e]'
            }`}
          >
            <div className="text-[11px] text-slate-400">缺百度网盘</div>
            <div className="font-mono-code mt-1 text-lg font-bold text-violet-300">
              {stats.missingBaidu}
            </div>
          </button>
        </div>

        {/* 搜索与筛选栏 */}
        <div className="mt-3.5 flex flex-wrap items-center gap-2">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setSearchQuery(searchDraft.trim());
            }}
            className="flex min-w-[240px] flex-1 items-center gap-2"
          >
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
              <input
                type="text"
                value={searchDraft}
                onChange={(e) => setSearchDraft(e.target.value)}
                placeholder="搜索名称、slug、分类、简介或仓库 URL（回车查询）"
                className="w-full rounded-lg border border-[#242e3d] bg-[#0e131b] py-1.5 pl-8 pr-3 text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
              />
            </div>
            <button
              type="submit"
              className="rounded-lg border border-[#2d3b4e] bg-[#17202c] px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-sky-400/60"
            >
              搜索
            </button>
            {searchQuery && (
              <button
                type="button"
                onClick={() => {
                  setSearchDraft('');
                  setSearchQuery('');
                }}
                className="rounded-lg border border-[#242e3d] bg-[#0e131b] px-2.5 py-1.5 text-xs text-slate-400 hover:text-white"
              >
                清除
              </button>
            )}
          </form>

          <select
            value={publishedFilter}
            onChange={(e) =>
              setPublishedFilter(e.target.value as PublishedFilter)
            }
            className="rounded-lg border border-[#242e3d] bg-[#0e131b] px-2.5 py-1.5 text-xs text-slate-200 focus:border-sky-400 focus:outline-none"
          >
            <option value="all">全部状态</option>
            <option value="true">仅已发布</option>
            <option value="false">仅草稿/下架</option>
          </select>

          <select
            value={mirrorFilter}
            onChange={(e) => setMirrorFilter(e.target.value as MirrorFilter)}
            className="rounded-lg border border-[#242e3d] bg-[#0e131b] px-2.5 py-1.5 text-xs text-slate-200 focus:border-sky-400 focus:outline-none"
          >
            <option value="all">全部网盘状态</option>
            <option value="missing_xunlei">缺迅雷网盘</option>
            <option value="missing_pan123">缺 123云盘</option>
            <option value="missing_baidu">缺百度网盘</option>
            <option value="has_any">至少有一个网盘</option>
          </select>
        </div>
      </section>

      {error && (
        <div className="flex items-start gap-2.5 rounded-xl border border-rose-500/45 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
          <span>{error}</span>
        </div>
      )}

      {/* 软件数据表 */}
      <section className="overflow-hidden rounded-xl border border-[#242e3d] bg-[#131922]">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[880px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-[#1d2532] bg-[#0e131b] text-[11px] text-slate-400">
                <th className="px-3.5 py-2.5 font-medium">软件 / Slug</th>
                <th className="px-3 py-2.5 font-medium">分类与标签</th>
                <th className="px-3 py-2.5 font-medium">版本 / 平台</th>
                <th className="px-3 py-2.5 font-medium">网盘镜像</th>
                <th className="px-3 py-2.5 font-medium">热度</th>
                <th className="px-3 py-2.5 font-medium">状态</th>
                <th className="px-3.5 py-2.5 text-right font-medium">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1d2532]">
              {loading && !data ? (
                <tr>
                  <td
                    colSpan={7}
                    className="px-4 py-10 text-center text-xs text-slate-400"
                  >
                    <Loader2 className="mr-2 inline h-4 w-4 animate-spin text-sky-400" />
                    正在加载线上软件列表...
                  </td>
                </tr>
              ) : !data || data.items.length === 0 ? (
                <tr>
                  <td
                    colSpan={7}
                    className="px-4 py-10 text-center text-xs text-slate-500"
                  >
                    暂无匹配的软件记录
                  </td>
                </tr>
              ) : (
                data.items.map((item) => {
                  const isBusy = rowBusyId === item.id;
                  const confirming = confirmDeleteId === item.id;
                  return (
                    <tr
                      key={item.id}
                      className="transition hover:bg-[#17202c]/55"
                    >
                      <td className="max-w-[260px] px-3.5 py-2.5">
                        <div className="font-semibold text-slate-100">
                          {item.name}
                        </div>
                        <div className="font-mono-code mt-0.5 truncate text-[11px] text-slate-400">
                          #{item.id} · {item.slug}
                        </div>
                        <div
                          className="mt-0.5 truncate text-[11px] text-slate-500"
                          title={item.summary}
                        >
                          {item.summary}
                        </div>
                      </td>

                      <td className="max-w-[180px] px-3 py-2.5">
                        <div className="text-slate-200">{item.category}</div>
                        <div className="mt-1 flex flex-wrap gap-1">
                          {item.tags.slice(0, 3).map((tag) => (
                            <span
                              key={tag}
                              className="rounded border border-[#242e3d] bg-[#0e131b] px-1.5 py-0.5 text-[10px] text-slate-400"
                            >
                              {tag}
                            </span>
                          ))}
                        </div>
                      </td>

                      <td className="px-3 py-2.5">
                        <div className="font-mono-code text-slate-200">
                          {item.version}
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-400">
                          {item.platform} · {item.packageCount} 包
                        </div>
                      </td>

                      <td className="px-3 py-2.5">
                        <div className="flex flex-wrap gap-1 text-[10px] font-medium">
                          <span
                            className={`rounded border px-1.5 py-0.5 ${
                              item.pan123Url
                                ? 'border-emerald-500/40 bg-emerald-500/12 text-emerald-300'
                                : 'border-[#242e3d] bg-[#0e131b] text-slate-500'
                            }`}
                          >
                            123
                          </span>
                          <span
                            className={`rounded border px-1.5 py-0.5 ${
                              item.xunleiUrl
                                ? 'border-cyan-500/40 bg-cyan-500/12 text-cyan-300'
                                : 'border-[#242e3d] bg-[#0e131b] text-slate-500'
                            }`}
                          >
                            迅雷
                          </span>
                          <span
                            className={`rounded border px-1.5 py-0.5 ${
                              item.baiduBlocked
                                ? 'border-amber-500/35 bg-amber-500/10 text-amber-300'
                                : item.baiduUrl
                                  ? 'border-sky-500/40 bg-sky-500/12 text-sky-300'
                                  : 'border-[#242e3d] bg-[#0e131b] text-slate-500'
                            }`}
                          >
                            {item.baiduBlocked ? '百度禁' : '百度'}
                          </span>
                        </div>
                      </td>

                      <td className="px-3 py-2.5 font-mono-code text-[11px] text-slate-300">
                        <div className="inline-flex items-center gap-1">
                          <Star className="h-3 w-3 text-amber-400" />
                          {item.stars.toLocaleString()}
                        </div>
                        <div className="text-slate-500">
                          {item.clickCount} 点击
                        </div>
                      </td>

                      <td className="px-3 py-2.5">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleTogglePublished(item)}
                          className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition ${
                            item.published
                              ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                              : 'border-amber-500/40 bg-amber-500/12 text-amber-300 hover:bg-amber-500/20'
                          }`}
                          title="点击切换上架/下架状态"
                        >
                          {item.published ? (
                            <Eye className="h-3 w-3" />
                          ) : (
                            <EyeOff className="h-3 w-3" />
                          )}
                          {item.published ? '已发布' : '已下架'}
                        </button>
                      </td>

                      <td className="px-3.5 py-2.5 text-right">
                        {confirming ? (
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleDeleteSoftware(item)}
                              className="rounded-md border border-rose-500/60 bg-rose-500/25 px-2 py-1 text-[11px] font-semibold text-rose-100 hover:bg-rose-500/35"
                            >
                              确认删除
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="rounded-md border border-[#242e3d] bg-[#0e131b] px-2 py-1 text-[11px] text-slate-300"
                            >
                              取消
                            </button>
                          </div>
                        ) : (
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() =>
                                setEditorState({ mode: 'edit', id: item.id })
                              }
                              className="rounded-md border border-[#242e3d] bg-[#0e131b] p-1.5 text-slate-300 hover:border-sky-400/60 hover:text-white"
                              title="编辑软件与安装包"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={
                                busyAction !== null || state.xunlei.running
                              }
                              onClick={() =>
                                void runAction(
                                  `catalog-xunlei-${item.slug}`,
                                  () =>
                                    window.openpickDesktop.runXunleiSlug(
                                      item.slug,
                                    ),
                                  `已发起迅雷同步：${item.slug}`,
                                )
                              }
                              className="rounded-md border border-[#242e3d] bg-[#0e131b] p-1.5 text-cyan-300 hover:border-cyan-400/60 disabled:opacity-40"
                              title="立即用迅雷内置窗口同步该软件"
                            >
                              <Zap className="h-3.5 w-3.5" />
                            </button>
                            {siteBase && (
                              <button
                                type="button"
                                onClick={() =>
                                  void window.openpickDesktop.openExternal(
                                    `${siteBase}/software/${item.slug}`,
                                  )
                                }
                                className="rounded-md border border-[#242e3d] bg-[#0e131b] p-1.5 text-slate-400 hover:text-white"
                                title="在浏览器打开线上详情页"
                              >
                                <ExternalLink className="h-3.5 w-3.5" />
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => setConfirmDeleteId(item.id)}
                              className="rounded-md border border-rose-500/30 bg-rose-500/10 p-1.5 text-rose-300 hover:bg-rose-500/20"
                              title="删除软件"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      {editorState && (
        <SoftwareEditorModal
          mode={editorState.mode}
          softwareId={editorState.mode === 'edit' ? editorState.id : undefined}
          tagPool={data?.tagPool ?? []}
          onClose={() => setEditorState(null)}
          onSaved={(saved, mode) => {
            setEditorState(null);
            onShowToast(
              mode === 'create'
                ? `已创建软件：${saved.name} (${saved.slug})`
                : `已保存修改：${saved.name} (${saved.slug})`,
            );
            void loadList();
          }}
          onShowToast={onShowToast}
        />
      )}
    </div>
  );
}
