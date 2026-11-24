import { useEffect, useState } from 'react';
import {
  Download,
  Loader2,
  Package,
  Save,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  PRESET_TAGS,
  type Software,
  type SoftwarePackage,
} from '@openpick/shared/software';
import type {
  WorkerSoftwareCreateInput,
  WorkerSoftwarePatchInput,
} from '@openpick/shared/worker';

interface SoftwareEditorModalProps {
  mode: 'create' | 'edit';
  softwareId?: number;
  tagPool: string[];
  onClose: () => void;
  onSaved: (saved: Software, mode: 'create' | 'edit') => void;
  onShowToast: (msg: string) => void;
}

interface FormState {
  slug: string;
  name: string;
  summary: string;
  description: string;
  category: string;
  tagsText: string;
  repositoryUrl: string;
  license: string;
  platform: string;
  version: string;
  officialUrl: string;
  baiduUrl: string;
  baiduBlocked: boolean;
  pan123Url: string;
  xunleiUrl: string;
  sha256: string;
  previewImageUrl: string;
  stars: string;
  readme: string;
  aiSummary: string;
  published: boolean;
}

const EMPTY_FORM: FormState = {
  slug: '',
  name: '',
  summary: '',
  description: '',
  category: '系统工具',
  tagsText: '系统工具',
  repositoryUrl: '',
  license: 'MIT',
  platform: 'Windows / macOS',
  version: 'latest',
  officialUrl: '',
  baiduUrl: '',
  baiduBlocked: false,
  pan123Url: '',
  xunleiUrl: '',
  sha256: '',
  previewImageUrl: '',
  stars: '0',
  readme: '',
  aiSummary: '',
  published: true,
};

function toFormState(item: Software): FormState {
  return {
    slug: item.slug,
    name: item.name,
    summary: item.summary,
    description: item.description,
    category: item.category,
    tagsText: item.tags.join(', '),
    repositoryUrl: item.repositoryUrl,
    license: item.license,
    platform: item.platform,
    version: item.version,
    officialUrl: item.officialUrl,
    baiduUrl: item.baiduUrl,
    baiduBlocked: item.baiduBlocked,
    pan123Url: item.pan123Url,
    xunleiUrl: item.xunleiUrl,
    sha256: item.sha256,
    previewImageUrl: item.previewImageUrl,
    stars: String(item.stars ?? 0),
    readme: item.readme,
    aiSummary: item.aiSummary,
    published: item.published,
  };
}

function parseTags(raw: string): string[] {
  return Array.from(
    new Set(
      raw
        .split(/[,，、\n]/)
        .map((t) => t.trim())
        .filter(Boolean),
    ),
  ).slice(0, 8);
}

export function SoftwareEditorModal({
  mode,
  softwareId,
  tagPool,
  onClose,
  onSaved,
  onShowToast,
}: SoftwareEditorModalProps) {
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [packages, setPackages] = useState<SoftwarePackage[]>([]);
  const [loading, setLoading] = useState(mode === 'edit');
  const [saving, setSaving] = useState(false);
  const [inspectInput, setInspectInput] = useState('');
  const [inspecting, setInspecting] = useState(false);
  const [deletingPkgId, setDeletingPkgId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (mode !== 'edit' || !softwareId) return;
    let active = true;
    setLoading(true);
    setError(null);
    void window.openpickDesktop
      .getCatalogSoftware(softwareId)
      .then((res) => {
        if (!active) return;
        setForm(toFormState(res.item));
        setPackages(res.packages);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [mode, softwareId]);

  const suggestedTags = Array.from(new Set([...PRESET_TAGS, ...tagPool])).slice(
    0,
    18,
  );

  const toggleSuggestedTag = (tag: string) => {
    const current = parseTags(form.tagsText);
    const exists = current.includes(tag);
    const next = exists
      ? current.filter((t) => t !== tag)
      : [...current, tag].slice(0, 8);
    setForm((prev) => ({
      ...prev,
      tagsText: next.join(', '),
      category: prev.category || next[0] || '系统工具',
    }));
  };

  const handleInspectRepo = async () => {
    const target = inspectInput.trim() || form.repositoryUrl.trim();
    if (!target) {
      setError('请先输入 GitHub 仓库（如 localsend/localsend）');
      return;
    }
    setInspecting(true);
    setError(null);
    try {
      const info = await window.openpickDesktop.inspectGithubRepository(target);
      setForm((prev) => ({
        ...prev,
        slug: prev.slug || info.slug,
        name: prev.name || info.name,
        repositoryUrl: info.repositoryUrl,
        officialUrl: info.officialUrl,
        summary: prev.summary || info.summary,
        description: prev.description || info.description,
        license: info.license || prev.license,
        version: info.version || prev.version,
        stars: String(info.stars),
        platform: prev.platform || info.platform,
      }));
      onShowToast(`已预填仓库信息：${info.fullName}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setInspecting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    const tags = parseTags(form.tagsText);
    const category = form.category.trim() || tags[0] || '系统工具';
    const starsNum = Math.max(0, Math.round(Number(form.stars) || 0));

    try {
      if (mode === 'create') {
        const payload: WorkerSoftwareCreateInput = {
          slug: form.slug.trim(),
          name: form.name.trim(),
          summary: form.summary.trim(),
          description: form.description.trim(),
          category,
          tags: tags.length > 0 ? tags : [category],
          repositoryUrl: form.repositoryUrl.trim(),
          license: form.license.trim(),
          platform: form.platform.trim(),
          version: form.version.trim(),
          officialUrl: form.officialUrl.trim(),
          baiduUrl: form.baiduBlocked ? '' : form.baiduUrl.trim(),
          baiduBlocked: form.baiduBlocked,
          pan123Url: form.pan123Url.trim(),
          xunleiUrl: form.xunleiUrl.trim(),
          sha256: form.sha256.trim(),
          previewImageUrl: form.previewImageUrl.trim(),
          stars: starsNum,
          readme: form.readme,
          aiSummary: form.aiSummary,
          published: form.published,
        };
        const { item } =
          await window.openpickDesktop.createCatalogSoftware(payload);
        onSaved(item, 'create');
      } else if (softwareId) {
        const patch: WorkerSoftwarePatchInput = {
          slug: form.slug.trim(),
          name: form.name.trim(),
          summary: form.summary.trim(),
          description: form.description.trim(),
          category,
          tags: tags.length > 0 ? tags : [category],
          repositoryUrl: form.repositoryUrl.trim(),
          license: form.license.trim(),
          platform: form.platform.trim(),
          version: form.version.trim(),
          officialUrl: form.officialUrl.trim(),
          baiduUrl: form.baiduBlocked ? '' : form.baiduUrl.trim(),
          baiduBlocked: form.baiduBlocked,
          pan123Url: form.pan123Url.trim(),
          xunleiUrl: form.xunleiUrl.trim(),
          sha256: form.sha256.trim(),
          previewImageUrl: form.previewImageUrl.trim(),
          stars: starsNum,
          readme: form.readme,
          aiSummary: form.aiSummary,
          published: form.published,
        };
        const { item } = await window.openpickDesktop.updateCatalogSoftware(
          softwareId,
          patch,
        );
        onSaved(item, 'edit');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDeletePackage = async (pkg: SoftwarePackage) => {
    if (!softwareId) return;
    setDeletingPkgId(pkg.id);
    try {
      await window.openpickDesktop.deleteCatalogSoftwarePackage(
        softwareId,
        pkg.id,
      );
      setPackages((prev) => prev.filter((p) => p.id !== pkg.id));
      onShowToast(`已移除安装包：${pkg.fileName}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDeletingPkgId(null);
    }
  };

  const activeTags = parseTags(form.tagsText);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-end bg-black/65 backdrop-blur-[2px]">
      <div className="flex h-full w-full max-w-3xl flex-col border-l border-[#242e3d] bg-[#0e131b] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[#1d2532] px-5 py-3.5">
          <div>
            <h3 className="text-sm font-semibold text-white">
              {mode === 'create'
                ? '新增软件资源'
                : `编辑软件 · ${form.name || `#${softwareId}`}`}
            </h3>
            <p className="mt-0.5 text-[11px] text-slate-400">
              直连线上 `/api/worker/software` 接口（复用内置 WORKER_TOKEN 鉴权）
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-[#242e3d] bg-[#131922] p-1.5 text-slate-400 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {loading ? (
          <div className="flex flex-1 items-center justify-center text-xs text-slate-400">
            <Loader2 className="mr-2 h-4 w-4 animate-spin text-sky-400" />
            正在读取软件详情与安装包列表...
          </div>
        ) : (
          <form
            onSubmit={handleSubmit}
            className="flex min-h-0 flex-1 flex-col"
          >
            <div className="flex-1 space-y-4 overflow-y-auto p-5">
              {error && (
                <div className="rounded-lg border border-rose-500/45 bg-rose-500/12 px-3.5 py-2.5 text-xs text-rose-200">
                  {error}
                </div>
              )}

              {mode === 'create' && (
                <div className="rounded-xl border border-sky-500/30 bg-sky-500/8 p-3.5">
                  <div className="mb-2 flex items-center gap-1.5 text-xs font-medium text-sky-200">
                    <Sparkles className="h-3.5 w-3.5 text-sky-400" />
                    GitHub 仓库一键预填
                  </div>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={inspectInput}
                      onChange={(e) => setInspectInput(e.target.value)}
                      placeholder="输入 owner/repo 或 https://github.com/owner/repo"
                      className="font-mono-code flex-1 rounded-lg border border-[#2a3649] bg-[#0b0e14] px-3 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
                    />
                    <button
                      type="button"
                      disabled={inspecting}
                      onClick={() => void handleInspectRepo()}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/45 bg-sky-500/15 px-3 py-1.5 text-xs font-medium text-sky-200 hover:bg-sky-500/25 disabled:opacity-50"
                    >
                      {inspecting ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Download className="h-3.5 w-3.5" />
                      )}
                      抓取填充
                    </button>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="space-y-1 text-xs">
                  <span className="text-slate-300">软件名称 *</span>
                  <input
                    required
                    value={form.name}
                    onChange={(e) =>
                      setForm((p) => ({ ...p, name: e.target.value }))
                    }
                    className="w-full rounded-lg border border-[#242e3d] bg-[#131922] px-3 py-1.5 text-xs text-white focus:border-sky-400 focus:outline-none"
                  />
                </label>
                <label className="space-y-1 text-xs">
                  <span className="text-slate-300">Slug 标识 *</span>
                  <input
                    required
                    value={form.slug}
                    onChange={(e) =>
                      setForm((p) => ({ ...p, slug: e.target.value }))
                    }
                    placeholder="lowercase-with-dashes"
                    className="font-mono-code w-full rounded-lg border border-[#242e3d] bg-[#131922] px-3 py-1.5 text-xs text-white focus:border-sky-400 focus:outline-none"
                  />
                </label>
                <label className="space-y-1 text-xs">
                  <span className="text-slate-300">主分类 *</span>
                  <input
                    required
                    value={form.category}
                    onChange={(e) =>
                      setForm((p) => ({ ...p, category: e.target.value }))
                    }
                    className="w-full rounded-lg border border-[#242e3d] bg-[#131922] px-3 py-1.5 text-xs text-white focus:border-sky-400 focus:outline-none"
                  />
                </label>
                <label className="space-y-1 text-xs">
                  <span className="text-slate-300">支持平台 *</span>
                  <input
                    required
                    value={form.platform}
                    onChange={(e) =>
                      setForm((p) => ({ ...p, platform: e.target.value }))
                    }
                    placeholder="Windows / macOS / Linux"
                    className="w-full rounded-lg border border-[#242e3d] bg-[#131922] px-3 py-1.5 text-xs text-white focus:border-sky-400 focus:outline-none"
                  />
                </label>
                <label className="space-y-1 text-xs">
                  <span className="text-slate-300">当前版本 *</span>
                  <input
                    required
                    value={form.version}
                    onChange={(e) =>
                      setForm((p) => ({ ...p, version: e.target.value }))
                    }
                    className="font-mono-code w-full rounded-lg border border-[#242e3d] bg-[#131922] px-3 py-1.5 text-xs text-white focus:border-sky-400 focus:outline-none"
                  />
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <label className="space-y-1 text-xs">
                    <span className="text-slate-300">开源协议 *</span>
                    <input
                      required
                      value={form.license}
                      onChange={(e) =>
                        setForm((p) => ({ ...p, license: e.target.value }))
                      }
                      className="font-mono-code w-full rounded-lg border border-[#242e3d] bg-[#131922] px-3 py-1.5 text-xs text-white focus:border-sky-400 focus:outline-none"
                    />
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="text-slate-300">GitHub Stars</span>
                    <input
                      type="number"
                      min={0}
                      value={form.stars}
                      onChange={(e) =>
                        setForm((p) => ({ ...p, stars: e.target.value }))
                      }
                      className="font-mono-code w-full rounded-lg border border-[#242e3d] bg-[#131922] px-3 py-1.5 text-xs text-white focus:border-sky-400 focus:outline-none"
                    />
                  </label>
                </div>
              </div>

              <div className="space-y-1.5 text-xs">
                <label className="block space-y-1">
                  <span className="text-slate-300">
                    标签（逗号分隔，最多 8 个）
                  </span>
                  <input
                    value={form.tagsText}
                    onChange={(e) =>
                      setForm((p) => ({ ...p, tagsText: e.target.value }))
                    }
                    className="w-full rounded-lg border border-[#242e3d] bg-[#131922] px-3 py-1.5 text-xs text-white focus:border-sky-400 focus:outline-none"
                  />
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {suggestedTags.map((tag) => {
                    const selected = activeTags.includes(tag);
                    return (
                      <button
                        key={tag}
                        type="button"
                        onClick={() => toggleSuggestedTag(tag)}
                        className={`rounded-md border px-2 py-0.5 text-[11px] transition ${
                          selected
                            ? 'border-sky-500/50 bg-sky-500/20 text-sky-200'
                            : 'border-[#242e3d] bg-[#131922] text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {tag}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-3">
                <label className="block space-y-1 text-xs">
                  <span className="text-slate-300">GitHub 仓库地址 *</span>
                  <input
                    required
                    type="url"
                    value={form.repositoryUrl}
                    onChange={(e) =>
                      setForm((p) => ({ ...p, repositoryUrl: e.target.value }))
                    }
                    placeholder="https://github.com/owner/repo"
                    className="font-mono-code w-full rounded-lg border border-[#242e3d] bg-[#131922] px-3 py-1.5 text-xs text-white focus:border-sky-400 focus:outline-none"
                  />
                </label>
                <label className="block space-y-1 text-xs">
                  <span className="text-slate-300">官方下载地址 *</span>
                  <input
                    required
                    type="url"
                    value={form.officialUrl}
                    onChange={(e) =>
                      setForm((p) => ({ ...p, officialUrl: e.target.value }))
                    }
                    placeholder="https://github.com/owner/repo/releases"
                    className="font-mono-code w-full rounded-lg border border-[#242e3d] bg-[#131922] px-3 py-1.5 text-xs text-white focus:border-sky-400 focus:outline-none"
                  />
                </label>
                <label className="block space-y-1 text-xs">
                  <span className="text-slate-300">预览截图 URL（可选）</span>
                  <input
                    type="url"
                    value={form.previewImageUrl}
                    onChange={(e) =>
                      setForm((p) => ({
                        ...p,
                        previewImageUrl: e.target.value,
                      }))
                    }
                    placeholder="https://raw.githubusercontent.com/..."
                    className="font-mono-code w-full rounded-lg border border-[#242e3d] bg-[#131922] px-3 py-1.5 text-xs text-white focus:border-sky-400 focus:outline-none"
                  />
                </label>
              </div>

              <div className="rounded-xl border border-[#242e3d] bg-[#131922] p-3.5 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-200">
                    网盘镜像链接（编辑后自动同步当前版本所有安装包）
                  </span>
                  <label className="inline-flex items-center gap-1.5 text-xs text-amber-300">
                    <input
                      type="checkbox"
                      checked={form.baiduBlocked}
                      onChange={(e) =>
                        setForm((p) => ({
                          ...p,
                          baiduBlocked: e.target.checked,
                          ...(e.target.checked ? { baiduUrl: '' } : {}),
                        }))
                      }
                      className="rounded border-slate-600"
                    />
                    禁止百度网盘同步
                  </label>
                </div>
                <label className="block space-y-1 text-xs">
                  <span className="text-slate-400">123云盘链接</span>
                  <input
                    value={form.pan123Url}
                    onChange={(e) =>
                      setForm((p) => ({ ...p, pan123Url: e.target.value }))
                    }
                    placeholder="https://www.123pan.cn/s/..."
                    className="font-mono-code w-full rounded-lg border border-[#242e3d] bg-[#0e131b] px-3 py-1.5 text-xs text-white focus:border-sky-400 focus:outline-none"
                  />
                </label>
                <label className="block space-y-1 text-xs">
                  <span className="text-slate-400">迅雷网盘链接</span>
                  <input
                    value={form.xunleiUrl}
                    onChange={(e) =>
                      setForm((p) => ({ ...p, xunleiUrl: e.target.value }))
                    }
                    placeholder="https://pan.xunlei.com/s/...?pwd=xxxx"
                    className="font-mono-code w-full rounded-lg border border-[#242e3d] bg-[#0e131b] px-3 py-1.5 text-xs text-white focus:border-sky-400 focus:outline-none"
                  />
                </label>
                <label className="block space-y-1 text-xs">
                  <span className="text-slate-400">百度网盘链接</span>
                  <input
                    disabled={form.baiduBlocked}
                    value={form.baiduUrl}
                    onChange={(e) =>
                      setForm((p) => ({ ...p, baiduUrl: e.target.value }))
                    }
                    placeholder="https://pan.baidu.com/s/...?pwd=xxxx"
                    className="font-mono-code w-full rounded-lg border border-[#242e3d] bg-[#0e131b] px-3 py-1.5 text-xs text-white focus:border-sky-400 focus:outline-none disabled:opacity-50"
                  />
                </label>
              </div>

              <div className="space-y-3">
                <label className="block space-y-1 text-xs">
                  <span className="text-slate-300">
                    一句话简介 *（最多 200 字）
                  </span>
                  <input
                    required
                    maxLength={200}
                    value={form.summary}
                    onChange={(e) =>
                      setForm((p) => ({ ...p, summary: e.target.value }))
                    }
                    className="w-full rounded-lg border border-[#242e3d] bg-[#131922] px-3 py-1.5 text-xs text-white focus:border-sky-400 focus:outline-none"
                  />
                </label>
                <label className="block space-y-1 text-xs">
                  <span className="text-slate-300">详细描述 *</span>
                  <textarea
                    required
                    rows={3}
                    value={form.description}
                    onChange={(e) =>
                      setForm((p) => ({ ...p, description: e.target.value }))
                    }
                    className="w-full rounded-lg border border-[#242e3d] bg-[#131922] px-3 py-2 text-xs text-white focus:border-sky-400 focus:outline-none"
                  />
                </label>
                <label className="block space-y-1 text-xs">
                  <span className="text-slate-300">
                    AI 概要（Markdown，可选）
                  </span>
                  <textarea
                    rows={5}
                    value={form.aiSummary}
                    onChange={(e) =>
                      setForm((p) => ({ ...p, aiSummary: e.target.value }))
                    }
                    className="font-mono-code w-full rounded-lg border border-[#242e3d] bg-[#131922] px-3 py-2 text-xs text-slate-200 focus:border-sky-400 focus:outline-none"
                  />
                </label>
              </div>

              {mode === 'edit' && (
                <div className="rounded-xl border border-[#242e3d] bg-[#131922] p-3.5">
                  <div className="mb-2 flex items-center justify-between text-xs">
                    <span className="inline-flex items-center gap-1.5 font-semibold text-slate-200">
                      <Package className="h-3.5 w-3.5 text-sky-400" />
                      已收录安装包（{packages.length}）
                    </span>
                  </div>
                  {packages.length === 0 ? (
                    <div className="text-xs text-slate-500">
                      当前暂无客户端安装包（如 CLI / 自托管 / 扩展或待同步）
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      {packages.map((pkg) => (
                        <div
                          key={pkg.id}
                          className="flex items-center justify-between gap-2 rounded-lg border border-[#1d2532] bg-[#0e131b] px-2.5 py-2 text-[11px]"
                        >
                          <div className="min-w-0">
                            <div className="font-mono-code truncate font-medium text-slate-200">
                              {pkg.fileName}
                            </div>
                            <div className="mt-0.5 text-slate-400">
                              {pkg.version} · {pkg.os}
                              {pkg.arch ? ` ${pkg.arch}` : ''} · {pkg.format} ·{' '}
                              {pkg.sizeLabel}
                            </div>
                          </div>
                          <button
                            type="button"
                            disabled={deletingPkgId === pkg.id}
                            onClick={() => void handleDeletePackage(pkg)}
                            className="shrink-0 rounded-md border border-rose-500/35 bg-rose-500/10 p-1.5 text-rose-300 hover:bg-rose-500/20 disabled:opacity-50"
                            title="移除此安装包记录"
                          >
                            {deletingPkgId === pkg.id ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Trash2 className="h-3.5 w-3.5" />
                            )}
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="flex items-center justify-between border-t border-[#1d2532] bg-[#0b0e14] px-5 py-3">
              <label className="inline-flex items-center gap-2 text-xs text-slate-200">
                <input
                  type="checkbox"
                  checked={form.published}
                  onChange={(e) =>
                    setForm((p) => ({ ...p, published: e.target.checked }))
                  }
                  className="rounded border-slate-600"
                />
                前台已发布（取消勾选则作为草稿下架）
              </label>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-lg border border-[#242e3d] bg-[#131922] px-3.5 py-1.5 text-xs font-medium text-slate-300 hover:text-white"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/50 bg-sky-500/20 px-4 py-1.5 text-xs font-semibold text-sky-100 hover:bg-sky-500/30 disabled:opacity-50"
                >
                  {saving ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Save className="h-3.5 w-3.5" />
                  )}
                  {mode === 'create' ? '保存并创建' : '保存修改'}
                </button>
              </div>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
