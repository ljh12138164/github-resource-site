import type {
  WorkerSoftwareCreateInput,
  WorkerSoftwareDetailResponse,
  WorkerSoftwareListQuery,
  WorkerSoftwareListResponse,
  WorkerSoftwarePatchInput,
} from '@openpick/shared/worker';
import type { Software } from '@openpick/shared/software';
import {
  githubOwnerAvatarInfo,
  rehostImageUrlViaServer,
  rehostReadmeImagesViaServer,
} from '@openpick/worker-core/media-rehost';

export interface CatalogClientConfig {
  siteUrl?: string;
  workerToken?: string;
  fetchImpl?: typeof fetch;
  /** 保存软件前自动在桌面端下载外链截图/头像并上传到服务端 `/api/worker/media`（R2 WebP） */
  rehostMedia?: boolean;
  r2PublicUrl?: string;
}

export interface InspectedGithubRepo {
  owner: string;
  name: string;
  fullName: string;
  slug: string;
  repositoryUrl: string;
  officialUrl: string;
  description: string;
  license: string;
  stars: number;
  version: string;
  platform: string;
  summary: string;
}

function resolveRemoteCredentials(cfg?: CatalogClientConfig): {
  siteUrl: string;
  workerToken: string;
  fetchImpl: typeof fetch;
} {
  const siteUrl = (cfg?.siteUrl ?? process.env.SITE_URL ?? '')
    .trim()
    .replace(/\/+$/, '');
  const workerToken = (
    cfg?.workerToken ??
    process.env.WORKER_TOKEN ??
    ''
  ).trim();
  if (!siteUrl) {
    throw new Error('缺少 SITE_URL 配置，无法连接线上后台管理接口');
  }
  if (!workerToken) {
    throw new Error('缺少 WORKER_TOKEN 配置，无法鉴权线上后台管理接口');
  }
  return { siteUrl, workerToken, fetchImpl: cfg?.fetchImpl ?? fetch };
}

function parseErrorBody(
  rawText: string,
  status: number,
  pathname: string,
): string {
  try {
    const parsed = JSON.parse(rawText) as {
      error?: string;
      issues?: Array<{ path?: Array<string | number>; message?: string }>;
    };
    if (parsed.issues?.length) {
      const first = parsed.issues[0];
      const field = first?.path?.length ? `${first.path.join('.')}: ` : '';
      return `${parsed.error || '数据校验失败'}（${field}${first?.message || ''}）`;
    }
    if (parsed.error) {
      if (
        status === 404 &&
        parsed.error === '接口不存在' &&
        pathname.startsWith('/api/worker/software')
      ) {
        return '线上服务端尚未部署最新的 /api/worker/software 管理接口，请先推送并部署 apps/web 后重试';
      }
      return parsed.error;
    }
  } catch {
    // non-json error response
  }
  if (status === 401 || status === 403) {
    return `WORKER_TOKEN 鉴权失败（HTTP ${status}）`;
  }
  if (status === 404 && pathname.startsWith('/api/worker/software')) {
    return '线上服务端尚未部署最新的 /api/worker/software 管理接口，请先推送并部署 apps/web 后重试';
  }
  return `请求 ${pathname} 失败（HTTP ${status}）`;
}

async function requestWorkerJson<T>(
  pathname: string,
  init: RequestInit & {
    query?: Record<string, string | number | undefined>;
  } = {},
  cfg?: CatalogClientConfig,
): Promise<T> {
  const { siteUrl, workerToken, fetchImpl } = resolveRemoteCredentials(cfg);
  const url = new URL(`${siteUrl}${pathname}`);
  if (init.query) {
    for (const [k, v] of Object.entries(init.query)) {
      if (v !== undefined && v !== '') {
        url.searchParams.set(k, String(v));
      }
    }
  }

  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${workerToken}`);
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetchImpl(url, {
    ...init,
    headers,
    signal: AbortSignal.timeout(20_000),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(parseErrorBody(text, res.status, pathname));
  }
  return JSON.parse(text) as T;
}

export async function listCatalogSoftware(
  query?: WorkerSoftwareListQuery,
  cfg?: CatalogClientConfig,
): Promise<WorkerSoftwareListResponse> {
  return requestWorkerJson<WorkerSoftwareListResponse>(
    '/api/worker/software',
    {
      method: 'GET',
      query: {
        q: query?.q,
        published: query?.published,
        mirror: query?.mirror,
        limit: query?.limit,
      },
    },
    cfg,
  );
}

export async function getCatalogSoftware(
  id: number,
  cfg?: CatalogClientConfig,
): Promise<WorkerSoftwareDetailResponse> {
  return requestWorkerJson<WorkerSoftwareDetailResponse>(
    `/api/worker/software/${id}`,
    { method: 'GET' },
    cfg,
  );
}

export async function createCatalogSoftware(
  input: WorkerSoftwareCreateInput,
  cfg?: CatalogClientConfig,
): Promise<{ item: Software }> {
  let payload: WorkerSoftwareCreateInput = input;
  if (cfg?.rehostMedia) {
    const { siteUrl, workerToken } = resolveRemoteCredentials(cfg);
    // Keep the normal desktop's single attempt; opt-in throttling uses the shared retry path.
    const fetchImpl = cfg.fetchImpl ?? (process.env.WORKER_MEDIA_LIMIT_CONCURRENCY === '1' ? undefined : fetch);
    const r2PublicUrl = cfg.r2PublicUrl ?? 'https://media.ljhboard.cn';
    const ownerInfo = githubOwnerAvatarInfo(input.repositoryUrl);
    const [rehostedPreview, rehostedAvatar, readmeRes] = await Promise.all([
      input.previewImageUrl?.trim()
        ? rehostImageUrlViaServer({
            sourceUrl: input.previewImageUrl,
            kind: 'snapshot',
            keyHint: input.slug,
            siteUrl,
            workerToken,
            r2PublicUrl,
            fetchImpl,
          })
        : Promise.resolve(null),
      !input.avatarUrl?.trim() && ownerInfo
        ? rehostImageUrlViaServer({
            sourceUrl: ownerInfo.url,
            kind: 'avatar',
            keyHint: ownerInfo.owner,
            siteUrl,
            workerToken,
            r2PublicUrl,
            fetchImpl,
          })
        : input.avatarUrl?.trim()
          ? rehostImageUrlViaServer({
              sourceUrl: input.avatarUrl,
              kind: 'avatar',
              keyHint: ownerInfo?.owner ?? input.slug,
              siteUrl,
              workerToken,
              r2PublicUrl,
              fetchImpl,
            })
          : Promise.resolve(null),
      input.readme?.trim()
        ? rehostReadmeImagesViaServer({
            readme: input.readme,
            repositoryUrl: input.repositoryUrl,
            slug: input.slug,
            siteUrl,
            workerToken,
            r2PublicUrl,
            fetchImpl,
          })
        : Promise.resolve(null),
    ]);
    payload = {
      ...input,
      ...(rehostedPreview ? { previewImageUrl: rehostedPreview } : {}),
      ...(rehostedAvatar ? { avatarUrl: rehostedAvatar } : {}),
      ...(readmeRes && readmeRes.replacedCount > 0 ? { readme: readmeRes.readme } : {}),
    };
  }
  return requestWorkerJson<{ item: Software }>(
    '/api/worker/software',
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
    cfg,
  );
}

export async function updateCatalogSoftware(
  id: number,
  patch: WorkerSoftwarePatchInput,
  cfg?: CatalogClientConfig,
): Promise<{ item: Software }> {
  let payload: WorkerSoftwarePatchInput = patch;
  if (cfg?.rehostMedia && (patch.previewImageUrl || patch.avatarUrl || patch.repositoryUrl || patch.readme)) {
    const { siteUrl, workerToken } = resolveRemoteCredentials(cfg);
    // Keep the normal desktop's single attempt; opt-in throttling uses the shared retry path.
    const fetchImpl = cfg.fetchImpl ?? (process.env.WORKER_MEDIA_LIMIT_CONCURRENCY === '1' ? undefined : fetch);
    const r2PublicUrl = cfg.r2PublicUrl ?? 'https://media.ljhboard.cn';
    const ownerInfo = patch.repositoryUrl ? githubOwnerAvatarInfo(patch.repositoryUrl) : null;
    const avatarSource = patch.avatarUrl?.trim() || ownerInfo?.url || '';
    const [rehostedPreview, rehostedAvatar, readmeRes] = await Promise.all([
      patch.previewImageUrl?.trim()
        ? rehostImageUrlViaServer({
            sourceUrl: patch.previewImageUrl,
            kind: 'snapshot',
            keyHint: patch.slug ?? `software-${id}`,
            siteUrl,
            workerToken,
            r2PublicUrl,
            fetchImpl,
          })
        : Promise.resolve(null),
      avatarSource
        ? rehostImageUrlViaServer({
            sourceUrl: avatarSource,
            kind: 'avatar',
            keyHint: ownerInfo?.owner ?? patch.slug ?? `software-${id}`,
            siteUrl,
            workerToken,
            r2PublicUrl,
            fetchImpl,
          })
        : Promise.resolve(null),
      patch.readme?.trim() && patch.repositoryUrl
        ? rehostReadmeImagesViaServer({
            readme: patch.readme,
            repositoryUrl: patch.repositoryUrl,
            slug: patch.slug ?? `software-${id}`,
            siteUrl,
            workerToken,
            r2PublicUrl,
            fetchImpl,
          })
        : Promise.resolve(null),
    ]);
    payload = {
      ...patch,
      ...(rehostedPreview ? { previewImageUrl: rehostedPreview } : {}),
      ...(rehostedAvatar ? { avatarUrl: rehostedAvatar } : {}),
      ...(readmeRes && readmeRes.replacedCount > 0 ? { readme: readmeRes.readme } : {}),
    };
  }
  return requestWorkerJson<{ item: Software }>(
    `/api/worker/software/${id}`,
    {
      method: 'PATCH',
      body: JSON.stringify(payload),
    },
    cfg,
  );
}

export async function deleteCatalogSoftware(
  id: number,
  cfg?: CatalogClientConfig,
): Promise<{ ok: true; id: number; slug: string }> {
  return requestWorkerJson<{ ok: true; id: number; slug: string }>(
    `/api/worker/software/${id}`,
    { method: 'DELETE' },
    cfg,
  );
}

export async function deleteCatalogSoftwarePackage(
  id: number,
  packageId: number,
  cfg?: CatalogClientConfig,
): Promise<{ ok: true; id: number; fileName: string }> {
  return requestWorkerJson<{ ok: true; id: number; fileName: string }>(
    `/api/worker/software/${id}/packages/${packageId}`,
    { method: 'DELETE' },
    cfg,
  );
}

export function parseGithubRepoInput(
  raw: string,
): { owner: string; name: string } | null {
  const trimmed = raw
    .trim()
    .replace(/\/+$/, '')
    .replace(/\.git$/i, '');
  if (!trimmed) return null;
  const direct = trimmed.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/);
  if (direct) return { owner: direct[1]!, name: direct[2]! };
  try {
    const url = new URL(trimmed);
    if (url.hostname.toLowerCase() !== 'github.com') return null;
    const segs = url.pathname.split('/').filter(Boolean);
    if (segs.length >= 2) {
      return { owner: segs[0]!, name: segs[1]! };
    }
  } catch {
    return null;
  }
  return null;
}

/** 复用线上 `/api/repositories/inspect`（及可选 GitHub API）快速预填新增软件表单 */
export async function inspectGithubRepositoryForAdmin(
  rawRepo: string,
  cfg?: CatalogClientConfig,
): Promise<InspectedGithubRepo> {
  const parsed = parseGithubRepoInput(rawRepo);
  if (!parsed) {
    throw new Error(
      '请输入有效的 GitHub 仓库（如 owner/repo 或完整 https://github.com/owner/repo）',
    );
  }
  const { siteUrl, fetchImpl } = resolveRemoteCredentials(cfg);
  const res = await fetchImpl(`${siteUrl}/api/repositories/inspect`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ owner: parsed.owner, name: parsed.name }),
    signal: AbortSignal.timeout(15_000),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(
      parseErrorBody(text, res.status, '/api/repositories/inspect'),
    );
  }
  const data = JSON.parse(text) as {
    repository: {
      owner: string;
      name: string;
      fullName: string;
      url: string;
    };
  };

  // 若本地配置了 GITHUB_TOKEN（或匿名可用），顺手补全简介/协议/星标/最新版本
  let description = '';
  let license = 'MIT';
  let stars = 0;
  let version = 'latest';
  let officialUrl = `${data.repository.url}/releases`;

  try {
    const ghHeaders: Record<string, string> = {
      'User-Agent': 'oss-index',
      Accept: 'application/vnd.github+json',
    };
    const token = process.env.GITHUB_TOKEN?.trim();
    if (token) ghHeaders.Authorization = `Bearer ${token}`;
    const ghRes = await fetchImpl(
      `https://api.github.com/repos/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.name)}`,
      { headers: ghHeaders, signal: AbortSignal.timeout(10_000) },
    );
    if (ghRes.ok) {
      const repoJson = (await ghRes.json()) as {
        description?: string | null;
        stargazers_count?: number;
        license?: { spdx_id?: string | null } | null;
        homepage?: string | null;
      };
      description = (repoJson.description ?? '').trim();
      stars = repoJson.stargazers_count ?? 0;
      const spdx = (repoJson.license?.spdx_id ?? '').trim();
      if (spdx && spdx !== 'NOASSERTION') license = spdx;
      const homepage = (repoJson.homepage ?? '').trim();
      if (/^https:\/\//i.test(homepage)) officialUrl = homepage;
    }

    const relRes = await fetchImpl(
      `https://api.github.com/repos/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.name)}/releases/latest`,
      { headers: ghHeaders, signal: AbortSignal.timeout(10_000) },
    );
    if (relRes.ok) {
      const relJson = (await relRes.json()) as {
        tag_name?: string;
        html_url?: string;
      };
      if (relJson.tag_name) version = relJson.tag_name;
      if (relJson.html_url && /^https:\/\//i.test(relJson.html_url)) {
        officialUrl = relJson.html_url;
      }
    }
  } catch {
    // 补充元信息失败不阻断表单预填
  }

  const slug = data.repository.name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);

  return {
    owner: data.repository.owner,
    name: data.repository.name,
    fullName: data.repository.fullName,
    slug: slug || 'software',
    repositoryUrl: data.repository.url,
    officialUrl,
    description: description || `${data.repository.fullName} 开源软件项目`,
    summary: (description || `${data.repository.name} 开源软件`).slice(0, 190),
    license,
    stars,
    version,
    platform: 'Windows / macOS',
  };
}
