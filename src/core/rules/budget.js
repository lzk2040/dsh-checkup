import fs from 'node:fs';
import path from 'node:path';
import { getPluginSourceContents } from '../dsh-env.js';

const TOOL_DECL_REGEX = /\b(?:tools\.register|registerTool|defineTool|addTool)\s*\(/g;

/**
 * 计算目录占用字节数（安全跳过符号链接与嵌套 node_modules 防死循环）
 */
function calcDirBytes(dirPath, maxDepth = 4) {
  let total = 0;
  function walk(cur, depth) {
    if (depth > maxDepth) return;
    let entries;
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.isSymbolicLink()) continue;
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) {
        if (ent.name === '.git' || ent.name === 'node_modules') continue;
        walk(full, depth + 1);
      } else if (ent.isFile()) {
        try {
          total += fs.statSync(full).size;
        } catch {
          // 忽略不可读文件
        }
      }
    }
  }
  walk(dirPath, 0);
  return total;
}

export function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * 维度三：体积与 Token 税体检（权重 20%）
 */
export function runBudgetAudit(ctx) {
  const issues = [];
  const pluginMetrics = [];
  const idlePlugins = [];

  for (const plugin of ctx.plugins) {
    if (plugin.official) continue;

    // 1. 识别已装在 dependencies 但未启用（不在 bundles）的闲置插件
    if (!plugin.enabled) {
      idlePlugins.push(plugin.name);
    }

    if (!plugin.exists) continue;

    const diskBytes = calcDirBytes(plugin.dir);
    const files = getPluginSourceContents(plugin);
    let toolCount = 0;
    for (const f of files) {
      const matches = f.content.match(TOOL_DECL_REGEX);
      if (matches) toolCount += matches.length;
    }

    // 粗略估算每个常驻 Tool schema 约消耗 180~250 tokens
    const estimatedToolTokens = plugin.enabled ? toolCount * 220 : 0;

    pluginMetrics.push({
      name: plugin.name,
      enabled: plugin.enabled,
      diskBytes,
      toolCount,
      estimatedToolTokens,
    });

    // 超大体积插件提醒（> 30 MB）
    if (diskBytes > 30 * 1024 * 1024) {
      issues.push({
        id: `BUDGET-LARGE-PKG-${plugin.name}`,
        category: 'budget',
        severity: 'warning',
        plugin: plugin.name,
        title: `插件本体体积较大（${formatBytes(diskBytes)}）`,
        detail: `插件目录 ${plugin.dir} 占用 ${formatBytes(diskBytes)}，可能包含未剔除的二进制产物、缓存或重型依赖。`,
        evidence: `${plugin.dir} (${formatBytes(diskBytes)})`,
        suggestion: '检查插件目录内是否有日志/缓存膨胀，若不常用建议卸载。',
      });
    }

    // 高 Tool 数量提醒（单插件静态注册 >= 12 个工具）
    if (plugin.enabled && toolCount >= 12) {
      issues.push({
        id: `BUDGET-HEAVY-TOOLS-${plugin.name}`,
        category: 'budget',
        severity: 'info',
        plugin: plugin.name,
        title: `检测到重型工具插件（约 ${toolCount} 个工具，预估常驻 ~${estimatedToolTokens} Tokens）`,
        detail: `该插件声明了较多工具定义，每轮对话都会附带进入上下文，可能增加首字延迟与输入费用。`,
        evidence: `${toolCount} tool declarations`,
        suggestion: '如果仅在特定任务中使用，建议按需开启或切换到独立的 profile。',
      });
    }
  }

  if (idlePlugins.length > 0) {
    issues.push({
      id: 'BUDGET-IDLE-DEPS',
      category: 'budget',
      severity: idlePlugins.length >= 5 ? 'warning' : 'info',
      plugin: idlePlugins.join(', '),
      title: `存在 ${idlePlugins.length} 个已安装但未启用的“吃灰”插件`,
      detail: `以下包位于 package.json dependencies 中，但未出现在 dsh.profile.bundles 启用列表：${idlePlugins.join('、')}。`,
      evidence: idlePlugins.join(', '),
      suggestion: '确认不再需要后从 package.json 移除，减少升级与磁盘负担。',
      fixAction: {
        action: 'remove-idle-deps',
        label: `一键移除 ${idlePlugins.length} 个吃灰依赖`,
      },
    });
  }

  pluginMetrics.sort((a, b) => b.diskBytes - a.diskBytes);
  const totalDiskBytes = pluginMetrics.reduce((s, x) => s + x.diskBytes, 0);
  const totalEstimatedTokens = pluginMetrics.reduce((s, x) => s + x.estimatedToolTokens, 0);

  return {
    issues,
    summary: {
      totalThirdPartyPlugins: pluginMetrics.length,
      idlePluginCount: idlePlugins.length,
      totalDiskBytes,
      totalEstimatedTokens,
      topDiskPlugins: pluginMetrics.slice(0, 5),
    },
  };
}
