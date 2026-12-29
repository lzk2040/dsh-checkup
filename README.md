# 🩺 `@qingfeng155/dsh-checkup` — DSH 插件全面体检医生

[中文文档](./README.md) · [English](./README.en.md)

[![CI](https://github.com/lzk2040/dsh-checkup/actions/workflows/ci.yml/badge.svg)](https://github.com/lzk2040/dsh-checkup/actions/workflows/ci.yml)
![Node >=20](https://img.shields.io/badge/node-%3E%3D20-339933)
![Zero Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen)
![Zero Token Tax](https://img.shields.io/badge/agent%20token%20tax-0-blue)
![License MIT](https://img.shields.io/badge/license-MIT-lightgrey)

> **DeepSeek Harness (DSH) 的 `brew doctor` + `git bisect`**：零外部依赖、零 Agent 工具 Token 税、写前必快照的插件诊断与故障急救工具。

---

## 一条主线，四步闭环

当你在 DeepSeek Harness 里装了十几个社区插件后，最容易遇到四类麻烦：安全越权、路由/工具撞车、Token 悄悄膨胀、或者某次更新后直接白屏打不开。`dsh-checkup` 专注做好一条诊断闭环：

```
1. 静态体检（Diagnose） → 2. 离线二分排错（Isolate） → 3. 快照修复/回滚（Fix & Rollback） → 4. 脱敏分享与门禁（Share & Gate）
```

### 核心特性

* **零 Agent 工具 Token 税**：默认不向大模型注册任何 Tool，零对话开销。
* **零外部运行时依赖**：纯 Node.js ESM + 宿主 React，不引入供应链负担，安装即用。
* **四大静态体检维度（0~100 综合健康分）**：
  1. **安全与权限（35%）**：检测未鉴权的裸奔 HTTP 路由、高敏凭证路径访问（`~/.ssh`、`~/.aws`、`.credentials.yaml` 等）、明文密钥泄露与动态代码执行。
  2. **冲突与劫持（25%）**：检测不同 scope 同名插件、`cordis.patch.yml` 重复 ID、同名 Agent 工具，以及含 DSH 原生 `webServer.register({ path })` 在内的重叠 HTTP 路由。
  3. **体积与 Token 税（20%）**：统计第三方插件磁盘占用 Top 排行、静态工具注册数量与常驻 Token 估算，揪出已装未启用的“吃灰”依赖。
  4. **兼容与环境残骸（20%）**：校验 `exports["./client"]` 与 `dsh.client` 一致性、检测断链 `link:` / 易失目录 `file:` 依赖、`cordis.patch.yml` 注释吞行，以及 `.bak-*` / `.parked` / `_tmp_*` 残骸堆积。
* **离线 CLI 二分排错（`bisect`）**：专治静态扫描查不出的**白屏、启动死锁、双插件交互冲突**——写前自动打基线快照，自动保留官方包与自身，折半停用第三方插件，15 个插件最多 4 步锁定元凶；支持 `bisect reset --disable-culprit` 恢复其余全部插件并仅禁用元凶。
* **写前强制快照 & 一键回滚**：所有修复与 `bisect` 动作均在写前自动备份至 `~/.dsh/checkup-snapshots/<profile>/`，支持随时一键还原。
* **脱敏 Markdown 报告 & CI 退出码门禁**：一键复制已隐藏本机用户名、`$DSH_HOME` 与常见 API Key 的 GitHub Issue 报告；CLI 支持 `--fail-on critical|warning|info`（触发门禁返回退出码 `2`，且与 `-c` 维度筛选联动）。
* **严格安全准入**：`/api/dsh-checkup/*` 仅接受本机回环同源请求，写接口额外强制校验 `X-DSH-Checkup-Intent: write` 防 CSRF 头。

---

## 实机预览

### DSH Desktop 设置页体检中心（单页聚焦 · 一键修复 · 快照回滚）

![DSH Desktop 设置页体检中心](./docs/assets/settings-ui.png)

### 离线 CLI 体检与 `bisect` 故障二分（已自动脱敏本机路径）

![离线 CLI 体检与 Bisect 急救](./docs/assets/cli-checkup.png)

---

## 克制边界（Non-Goals）

为了让工具始终轻量、专注、不成为新的冲突源，`dsh-checkup` **明确不做**以下事情：

* ❌ **不做插件市场/装卸管理**（交给 `dsh plugin` 和 `dsh-market`）。
* ❌ **不做侵入式 Cordis 生命周期 Hook 或 LLM 流量代理**（保持 100% 只读克制与零 Token 税）。
* ❌ **不在 Settings UI 里堆砌多 Tab 后台**（保持单页聚焦，重型排障放离线 CLI）。

---

## 安装方式

### 1. 作为 DSH 插件安装（推荐）

```bash
dsh plugin --profile desktop add @qingfeng155/dsh-checkup
```

重启 DSH 后，打开 **设置（Settings）→ 插件体检** 即可使用单页可视化面板（一键体检、复制脱敏报告、查看占用与 Token 税 Top 榜、一键修复与快照回滚）。

### 2. 离线 CLI 急救与常用命令

即便 DSH 被坏插件拖垮打不开，也可以在任意终端直接通过 `npx` 执行（无需全局安装或克隆源码）：

```bash
# 运行完整体检（自动识别主力 profile）
npx @qingfeng155/dsh-checkup

# 输出已脱敏的 Markdown 报告（直接粘贴到 GitHub Issue）
npx @qingfeng155/dsh-checkup --profile desktop --markdown

# CI / 安装后质量门禁（仅校验 security 维度，发现 critical 返回退出码 2）
npx @qingfeng155/dsh-checkup --profile desktop -c security --fail-on critical

# 预演并执行可逆修复（自动生成写前快照）
npx @qingfeng155/dsh-checkup --profile desktop --fix archive-backups --dry-run
npx @qingfeng155/dsh-checkup --profile desktop --fix archive-backups

# 查看历史快照并一键回滚
npx @qingfeng155/dsh-checkup --profile desktop --list-snapshots
npx @qingfeng155/dsh-checkup --profile desktop --rollback <snapshotId>
```

### 3. 离线二分排错（`bisect`）实战流程

当静态体检没有发现明显报错，但 DSH 启动后白屏或运行异常时：

```bash
# 1. 自动创建基线快照，并折半禁用第一批第三方插件
npx @qingfeng155/dsh-checkup bisect start --profile desktop

# 2. 重启 DSH 验证：
#    - 恢复正常（问题消失）执行：
npx @qingfeng155/dsh-checkup bisect good --profile desktop
#    - 依然异常（问题复现）执行：
npx @qingfeng155/dsh-checkup bisect bad --profile desktop

# 3. 随时查看进度与历史
npx @qingfeng155/dsh-checkup bisect status --profile desktop

# 4. 锁定元凶后一键收尾：恢复其余全部插件并仅禁用元凶（或去掉 --disable-culprit 全量恢复）
npx @qingfeng155/dsh-checkup bisect reset --profile desktop --disable-culprit
```

---

## 开发与测试

```bash
# 本地源码运行 CLI
node ./src/cli/index.js --profile desktop

# 运行全套单元测试（核心规则、脱敏报告、二分状态机、CLI 退出码、Host 安全路由、Client 契约与自我体检）
npm test
```

## 社区与致谢

- 感谢 [LINUX DO](https://linux.do) 社区的开源分享氛围与佬友交流支持。

## License

MIT © [lzk2040](https://github.com/lzk2040)
