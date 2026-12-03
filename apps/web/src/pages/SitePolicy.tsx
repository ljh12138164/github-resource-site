import { ArrowLeft, FileCheck2, GitBranch, ShieldCheck } from "lucide-react";
import { Link } from "react-router-dom";

export default function SitePolicy() {
  return (
    <section className="max-w-[820px] w-full mx-auto px-6 max-[720px]:px-4 py-12 sm:py-16 flex flex-col gap-8">
      <div className="flex flex-col gap-2 pb-5 border-b border-ink-faint">
        <div className="inline-flex items-center gap-2 text-xs font-mono text-ink-muted">
          <span className="led-dot" aria-hidden="true" />
          <span>关于与收录说明</span>
        </div>
        <h1 className="detail-title m-0 font-bold text-ink">软架 SoftRack 收录原则与下载校验说明</h1>
        <p className="m-0 text-sm text-ink-muted leading-relaxed">
          软架 SoftRack 致力于整理持续维护的 GitHub 开源桌面与跨端软件，提供中文功能导读、平台匹配与国内网盘镜像下载。
        </p>
      </div>

      <div className="grid grid-cols-1 gap-4">
        <article className="rounded-2xl border border-ink-faint bg-paper-dim p-5 flex flex-col gap-2">
          <div className="flex items-center gap-2 text-sm font-bold text-ink">
            <GitBranch size={16} className="text-signal shrink-0" aria-hidden="true" />
            <h2 className="m-0 text-sm font-bold text-ink">收录与编辑原则</h2>
          </div>
          <p className="m-0 text-xs sm:text-sm text-ink-muted leading-relaxed">
            站内收录的软件均来自公开的 GitHub 开源项目。中文介绍与功能概要基于项目仓库说明、原版 README 及发行版更新日志整理，软件版权与开源许可归属各项目原作者。
          </p>
        </article>

        <article className="rounded-2xl border border-ink-faint bg-paper-dim p-5 flex flex-col gap-2">
          <div className="flex items-center gap-2 text-sm font-bold text-ink">
            <ShieldCheck size={16} className="text-verified-text shrink-0" aria-hidden="true" />
            <h2 className="m-0 text-sm font-bold text-ink">下载源与校验说明</h2>
          </div>
          <p className="m-0 text-xs sm:text-sm text-ink-muted leading-relaxed">
            详情页中的官方直链指向对应项目的 GitHub Releases 页面或发布资产；国内网盘镜像同步自对应发布版本，保持原包分发。部分安装包提供的 SHA-256 校验值可用于本地完整性核对，建议重要场景下对照原仓库发布页信息一并确认。
          </p>
        </article>

        <article className="rounded-2xl border border-ink-faint bg-paper-dim p-5 flex flex-col gap-2">
          <div className="flex items-center gap-2 text-sm font-bold text-ink">
            <FileCheck2 size={16} className="text-ink shrink-0" aria-hidden="true" />
            <h2 className="m-0 text-sm font-bold text-ink">资料更新与勘误说明</h2>
          </div>
          <p className="m-0 text-xs sm:text-sm text-ink-muted leading-relaxed">
            站内展示的“资料更新于”日期代表该软件条目最近一次同步整理的时间。如遇版本更新滞后、镜像链接失效或信息标注偏差，请以软件详情页标注的 GitHub 原仓库为准。
          </p>
        </article>
      </div>

      <div>
        <Link
          to="/catalog"
          className="keycap-secondary inline-flex items-center gap-2 h-10 px-4 rounded-xl text-sm font-semibold text-ink"
        >
          <ArrowLeft size={15} aria-hidden="true" />
          <span>浏览软件目录</span>
        </Link>
      </div>
    </section>
  );
}
