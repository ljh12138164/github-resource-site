# OpenPick Worker desktop

The macOS desktop app uses Tauri 2 with a bundled Bun sidecar.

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
`cn.openpick.worker`. On first launch without settings, it imports the previous
OpenPick Worker desktop settings. The original files remain untouched.
The app does not prevent system sleep.

Catalog upload commands allow 10 minutes by default. When launching the app
from a shell, set `OPENPICK_CATALOG_UPLOAD_TIMEOUT_SECS` (clamped to 60–1800)
to override that wait. A timeout does not cancel the running Worker or replay
the change. Refresh and check whether the catalog change took effect before
retrying.
