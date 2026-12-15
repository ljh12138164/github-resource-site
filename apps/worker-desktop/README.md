# OpenPick Worker desktop

The existing Electron app remains the default. The native macOS Tauri 2
version is opt-in while it is tested on macOS.

On an Apple Silicon or Intel Mac, install the Xcode Command Line Tools,
Rust 1.92 or newer, Node/pnpm and Bun. Run `pnpm install --frozen-lockfile` from the
repository root, then:

- `pnpm --filter @openpick/worker-desktop tauri:dev` to start development mode.
- `pnpm --filter @openpick/worker-desktop tauri:build` to create the local
  unsigned app and DMG. Build natively on each architecture; universal builds
  are not supported. No Bun installation is required on the recipient Mac.

The Tauri build does not embed .env files. Set the worker environment in
`~/.config/openpick/worker.env` (restrict permissions to your account) or
supply it from the launch environment. The Tauri app keeps its own settings,
review cache and SQLite history under the macOS application-data directory for
`cn.openpick.worker`. Quit the Electron Worker before starting the Tauri
Worker against the same catalog. The Tauri preview has no sleep-prevention
assertion; use Electron if you rely on that behavior for unattended sweeps.

Check start/stop, one-off sweeps, restart/settings persistence, tray
hide/reopen/quit, catalog editing, and any locally used media-processing
configuration before switching. Native local WebP encoding is not yet
verified in the bundled sidecar; the existing server-side rehost fallback
remains available. Compare total app, WebView, and sidecar memory
against Electron on the same Mac and workload before attributing savings to the
migration.

Catalog upload commands allow 10 minutes by default. When launching the app
from a shell, set `OPENPICK_CATALOG_UPLOAD_TIMEOUT_SECS` (clamped to 60–1800)
to override that wait. A timeout does not cancel the running Worker or replay
the change. Refresh and check whether the catalog change took effect before
retrying.
