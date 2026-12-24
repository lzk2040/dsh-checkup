import { getPluginSourceContents } from '../dsh-env.js';

const TOOL_NAME_PATTERNS = [
  /\btools\.register\s*\(\s*\{\s*name\s*:\s*['"`]([a-zA-Z0-9_.:-]{3,60})['"`]/g,
  /\bregisterTool\s*\(\s*['"`]([a-zA-Z0-9_.:-]{3,60})['"`]/g,
  /\bdefineTool\s*\(\s*\{\s*name\s*:\s*['"`]([a-zA-Z0-9_.:-]{3,60})['"`]/g,
  /\btool\s*\(\s*['"`]([a-zA-Z0-9_.:-]{3,60})['"`]/g,
];

const ROUTE_PATH_REGEX =
  /\b(?:router|app|server|fastify|koa|hono)\.(?:get|post|put|delete|patch|all|use)\s*\(\s*['"`](\/[a-zA-Z0-9_./:-]{2,80})['"`]/g;

const NATIVE_WEB_SERVER_ROUTE_REGEX =
  /\bwebServer\.register\s*\(\s*\{[\s\S]{0,200}?path\s*:\s*['"`](\/[a-zA-Z0-9_./:-]{2,80})['"`]/g;

function normalizeRoutePath(routePath) {
  if (!routePath) return '';
  if (routePath === '/') return '/';
  const trimmed = routePath.replace(/\/+$/, '');
  return trimmed || '/';
}

/**
 * 维度二：冲突与劫持体检（权重 25%）
 */
export function runConflictAudit(ctx) {
  const issues = [];
  const summary = {
    duplicateBareNames: 0,
    duplicatePatchIds: 0,
    toolConflicts: 0,
    routeConflicts: 0,
  };

  // 1. 检测不同 scope 或相似前缀下的同名插件冲突（例如 dsh-zotero 与 @foo/dsh-zotero）
  const bareMap = new Map();
  for (const plugin of ctx.plugins) {
    if (plugin.official) continue;
    const key = plugin.bareName.toLowerCase();
    if (!bareMap.has(key)) bareMap.set(key, []);
    bareMap.get(key).push(plugin.name);
  }
  for (const [bare, names] of bareMap.entries()) {
    if (names.length > 1) {
      summary.duplicateBareNames++;
      issues.push({
        id: `CONF-DUP-PKG-${bare}`,
        category: 'conflict',
        severity: 'warning',
        plugin: names.join(', '),
        title: `存在同名冲突插件（${bare}）`,
        detail: `同一 profile 下安装了多个短名相同的插件：${names.join(' vs ')}，可能互相覆盖配置或命令。`,
        evidence: names.join(', '),
        suggestion: '保留一个主力版本，从 package.json 与 bundles 中移除重复项。',
      });
    }
  }

  // 2. 检测 cordis.patch.yml 中的重复 id
  if (ctx.patch.exists) {
    const idLines = new Map();
    for (const entry of ctx.patch.entries) {
      if (!idLines.has(entry.id)) idLines.set(entry.id, []);
      idLines.get(entry.id).push(entry.lineNo);
    }
    for (const [id, lineNos] of idLines.entries()) {
      if (lineNos.length > 1) {
        summary.duplicatePatchIds++;
        issues.push({
          id: `CONF-DUP-PATCH-${id}`,
          category: 'conflict',
          severity: 'warning',
          plugin: id,
          title: `cordis.patch.yml 中存在重复的条目 ID：${id}`,
          detail: `ID "${id}" 在第 ${lineNos.join('、')} 行重复出现。Cordis patch 按整块覆盖生效，前一条配置会被静默吞掉。`,
          evidence: `lines: ${lineNos.join(', ')}`,
          suggestion: '合并重复的 patch 条目，确保每个插件 id 仅保留一份配置。',
        });
      }
    }
  }

  // 3. 静态提取已启用第三方插件注册的 Tool 名称与 HTTP 路由，检测撞车
  const toolOwners = new Map();
  const routeOwners = new Map();

  for (const plugin of ctx.plugins) {
    if (plugin.official || !plugin.enabled || !plugin.exists) continue;
    const files = getPluginSourceContents(plugin);
    const seenTools = new Set();
    const seenRoutes = new Set();

    for (const file of files) {
      const content = file.content;

      for (const re of TOOL_NAME_PATTERNS) {
        re.lastIndex = 0;
        let m;
        while ((m = re.exec(content)) !== null) {
          seenTools.add(m[1]);
        }
      }

      ROUTE_PATH_REGEX.lastIndex = 0;
      let rm;
      while ((rm = ROUTE_PATH_REGEX.exec(content)) !== null) {
        const normalized = normalizeRoutePath(rm[1]);
        if (normalized && normalized !== '/' && normalized !== '/health') {
          seenRoutes.add(normalized);
        }
      }

      NATIVE_WEB_SERVER_ROUTE_REGEX.lastIndex = 0;
      let nm;
      while ((nm = NATIVE_WEB_SERVER_ROUTE_REGEX.exec(content)) !== null) {
        const normalized = normalizeRoutePath(nm[1]);
        if (normalized && normalized !== '/' && normalized !== '/health') {
          seenRoutes.add(normalized);
        }
      }
    }

    for (const t of seenTools) {
      if (!toolOwners.has(t)) toolOwners.set(t, []);
      toolOwners.get(t).push(plugin.name);
    }
    for (const r of seenRoutes) {
      if (!routeOwners.has(r)) routeOwners.set(r, []);
      routeOwners.get(r).push(plugin.name);
    }
  }

  for (const [toolName, owners] of toolOwners.entries()) {
    if (owners.length > 1) {
      summary.toolConflicts++;
      issues.push({
        id: `CONF-TOOL-${toolName}`,
        category: 'conflict',
        severity: 'critical',
        plugin: owners.join(', '),
        title: `多个插件注册了同名 Agent 工具：${toolName}`,
        detail: `插件 ${owners.join(' 与 ')} 均声明了工具 "${toolName}"，可能导致模型调用被静默劫持或注册报错。`,
        evidence: `${toolName} => ${owners.join(', ')}`,
        suggestion: '禁用其中一个插件，或检查插件设置是否支持自定义工具前缀。',
      });
    }
  }

  for (const [routePath, owners] of routeOwners.entries()) {
    if (owners.length > 1) {
      summary.routeConflicts++;
      issues.push({
        id: `CONF-ROUTE-${routePath}`,
        category: 'conflict',
        severity: 'warning',
        plugin: owners.join(', '),
        title: `多个插件注册了重叠 HTTP 路由：${routePath}`,
        detail: `插件 ${owners.join(' 与 ')} 均声明了路径 "${routePath}"，后加载的插件可能覆盖前者接口。`,
        evidence: `${routePath} => ${owners.join(', ')}`,
        suggestion: '检查两个插件是否功能重叠，必要时停用其一。',
      });
    }
  }

  return { issues, summary };
}
