# 🩺 `@qingfeng155/dsh-checkup` — Plugin Doctor & Bisect Tool for DeepSeek Harness

[中文文档](./README.md) · [English](./README.en.md)

[![CI](https://github.com/lzk2040/dsh-checkup/actions/workflows/ci.yml/badge.svg)](https://github.com/lzk2040/dsh-checkup/actions/workflows/ci.yml)
![Node >=20](https://img.shields.io/badge/node-%3E%3D20-339933)
![Zero Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen)
![Zero Token Tax](https://img.shields.io/badge/agent%20token%20tax-0-blue)
![License MIT](https://img.shields.io/badge/license-MIT-lightgrey)

> **`brew doctor` + `git bisect` for DeepSeek Harness (DSH)**: a zero-dependency, zero-token-tax diagnostic, isolation, and snapshot-backed recovery tool for DSH plugins.

---

## One Focused Closed Loop

```
1. Diagnose (Static Audit) → 2. Isolate (CLI Bisect) → 3. Fix & Rollback (Snapshots) → 4. Share & Gate (Redacted Report & Exit Codes)
```

### Highlights

* **Zero Agent Tool Token Tax**: Registers 0 LLM tools by default — zero per-turn context overhead.
* **Zero Runtime Dependencies**: Pure Node.js ESM + host React — fast install, minimal supply-chain surface.
* **4-Dimension Static Audit (0–100 Health Score)**:
  1. **Security (35%)**: Unauthenticated HTTP routes, sensitive credential path access (`~/.ssh`, `~/.aws`, `.credentials.yaml`), plaintext keys in `cordis.patch.yml`, and dynamic code execution.
  2. **Conflicts (25%)**: Cross-scope duplicate packages, duplicate `cordis.patch.yml` IDs, colliding Agent tool names, and overlapping HTTP routes (including DSH-native `webServer.register({ path })`).
  3. **Budget & Token Tax (20%)**: Top disk-heavy third-party plugins, static tool counts & estimated per-turn token tax, and installed-but-disabled idle dependencies.
  4. **Hygiene (20%)**: `exports["./client"]` vs `dsh.client` mismatch, broken `link:` / volatile `file:` dependencies, swallowed YAML newlines in `cordis.patch.yml`, and `.bak-*` / `.parked` / `_tmp_*` residue buildup.
* **Offline CLI Bisect (`bisect`)**: Isolates runtime-only faults (blank screen, startup crash, pairwise plugin conflicts) in $\lceil \log_2(N+1) \rceil$ steps while keeping official `@deepseek-ai/*` packages and `@qingfeng155/dsh-checkup` enabled, backed by an automatic baseline snapshot.
* **Snapshot-Backed Reversible Fixes**: Every write action creates an immutable snapshot under `~/.dsh/checkup-snapshots/<profile>/` with one-click rollback.
* **Privacy-Safe Markdown Export & CI Gate**: One-click redacted Markdown report (masks OS usernames, `$DSH_HOME`, `~`, and common API tokens) in Settings UI and CLI `--markdown`, plus `--fail-on critical|warning|info` (exit code `2`, scoped when `-c` is passed).
* **Strict Local Security**: `/api/dsh-checkup/*` accepts loopback same-origin requests only; `POST` write endpoints additionally enforce the `X-DSH-Checkup-Intent: write` anti-CSRF header.

---

## Screenshots

### DSH Desktop Settings UI (Core-First Single Page · One-Click Fix · Snapshot Rollback)

![DSH Desktop Settings Checkup Panel](./docs/assets/settings-ui.png)

### Offline CLI Checkup & `bisect` Rescue (Auto-Redacted Paths)

![Offline CLI Checkup and Bisect](./docs/assets/cli-checkup.png)

---

## Explicit Non-Goals

To stay lean, predictable, and conflict-free, `dsh-checkup` intentionally does **not**:

* ❌ Replace `dsh plugin` or `dsh-market` for installing/updating plugins.
* ❌ Monkey-patch Cordis lifecycle hooks or proxy live LLM traffic for per-turn billing.
* ❌ Turn Settings UI into a multi-tab admin panel (heavy troubleshooting lives in offline CLI).

---

## Quick Start

### Install as a DSH Plugin

```bash
dsh plugin --profile desktop add @qingfeng155/dsh-checkup
```

Restart DSH and open **Settings → 插件体检 (Plugin Checkup)**.

### Offline CLI Usage

Even if a broken plugin prevents DSH from starting, run checkup or bisect directly from any terminal via `npx`:

```bash
# Run full checkup
npx @qingfeng155/dsh-checkup --profile desktop

# Export privacy-redacted Markdown ready for GitHub Issues
npx @qingfeng155/dsh-checkup --profile desktop --markdown

# Scoped CI gate (exit code 2 if security has critical issues)
npx @qingfeng155/dsh-checkup --profile desktop -c security --fail-on critical

# Dry-run & apply reversible fix, then rollback if needed
npx @qingfeng155/dsh-checkup --profile desktop --fix archive-backups --dry-run
npx @qingfeng155/dsh-checkup --profile desktop --fix archive-backups
npx @qingfeng155/dsh-checkup --profile desktop --rollback <snapshotId>

# Binary-search runtime white-screen / crash culprit
npx @qingfeng155/dsh-checkup bisect start --profile desktop
# Restart DSH → run `bisect good` (issue gone) or `bisect bad` (issue persists)
npx @qingfeng155/dsh-checkup bisect status --profile desktop
npx @qingfeng155/dsh-checkup bisect reset --profile desktop --disable-culprit
```

---

## Development & Testing

```bash
# Run CLI from local source
node ./src/cli/index.js --profile desktop

# Run full test suite
npm test
```

## Community & Acknowledgments

- Thanks to the [LINUX DO](https://linux.do) community for open-source sharing and developer discussions.

## License

MIT © [lzk2040](https://github.com/lzk2040)
