---
name: SoftRack — Modular Instrument Rack
description: Tactile hardware-instrument directory system (seed 5d868225) in dual Anodized Charcoal Dark and Brushed Warm Aluminum Light themes with machined keycap controls, safety-orange primary actions, amber Star readouts, and emerald hardware status LEDs.
colors:
  signal: "#ff5a1f"
  signal-hover: "#ff6e3a"
  signal-bg: "rgba(255, 90, 31, 0.13)"
  verified: "#16a34a"
  verified-text: "#4ade80"
  verified-bg: "rgba(22, 163, 74, 0.14)"
  star: "#f59e0b"
  paper: "#121316"
  paper-dim: "#181a1f"
  surface-focus: "#22252c"
  well: "#0c0d10"
  border-hover: "rgba(243, 239, 230, 0.2)"
  ink: "#f3efe6"
  ink-muted: "#969aa3"
  ink-faint: "rgba(243, 239, 230, 0.09)"
  light-paper: "#eceae4"
  light-paper-dim: "#f6f4ef"
  light-ink: "#17191e"
  light-signal: "#e84e1b"
typography:
  display:
    fontFamily: "Phudu, PingFang SC, Microsoft YaHei UI, Microsoft YaHei, Noto Sans CJK SC, system-ui, sans-serif"
    fontSize: "clamp(18px, 2vw, 24px)"
    fontWeight: 700
    lineHeight: 1.1
    letterSpacing: "-0.01em"
  headline:
    fontFamily: "Segoe UI, PingFang SC, Microsoft YaHei UI, Microsoft YaHei, system-ui, sans-serif"
    fontSize: "clamp(32px, 4.1vw, 52px)"
    fontWeight: 700
    lineHeight: 1.1
    letterSpacing: "-0.03em"
  title:
    fontFamily: "Segoe UI, PingFang SC, Microsoft YaHei UI, Microsoft YaHei, system-ui, sans-serif"
    fontSize: "clamp(24px, 3vw, 34px)"
    fontWeight: 700
    lineHeight: 1.15
    letterSpacing: "-0.025em"
  body:
    fontFamily: "PingFang SC, Microsoft YaHei UI, Microsoft YaHei, Noto Sans CJK SC, system-ui, sans-serif"
    fontSize: "15.5px"
    fontWeight: 400
    lineHeight: 1.72
  mono:
    fontFamily: "JetBrains Mono, monospace"
    fontSize: "13px"
    fontWeight: 600
    lineHeight: 1.5
---

# Design System: SoftRack — Modular Instrument Rack

**Seed Key:** `5d868225`

## Overview

SoftRack frames a curated Chinese GitHub open-source desktop & cross-platform software directory as a **Modular Instrument Rack** — anodized matte hardware panels, recessed display wells for live software snapshots, machined keycaps with physical press travel, safety-orange primary actions, amber Star telemetry, and emerald status LEDs.

The system ships with seamless **Dark / Light / System** switching via CSS custom properties (`html[data-theme="dark" | "light"]`) with a zero-flash SSR head script:
- **Dark (Anodized Matte Charcoal)**: `#121316` chassis, `#181a1f` rack modules, `#0c0d10` recessed wells, `#f3efe6` warm ivory ink, `#ff5a1f` safety orange.
- **Light (Brushed Warm Aluminum)**: `#eceae4` chassis, `#f6f4ef` elevated modules, `#dfdcd3` recessed wells, `#17191e` carbon ink, `#e84e1b` signal orange.

## Core Signatures

1. **Machined Keycap Controls (`.keycap-primary`, `.keycap-secondary`, `.channel-key`)**: Subtle top specular rim (`inset 0 1px 0`), physical bottom lip, and tactile `translateY(1.5px–2px)` depress on `:active`. Active channel switcher keys light an orange under-bar LED (`#ff5a1f`).
2. **Hardware Telemetry & Leader-Line Specs**: Homepage telemetry pairs emerald status LED dots (`.led-dot`) with `JetBrains Mono` `tabular-nums`; directory cards and detail sidebars use hairline leader-lines (`.leader-line`) connecting labels to Stars, versions/activity, and licenses.
3. **Clean Route Separation**:
   - `/` (`Home.tsx`): GSAP-orchestrated landing hero split by a `1px` center seam (headline + machined CTAs + telemetry left; clean live software snapshot showcase with numbered channel switchers right), horizontal-banded capability modules, and curated high-star preview. No search wall on `/`.
   - `/catalog` (`Catalog.tsx`): Dedicated search, 3-column faceted filter panel (`软件分类` / `适用平台` / `功能标签`), sort dropdown (`综合推荐` / `Star 最多` / `最近活跃` / `点击最多`), and 3-column card grid.
   - `/software/:slug` (`Detail.tsx`): Breadcrumb, unified smart device-matched download card, 16:10 framed UI snapshot with fullscreen lightbox, tabbed `AI 中文概要 / 全部安装包 / 原版 README`, sticky mini action bar, and sticky GitHub Stats sidebar.
