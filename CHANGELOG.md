# Changelog

All notable changes to `@qingfeng155/dsh-checkup` will be documented in this file.

## [0.4.4] - 2027-01-01

### Added
- **Read-Only `cordis.patch.yml` Blind-Spot Warning in Bisect (`src/core/bisect.js`, `src/core/dsh-env.js`, `src/cli/index.js`)**: `bisect start` now inspects top-level `cordis.patch.yml` entries (ignoring nested config items, official `@deepseek-ai/*` packages, already-bundled plugins, and effectively `disabled: true` entries) and surfaces active untracked third-party mounts with line numbers during `bisect start`, `inconclusive` outcomes, and empty-candidate errors—without mutating YAML syntax.

## [0.4.3] - 2026-12-30

### Added
- **Diagnostic Pipeline Skeleton & Smooth Rescan UX (`src/client/index.js`)**: Replaced the empty initial loading screen with a 4-stage diagnostic pipeline indicator (`security` → `conflict` → `budget` → `hygiene`) and height-matched skeleton cards; rescanning or switching profiles now preserves the existing report without flashing blank while displaying a streaming scan beam.
- **Bisect Culprit History Retention (`src/core/bisect.js`)**: `bisect reset` now automatically archives the resolved session summary (culprit package, step count, status, and timestamp) into `bisect-history.json` (retaining the latest 10 entries, fail-safe on read-only disks) before clearing `bisect-state.json`. Added `dsh-checkup bisect history` (alias `log`), automatic last-culprit reminder in `bisect status`, and an inline memo in the Settings UI rescue card.
- **Documentation**: Added community acknowledgments section in `README.md` and `README.en.md`.

## [0.4.2] - 2026-12-28

### Added
- **Last-Scan Diff Comparison (`src/core/history.js`)**: Automatically persists a compact, path-free checkup summary per profile under `~/.dsh/checkup-history/<profile>.json` and computes structured deltas on subsequent scans (`overallDelta`, per-category `categoryDeltas`, `addedIssues`, `resolvedIssueIds`, `diskBytesDelta`, and `estimatedTokensDelta`). Displayed in Settings UI (score delta pill, per-category delta badges, and `新增` tags on newly introduced issues), CLI output, and Markdown reports; supports `--no-history` / `saveHistory: false`.
- **4-Line Shareable Summary (`formatShareSummary`)**: Added compact redacted score summary for chat/community sharing via Settings UI（「复制晒分摘要」）, CLI `--share`, and Host `GET /api/dsh-checkup/share`.
- **Minimal Settings UI Footer**: Added a subtle single-line footer with current version, false-positive/feedback link, and GitHub repository link.

### Fixed
- **DSH `0.4.x+` Compatibility (`engines.dsh`)**: Removed the `<0.4.0-0` ceiling in both `engines.dsh` and `dsh.engines.dsh` (now `>=0.2.3`) so `dsh-checkup` stays compatible with DSH `0.4.0-rc.1` and newer releases without triggering false incompatibility warnings in `dshmarket`.
- **Official DSH Route Admission (`connection.admit`)**: Wired `ctx.inject(['connection', 'connection.authentication'], ...)` into `src/host/index.js` so `/api/dsh-checkup/*` runs through the host's official `connection.admit` / `connection.requestRejection` gate (fail-closed) in addition to loopback, `Origin` / `dsh-app://`, `Sec-Fetch-Site`, and `X-DSH-Checkup-Intent: write` checks.
- **Dynamic Fallback Version in Markdown Reports**: Replaced the residual hardcoded `'0.4.0'` fallback in `src/core/markdown-report.js` with dynamic `package.json` version resolution.

## [0.4.1] - 2026-12-28

### Changed
- **Minimum DSH Host Version (`>= 0.2.3`)**: Raised `engines.dsh` and `dsh.engines.dsh` to `>=0.2.3 <0.3.0 || >=0.3.0-rc.1 <0.4.0-0` so `/api/dsh-checkup/*` routes always run behind DSH's built-in host route admission layer (in addition to loopback, `Origin` / `dsh-app://`, `Sec-Fetch-Site`, and `X-DSH-Checkup-Intent: write` checks).

## [0.4.0] - 2026-12-24

### Added
- **Offline CLI Bisect (`src/core/bisect.js`)**: Snapshot-backed binary-search state machine (`bisect start|good|bad|status|reset [--exclude] [--disable-culprit]`) to isolate runtime-faulty third-party plugins and pairwise interaction conflicts in $O(\log N)$ steps.
- **Redacted Markdown Report (`src/core/markdown-report.js`)**: Automatically masks `$DSH_HOME`, home directories, Windows/POSIX usernames, and common API tokens (`sk-`, `ghp_`, `github_pat_`, `xox*-`). Exposed via CLI `--markdown`, Host `GET /api/dsh-checkup/markdown`, and a one-click copy button in Settings UI (with `execCommand` fallback for restricted WebViews).
- **CLI CI Quality Gate (`--fail-on`)**: Supports `--fail-on critical|warning|info` returning exit code `2` on threshold breach (scoped to `-c/--category` when provided).
- **DSH-Native Route Conflict Detection**: `conflict.js` now detects multiline `webServer.register({ path })` collisions with trailing-slash normalization.
- **Core-First Settings UI Refresh**: Streamlined top toolbar, hero auto-fixable count badge, read-only runtime tool count + static token estimate, collapsed-by-default Top Disk & Token summary bar, and an offline `bisect` rescue callout strip.
- **Release Hygiene**: Added `.github/workflows/ci.yml` (Node 20/22 × Linux/Windows), `README.en.md`, and dynamic `package.json` version loading in `src/core/runner.js`.

### Fixed
- **Redaction Prefix Boundary**: Ensured `$DSH_HOME` and `~` path redaction stops at path/delimiter boundaries so sibling usernames (e.g., `AliceSmith` when home is `Alice`) are never partially leaked.
- **Native Route Regex Scoping**: Constrained `webServer.register` route matching within `{ ... }` object boundaries to avoid matching unrelated `path` fields outside the call.
- **Flexible Bisect CLI Argument Order**: `dsh-checkup bisect --profile <p> <action>` now resolves the subcommand cleanly regardless of whether flags appear before or after the action.
- **UI Bundle Summary Clarity**: Displayed `thirdPartyPlugins` and total `enabledBundles` separately so official packages are not conflated with third-party counts.
- **Cross-Platform Node 20 Test Runner**: Switched `npm test` to bare `node --test` so test discovery succeeds on Node 20 under Windows `cmd.exe` as well as Node 22 and Linux.
- **DSH Desktop Live Compatibility**: Added required `inject: ['slots']` to the Cordis client export, allowed `dsh-app://` Electron origin in `isAuthorizedRequest`, fixed score ring `flexShrink: 0` in Settings UI, and added privacy-clean Settings UI & CLI screenshots to bilingual READMEs.

## [0.3.0] - 2026-12-24

### Added
- 4-dimension static plugin checkup (`security`, `conflict`, `budget`, `hygiene`) with 0–100 weighted health score.
- Snapshot-backed reversible fixes (`archive-backups`, `remove-idle-deps`, `disable-plugin`, `fix-broken-patch-line`) and one-click rollback.
- Loopback + `Origin` + `X-DSH-Checkup-Intent: write` secured Host API and zero-build Settings UI panel.
- Offline CLI rescue mode and Dogfooding self-checkup unit test suite.
