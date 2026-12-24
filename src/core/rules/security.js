import { getPluginSourceContents } from '../dsh-env.js';

const ROUTE_REG_REGEX =
  /\b(?:(?:router|app|server|fastify|koa|hono)\.(?:get|post|put|delete|patch|all|use)\s*\(\s*['"`](\/[^'"`\s]*)|webServer\.register\s*\(\s*\{[^}]{0,120}path\s*:\s*['"`](\/[^'"`\s]*))/g;
const AUTH_SIGNAL_REGEX =
  /\b(?:auth|authorize|authenticate|verifyToken|bearer|jwt|session|cookie|acl|guard|permission|requireAuth|checkAuth|middleware|csrf|origin|localhost|127\.0\.0\.1|loopback|secret|token)\b/i;

const SENSITIVE_PATH_PATTERNS = [
  { label: 'SSH 私钥目录 (~/.ssh)', regex: /['"`][^'"`\n]*[\\/]\.ssh(?:[\\/]|['"`])/i },
  { label: 'AWS 凭证目录 (~/.aws)', regex: /['"`][^'"`\n]*[\\/]\.aws(?:[\\/]|['"`])/i },
  { label: 'DSH 凭证文件 (.credentials.yaml)', regex: /['"`][^'"`\n]*\.credentials\.ya?ml['"`]/i },
  { label: '浏览器 Cookie/密码库', regex: /['"`][^'"`\n]*(?:Login Data|Cookies|Local State)['"`]/i },
];

const DANGEROUS_EXEC_PATTERNS = [
  { label: '动态 eval() 代码执行', regex: /(?:^|[^\w$.'"`\\/])eval\s*\(/ },
  { label: 'new Function() 动态构造执行', regex: /(?:^|[^\w$.'"`\\/])new\s+Function\s*\(/ },
];

/**
 * 去除注释与字符串字面量，仅保留可执行代码骨架（用于降低 eval / new Function 误报）
 */
function stripCommentsAndStrings(code) {
  return code
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:\\])\/\/[^\n]*/g, '$1 ')
    .replace(/'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`/g, '""');
}

const SECRET_PATTERNS = [
  { label: '疑似 OpenAI/DeepSeek API Key (sk-...)', regex: /\bsk-[A-Za-z0-9_-]{20,}\b/ },
  { label: '疑似 GitHub Personal Access Token (ghp_/github_pat_)', regex: /\b(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/ },
  { label: '疑似 Slack Token (xoxb-/xoxp-)', regex: /\bxox[baprs]-[A-Za-z0-9-]{16,}\b/ },
];

/**
 * 维度一：安全与权限体检（权重 35%）
 */
export function runSecurityAudit(ctx) {
  const issues = [];
  const summary = {
    scannedPlugins: 0,
    unprotectedRoutePlugins: 0,
    sensitivePathHits: 0,
    secretHits: 0,
  };

  // 1. 扫描 cordis.patch.yml 中的疑似明文密钥（脱敏输出，不打印完整内容）
  if (ctx.patch.exists) {
    for (let i = 0; i < ctx.patch.lines.length; i++) {
      const line = ctx.patch.lines[i];
      if (/^\s*#/.test(line)) continue;
      for (const sp of SECRET_PATTERNS) {
        if (sp.regex.test(line)) {
          summary.secretHits++;
          issues.push({
            id: `SEC-PLAIN-SECRET-L${i + 1}`,
            category: 'security',
            severity: 'critical',
            plugin: 'cordis.patch.yml',
            title: `配置文件疑似存在明文密钥（第 ${i + 1} 行）`,
            detail: `在 cordis.patch.yml 第 ${i + 1} 行匹配到 ${sp.label}。建议改用环境变量或独立 .env 文件隔离，避免配置备份或分享时泄露。`,
            evidence: `${ctx.patchPath}:${i + 1}`,
            suggestion: '将密钥迁移到环境变量或受保护的 .env 文件，并在 cordis.patch.yml 中通过引用读取。',
          });
        }
      }
    }
  }

  // 2. 扫描每个已安装的第三方插件源码
  for (const plugin of ctx.plugins) {
    if (plugin.official || !plugin.exists) continue;
    summary.scannedPlugins++;

    const files = getPluginSourceContents(plugin);
    const unprotectedRoutes = new Set();
    const sensitiveHits = new Set();
    const dangerousHits = new Set();

    for (const file of files) {
      const content = file.content;

      // 2.1 检测 HTTP 路由是否缺少鉴权特征
      ROUTE_REG_REGEX.lastIndex = 0;
      let match;
      const fileRoutes = [];
      while ((match = ROUTE_REG_REGEX.exec(content)) !== null) {
        const routePath = match[1] || match[2];
        if (routePath) fileRoutes.push(routePath);
      }
      if (fileRoutes.length > 0 && !AUTH_SIGNAL_REGEX.test(content)) {
        for (const r of fileRoutes.slice(0, 5)) {
          unprotectedRoutes.add(`${r} (${file.relPath})`);
        }
      }

      // 2.2 检测敏感路径访问
      for (const pat of SENSITIVE_PATH_PATTERNS) {
        if (pat.regex.test(content)) {
          sensitiveHits.add(`${pat.label} @ ${file.relPath}`);
        }
      }

      // 2.3 检测高危动态执行（去除注释与字符串后再匹配，排除压缩文件）
      const avgLineLen = content.length / Math.max(1, content.split('\n').length);
      if (avgLineLen < 500) {
        const execSurface = stripCommentsAndStrings(content);
        for (const pat of DANGEROUS_EXEC_PATTERNS) {
          if (pat.regex.test(execSurface)) {
            dangerousHits.add(`${pat.label} @ ${file.relPath}`);
          }
        }
      }
    }

    if (unprotectedRoutes.size > 0) {
      summary.unprotectedRoutePlugins++;
      issues.push({
        id: `SEC-UNAUTH-ROUTE-${plugin.name}`,
        category: 'security',
        severity: plugin.enabled ? 'critical' : 'warning',
        plugin: plugin.name,
        title: `检测到疑似未鉴权的 HTTP 路由（${unprotectedRoutes.size} 处）`,
        detail: `插件注册了 HTTP 路由但在同文件未发现鉴权/Origin 校验逻辑：${[...unprotectedRoutes].slice(0, 3).join('、')}。任意网页可能通过本地请求调用这些接口。`,
        evidence: [...unprotectedRoutes].slice(0, 5).join('; '),
        suggestion: '确认该插件路由是否接入了 DSH 访问控制，或如非必需则禁用/升级该插件。',
        fixAction: plugin.enabled
          ? { action: 'disable-plugin', target: plugin.name, label: `安全禁用 ${plugin.name}` }
          : undefined,
      });
    }

    if (sensitiveHits.size > 0) {
      summary.sensitivePathHits += sensitiveHits.size;
      issues.push({
        id: `SEC-SENSITIVE-PATH-${plugin.name}`,
        category: 'security',
        severity: plugin.enabled ? 'warning' : 'info',
        plugin: plugin.name,
        title: `代码引用了高敏凭证路径（${sensitiveHits.size} 处）`,
        detail: `静态扫描发现敏感路径引用：${[...sensitiveHits].slice(0, 3).join('、')}。`,
        evidence: [...sensitiveHits].join('; '),
        suggestion: '核实该插件功能是否确实需要访问上述凭证目录，若来源不可信建议禁用。',
      });
    }

    if (dangerousHits.size > 0) {
      issues.push({
        id: `SEC-DANGEROUS-EXEC-${plugin.name}`,
        category: 'security',
        severity: 'info',
        plugin: plugin.name,
        title: `存在动态代码执行调用（eval / new Function）`,
        detail: `在源码中检测到：${[...dangerousHits].slice(0, 3).join('、')}。`,
        evidence: [...dangerousHits].join('; '),
        suggestion: '评估是否属于沙箱/表达式求值等正常用途，警惕远程注入风险。',
      });
    }
  }

  return { issues, summary };
}
