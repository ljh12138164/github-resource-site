---
name: OpenPick — 开源软件精选
description: OpenAlternative x Linear Graphite Dark directory with rounded elevated cards, 1px hairline borders, electric blue download actions, and emerald SHA-256/mirror pills.
colors:
  signal: "#2563eb"
  signal-hover: "#3b82f6"
  signal-bg: "#131c31"
  verified: "#10b981"
  verified-text: "#34d399"
  verified-bg: "#07291e"
  paper: "#0b0d10"
  paper-dim: "#12151b"
  surface-focus: "#181c24"
  border-hover: "#384152"
  white: "#ffffff"
  ink: "#f3f4f6"
  ink-muted: "#9ca3af"
  ink-faint: "#232832"
typography:
  display:
    fontFamily: "Phudu, PingFang SC, Microsoft YaHei UI, Microsoft YaHei, Noto Sans CJK SC, system-ui, sans-serif"
    fontSize: "clamp(44px, 7.6vw, 118px)"
    fontWeight: 700
    lineHeight: 0.88
    letterSpacing: "-0.01em"
  headline:
    fontFamily: "Segoe UI, PingFang SC, Microsoft YaHei UI, Microsoft YaHei, system-ui, sans-serif"
    fontSize: "clamp(30px, 3.8vw, 56px)"
    fontWeight: 700
    lineHeight: 1.08
    letterSpacing: "-0.025em"
  title:
    fontFamily: "Segoe UI, PingFang SC, Microsoft YaHei UI, Microsoft YaHei, system-ui, sans-serif"
    fontSize: "clamp(24px, 2.75vw, 42px)"
    fontWeight: 700
    lineHeight: 1.12
    letterSpacing: "-0.02em"
  subheading:
    fontFamily: "Segoe UI, PingFang SC, Microsoft YaHei UI, Microsoft YaHei, system-ui, sans-serif"
    fontSize: "20px"
    fontWeight: 700
    lineHeight: 1.35
    letterSpacing: "-0.01em"
  display-mobile:
    fontFamily: "Phudu, PingFang SC, Microsoft YaHei UI, Microsoft YaHei, Noto Sans CJK SC, system-ui, sans-serif"
    fontSize: "clamp(36px, 10vw, 52px)"
    fontWeight: 700
    lineHeight: 0.88
    letterSpacing: "-0.01em"
  body:
    fontFamily: "PingFang SC, Microsoft YaHei UI, Microsoft YaHei, Noto Sans CJK SC, system-ui, sans-serif"
    fontSize: "16px"
    fontWeight: 500
    lineHeight: 1.5
    letterSpacing: "normal"
  prose:
    fontFamily: "PingFang SC, Microsoft YaHei UI, Microsoft YaHei, Noto Sans CJK SC, system-ui, sans-serif"
    fontSize: "17px"
    fontWeight: 400
    lineHeight: 1.75
    letterSpacing: "normal"
  label:
    fontFamily: "PingFang SC, Microsoft YaHei UI, Microsoft YaHei, Noto Sans CJK SC, system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 600
    lineHeight: 1.4
    letterSpacing: "0.06em"
  caption:
    fontFamily: "JetBrains Mono, PingFang SC, Microsoft YaHei UI, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 500
    lineHeight: 1.5
    letterSpacing: "normal"
  micro:
    fontFamily: "JetBrains Mono, PingFang SC, Microsoft YaHei UI, system-ui, sans-serif"
    fontSize: "12px"
    fontWeight: 500
    lineHeight: 1.4
    letterSpacing: "normal"
  mono:
    fontFamily: "JetBrains Mono, monospace"
    fontSize: "15px"
    fontWeight: 600
    lineHeight: 1.5
    letterSpacing: "normal"
rounded:
  none: "0px"
  sm: "6px"
  md: "8px"
  lg: "10px"
  xl: "12px"
  2xl: "16px"
  full: "9999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "16px"
  lg: "24px"
  xl: "28px"
  header-h: "56px"
  touch-min: "44px"
components:
  button-signal:
    backgroundColor: "{colors.signal}"
    textColor: "{colors.paper}"
    rounded: "{rounded.none}"
    padding: "8px 18px"
    height: "48px"
  button-signal-hover:
    backgroundColor: "{colors.signal-hover}"
  button-official:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.none}"
    padding: "8px 14px"
    height: "44px"
  button-official-hover:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.paper}"
  button-mirror-ready:
    backgroundColor: "{colors.signal}"
    textColor: "{colors.paper}"
    rounded: "{rounded.none}"
    padding: "8px 14px"
    height: "44px"
  button-mirror-ready-hover:
    backgroundColor: "{colors.signal-hover}"
  mirror-status-note:
    backgroundColor: "transparent"
    textColor: "{colors.ink-muted}"
    rounded: "{rounded.none}"
    padding: "5px 10px"
  filter-cell:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.none}"
    padding: "0 12px"
    height: "50px"
  filter-cell-hover:
    backgroundColor: "{colors.paper-dim}"
  filter-cell-active:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.paper}"
  input-ledger:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.none}"
    padding: "10px 14px"
  input-ledger-focus:
    backgroundColor: "{colors.surface-focus}"
  project-avatar:
    backgroundColor: "{colors.white}"
    textColor: "{colors.ink}"
    rounded: "{rounded.none}"
    padding: "6px"
  ledger-row:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.none}"
  ledger-row-hover:
    backgroundColor: "{colors.paper-dim}"
---

# Design System: OSS.INDEX

## Overview

**Creative North Star: "The Uncoated Newsprint Index"**

OSS.INDEX (seed `7e725926`) presents a curated Chinese GitHub open-source software directory as a crisp uncoated newsprint ledger ruled by `1px` ink-black editorial hairlines. Every page runs edge-to-edge on warm `#f7ede9` newsprint without outer SaaS cards, rounded pills, blurred drop shadows, or decorative generated art.

Typography is uniformly smooth across Latin and Chinese scripts: condensed smooth `Phudu` anchors the `OSS.INDEX` wordmark and hero `OPEN SOURCE` title, smooth UI sans (`Segoe UI` / system CJK stack) keeps project titles like `LocalSend`, `Flow Launcher`, and `Notepad4` legible in their original mixed case, and `JetBrains Mono` (`tabular-nums`) aligns row numerals, version tags, counts, and SHA-256 checksums. Each software entry loads its real GitHub owner/project icon directly from GitHub (`https://github.com/<owner>.png?size=256`) inside a bordered white specimen frame with an automatic initial-monogram fallback when offline.

Public visitors see only the public catalog and software detail pages (`软件目录`). Resource maintenance routes (`/admin`, `/api/admin/*`, `/api/mcp`) are removed from public navigation, lazy-loaded only on local loopback origins, and rejected with `404` on remote or proxied requests.

**Key Characteristics:**
- Warm uncoated newsprint canvas ruled edge-to-edge with `1px solid #0b0b0b` architectural hairlines and `1px dashed #a8a8a3` internal mobile dividers
- Uniform smooth typography (`Phudu` display marks, smooth sans software titles and CJK copy, `JetBrains Mono` `tabular-nums`) with zero pixelated fonts
- Direct GitHub project avatars framed cleanly on white `#ffffff` with initial fallback via `ProjectAvatar`
- URL-synchronized live search (`/` shortcut, `Escape` / clear control, 220ms debounce) and full-row navigation to details preserving active filters
- Unambiguous download state hierarchy: `官方发布页` and active `百度网盘` action buttons vs. a compact muted dashed `暂无备用网盘` status caption

## Colors

A single-accent archival palette anchored by uncoated newsprint neutrals and restrained vermilion calls to action.

### Primary
- **Signal Vermilion** (`#d70808`): Reserved for primary `搜索` / Admin submit buttons (`.btn-signal`), ready `百度网盘` action buttons, `2px solid` `:focus-visible` keyboard outlines, text selection background, hover link accents, and alert banners.
- **Signal Vermilion Hover** (`#b60606`): Hover state fill and border shift on `.btn-signal` and active `.btn-mirror` buttons.

### Neutral
- **Uncoated Newsprint** (`#f7ede9`): Base page, header, footer, resting ledger row, input, and secondary button ground.
- **Dimmed Newsprint** (`#efe3de`): Hover surface on clickable ledger rows and resting filter cells, active filter bar strip, and SHA-256 code block ground.
- **Warm Sheet Focus** (`#fffdfb`): Elevated paper highlight inside focused search and form inputs.
- **Crisp Plate White** (`#ffffff`): Clean neutral backing behind transparent or colored external GitHub project logos inside `<ProjectAvatar>`.
- **Editorial Ink** (`#0b0b0b`): All `1px` grid rules, `1.5px`–`2px` borders, primary headings, body text, active filter fill, and inverted outline button hover fills.
- **Muted Archive Ink** (`#5f5f5d`): License metadata, subtitles, section labels, `<dt>` captions, footer notes, draft tags, and `暂无备用网盘` notice text.
- **Faint Rule Ink** (`#a8a8a3`): `1px dashed` dividers inside responsive mobile/tablet rows and pending mirror caption borders.

### Named Rules
**The Rationed Vermilion Rule.** Signal vermilion (`#d70808`) appears solely on primary form submissions, verified available Baidu Netdisk mirror actions, `2px solid` `:focus-visible` focus rings, hover accents, and error banners.

**The Honest Image Ground Rule.** External GitHub project icons sit on `#ffffff` inside a `1px solid #0b0b0b` frame rather than blending onto colored paper or using synthetic generated illustrations, with an inline monogram fallback if offline.

## Typography

**Display Font:** `Phudu` (weight 700, hero & brand wordmark)
**Title Font:** `Segoe UI`, `PingFang SC`, `Microsoft YaHei UI`, `Microsoft YaHei`, `system-ui`, `sans-serif` (mixed-case software titles & page headings)
**Body Font:** `PingFang SC`, `Microsoft YaHei UI`, `Microsoft YaHei`, `Noto Sans CJK SC`, `system-ui`, `sans-serif`
**Mono Font:** `JetBrains Mono` (400/600, `tabular-nums`)

**Character:** Every glyph across Latin titles, technical figures, and Chinese prose uses smooth anti-aliased outlines so technical case (`LocalSend`, `macOS`, `v26.10r6392`) and dense metadata scan effortlessly without pixel staircasing.

### Hierarchy
- **Display** (`Phudu` 700, `clamp(44px, 7.6vw, 118px)`, `clamp(36px, 10vw, 52px)` below `720px`, line-height `0.88`, tracking `-0.01em`): Stacked `OPEN SOURCE` hero headline and `OSS.INDEX` masthead mark (`clamp(26px, 2.8vw, 40px)`).
- **Headline** (700, `clamp(30px, 3.8vw, 56px)`, line-height `1.08`, tracking `-0.025em`): Detail software heading (`detail-title`), 404 heading, and local admin heading.
- **Title** (700, `clamp(24px, 2.75vw, 42px)`, line-height `1.12`, tracking `-0.02em`): Catalog row titles (`LocalSend`, `Flow Launcher`, `Notepad4`).
- **Body** (500, `16px` base, `14px`–`20px` fluid summaries, `17px` Detail copy with `1.75` line-height and `62ch`–`68ch` max width): Concise, natural Chinese UI summaries and instructions.
- **Label** (600–700, `13px`–`15px`, tracking `0.06em` on section titles): Section headers (`使用说明`, `外链点击`, `文件校验`, `项目说明`), form labels, and `<dt>` labels.
- **Mono** (`JetBrains Mono` 400/600, `tabular-nums`, `13px`–`28px` and `36px` Detail counter): Ledger row numbers (`01`, `02`, `03`), versions, licenses, category counts, click counters, and SHA-256 digests.

### Named Rules
**The Uniform Smoothness Rule.** Jaggies and synthetic pixel fonts are omitted; geometric display (`Phudu`), clean mixed-case sans titles, and `tabular-nums` monospace (`JetBrains Mono`) share smooth rendering across all screen densities.

## Layout

Built with Tailwind CSS v4 (`@tailwindcss/vite`, `@theme`, `@layer components`, `--breakpoint-ledger: 900px`):

- **Public Header & Footer**: Single `min-h-[56px]` top band (`OSS.INDEX` + `开源软件精选` on left, public `软件目录` link on right; admin route excluded from public chrome). Footer aligns left/right disclaimers above `1px solid #0b0b0b`.
- **Catalog Split Hero (`/` above the fold)**: Above `1180px`, `44% / 56%` 2-column grid divided by a `1px` vertical rule (`OPEN SOURCE` + intro left; search form with `/` focus + `清空` button + 4-cell category matrix right). Stacks vertically below `1181px` (`2x2` category matrix at `<=720px`).
- **Clickable Ledger Rows**: Each row navigates directly to `/software/:slug` when clicked outside download controls and text selections:
  - *Desktop (`>=1181px`)*: 5 columns (`72px` index | `minmax(0,1fr)` `ProjectAvatar` + title + `查看说明 →` cue + summary | `170px` version/license | `270px` category · platform | `230px` actions).
  - *Tablet (`900px–1180px`)*: 4 columns, 2-row compact grid (`56px` | `minmax(0,1fr)` | `205px` version/license over category · platform | `215px` actions).
  - *Mobile (`<900px`)*: Single-column stack with `1px dashed #a8a8a3` cell separators.
- **Detail Sheet (`/software/:slug`)**: Breadcrumb bar preserving previous search/filter state (`返回目录`), `minmax(0,1fr) / 340px` hero (`ProjectAvatar` + title + summary | download actions rail), 4-cell spec `<dl>` with clickable category filter link, and `68ch` prose beside `340px` verification sidebar.

## Elevation & Depth

Zero-shadow `0px` editorial grid design. Hierarchy relies exclusively on `1px solid #0b0b0b` rules, `1px dashed #a8a8a3` subordinate row separators, tonal newsprint steps (`#f7ede9` -> `#efe3de` -> `#fffdfb`), solid `#0b0b0b` ink inversions, and crisp `2px solid #d70808` `:focus-visible` keyboard outlines (`outline-offset: 2px`).

### Named Rules
**The Zero-Blur Ledger Rule.** Drop shadows, Gaussian blurs, and translucent scrims remain banned across all components.

## Shapes

Every layout cell, button, input, status tag, and icon frame keeps **sharp `0px` corners**. Custom action icons (`ArrowOutIcon`, `ArrowBackIcon`, `CopyIcon`, `CheckIcon`) use `strokeLinecap="square"` and `strokeLinejoin="miter"`.

## Components

### Buttons
- **Signal Primary CTA** (`button-signal`): Solid `#d70808` rectangle (`border: 2px solid #0b0b0b`, `padding: 8px 18px`, `48px`–`62px` height); shifts to `#b60606` on hover and `translate(1px, 1px)` in `120ms ease-out` on active press.
- **Official Release Button** (`button-official`): `1.5px solid #0b0b0b`, `#f7ede9` fill, `44px` min-height; inverts to `#0b0b0b` / `#f7ede9` on hover.
- **Baidu Mirror Ready Button** (`button-mirror-ready`): `1.5px solid #d70808`, `#d70808` fill with `#f7ede9` text, shifting to `#b60606` on hover.
- **Secondary Outline Button** (`button-outline`): Used for `GitHub 仓库`, `重试`, `清空筛选`, and `回到软件目录`; `1.5px solid #0b0b0b` inverting cleanly on hover.

### Chips & Media
- **Pending Netdisk Note** (`mirror-status-note`): Subtle `13px` non-interactive `1px dashed #a8a8a3` caption (`暂无备用网盘`, `aria-disabled="true"`), clearly lighter than clickable `44px` download buttons.
- **GitHub Project Avatar** (`project-avatar`): White `#ffffff` `1px solid #0b0b0b` square frame (`64px`–`88px` in Catalog, `72px`–`96px` in Detail) rendering `https://github.com/<owner>.png?size=256` with `object-contain` and an automatic initial-monogram fallback.
- **Category Matrix Filter** (`filter-cell`): `50px` tall `1px`-bordered filter buttons showing Chinese category label and `tabular-nums` count, inverting solid `#0b0b0b` / `#f7ede9` when selected.

### Inputs & Navigation
- **Hero Search Input**: Preserves `?q=` and `?category=` in URL query params via `useSearchParams`, debounces typing at `220ms`, focuses cleanly on `/` without injecting a stray slash character, provides an inline `清空` button, and clears on `Escape`.
- **Single-Link Public Masthead**: Exposes `软件目录` publicly while keeping local catalog maintenance strictly off public navigation.

## Do's and Don'ts

### Do:
- **Do** keep typography smooth (`Phudu`, smooth sans UI fonts, and `JetBrains Mono`) and preserve exact technical casing (`LocalSend`, `Notepad4`, `Apache-2.0`).
- **Do** source project logos dynamically from the item's `repositoryUrl` via `<ProjectAvatar>` with an error fallback, keeping zero synthetic illustrations.
- **Do** keep `/admin`, `/api/admin/*`, and `/api/mcp` absent from public navigation and restricted to non-proxied loopback requests unless explicitly configured.
- **Do** distinguish active download buttons from the compact dashed `暂无备用网盘` caption, preserve URL search state when entering Detail, and report clipboard/network failures explicitly.

### Don't:
- **Don't** add pixel/bitmap fonts, decorative generated images, blurred shadows, rounded corners, or unverified metrics (fake download counts, stars, commissions, or scan badges).
- **Don't** expose internal token env variable names, auth headers, or MCP endpoints in frontend markup.
- **Don't** suppress `:focus-visible` outlines (`outline: none`) or drop full-row hover/click parity.
