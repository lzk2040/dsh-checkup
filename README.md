# 🩺 `@lzk2040/dsh-checkup` — DSH 插件全面体检医生

> **DeepSeek Harness (DSH) Plugin Checkup**: Security audit, conflict detection, disk & token budget analysis, hygiene scan, and snapshot-backed reversible fixes — with both a Settings UI panel and a zero-dependency offline CLI.

面向 **DeepSeek Harness (DSH)** 的一站式插件体检中心：毫秒级扫描已装插件的**安全风险、资源冲突、体积与 Token 税、配置残骸**，输出 **0~100 综合健康分**，并提供**写前强制快照 + 一键可逆修复 / 回滚**。

---

## 核心特性

* **零 Agent 工具 Token 税**：默认不向大模型注册任何 Tool，零对话开销。
* **零外部运行时依赖**：纯 Node.js ESM + 宿主 React，不引入供应链负担，安装即用。
* **四大体检维度**：
  1. **安全与权限（35%）**：检测未鉴权的裸奔 HTTP 路由、高敏凭证路径访问（`~/.ssh`、`~/.aws`、`.credentials.yaml` 等）、明文密钥泄露与动态代码执行。
  2. **冲突与劫持（25%）**：检测不同 scope 同名插件、`cordis.patch.yml` 重复 ID、以及多插件同名 Agent 工具 / 重叠 HTTP 路由冲突。
  3. **体积与 Token 税（20%）**：统计第三方插件磁盘占用 Top 排行、静态工具注册数量与常驻 Token 估算，揪出已装未启用的“吃灰”依赖。
  4. **兼容与环境残骸（20%）**：校验 `exports["./client"]` 与 `dsh.client` 一致性、检测断链 `link:` / 易失目录 `file:` 依赖、`cordis.patch.yml` 注释吞行，以及 `.bak-*` / `.parked` / `_tmp_*` 残骸堆积。
* **写前强制快照 & 一键回滚**：所有修复动作（归档残骸、移除吃灰依赖、安全禁用插件、修复 YAML 吞行）均在写前自动备份至 `~/.dsh/checkup-snapshots/<profile>/`，支持随时一键还原。
* **双形态兜底**：DSH 正常时在 **设置 → 插件体检** 一键可视化操作；即便 DSH 被坏插件拖垮打不开，也能在终端直接运行离线 CLI 急救。
* **严格安全准入**：`/api/dsh-checkup/*` 仅接受本机回环同源请求，写接口额外强制校验 `X-DSH-Checkup-Intent` 防 CSRF 头。

---

## 安装方式

### 1. 作为 DSH 插件安装（推荐）

```bash
# 安装到 web 或 desktop profile
dsh plugin --profile desktop add @lzk2040/dsh-checkup
```

重启 DSH 后，打开 **设置（Settings）→ 插件体检** 即可使用可视化面板。

### 2. 本地源码调试 / 离线 CLI 急救

```bash
# 运行完整体检（自动识别主力 profile）
node ./src/cli/index.js

# 指定 profile 与 JSON 输出
node ./src/cli/index.js --profile desktop --json

# 预演归档历史备份残骸（不修改磁盘）
node ./src/cli/index.js --profile desktop --fix archive-backups --dry-run

# 真实执行归档（自动生成快照）
node ./src/cli/index.js --profile desktop --fix archive-backups

# 查看快照列表并一键回滚
node ./src/cli/index.js --profile desktop --list-snapshots
node ./src/cli/index.js --profile desktop --rollback <snapshotId>
```

---

## 开发与测试

```bash
# 运行全套单元测试（含核心引擎、Host 安全路由、Client 契约、修复回滚与自我体检）
node --test ./test/*.test.js
```

## License

MIT © [lzk2040](https://github.com/lzk2040)
