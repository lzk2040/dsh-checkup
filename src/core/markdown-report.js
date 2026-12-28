import fs from 'node:fs';
import os from 'node:os';
import { formatBytes } from './rules/budget.js';

function readFallbackVersion() {
  try {
    const pkgUrl = new URL('../../package.json', import.meta.url);
    const parsed = JSON.parse(fs.readFileSync(pkgUrl, 'utf8'));
    return typeof parsed?.version === 'string' && parsed.version ? parsed.version : '0.0.0';
  } catch {
    return '0.0.0';
  }
}

const FALLBACK_VERSION = readFallbackVersion();
const REPO_URL = 'https://github.com/lzk2040/dsh-checkup';

const SECRET_REDACTION_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{8,}\b/g,
  /\bghp_[A-Za-z0-9]{10,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{10,}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
];

const WIN_USERS_REGEX = /([A-Za-z]:[\\/]+Users[\\/]+)[^\\/\s'"`]+/gi;
const POSIX_USERS_REGEX = /(\/(?:Users|home)\/)[^/\s'"`]+/g;

const SEV_TAG = {
  critical: 'CRITICAL',
  warning: 'WARNING',
  info: 'INFO',
};

const CAT_TABLE_META = [
  { key: 'security', label: 'Security (35%)' },
  { key: 'conflict', label: 'Conflict (25%)' },
  { key: 'budget', label: 'Budget (20%)' },
  { key: 'hygiene', label: 'Hygiene (20%)' },
];

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function stripTrailingSeparators(p) {
  return String(p || '').replace(/[\\/]+$/, '');
}

function buildPathReplacers(dshHome, homedir) {
  const entries = [];
  const addVariants = (rawPath, replacement) => {
    const cleaned = stripTrailingSeparators(rawPath);
    if (!cleaned || cleaned.length < 2) return;
    const isWin = /^[A-Za-z]:[\\/]/.test(cleaned) || cleaned.includes('\\');
    const posix = cleaned.replace(/\\/g, '/');
    const win = cleaned.replace(/\//g, '\\');
    const flags = isWin ? 'gi' : 'g';
    entries.push({ pattern: cleaned, replacement, flags });
    if (posix !== cleaned) entries.push({ pattern: posix, replacement, flags });
    if (win !== cleaned) entries.push({ pattern: win, replacement, flags });
  };

  addVariants(dshHome, '$DSH_HOME');
  addVariants(homedir, '~');

  // 最长路径优先替换（例如 $DSH_HOME 通常位于 ~ 之下）
  entries.sort((a, b) => b.pattern.length - a.pattern.length);

  const seen = new Set();
  return entries.filter((e) => {
    const key = `${e.pattern.toLowerCase()}::${e.replacement}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * 对诊断文本进行隐私脱敏：隐藏本机 $DSH_HOME、用户目录、OS 用户名与常见 API 密钥
 */
export function redactText(text, { dshHome, homedir = os.homedir() } = {}) {
  if (text == null) return '';
  let result = String(text);

  const replacers = buildPathReplacers(dshHome, homedir);
  for (const r of replacers) {
    result = result.replace(
      new RegExp(`${escapeRegex(r.pattern)}(?=$|[\\\\/\\s'"\`),;:\\]])`, r.flags),
      r.replacement
    );
  }

  result = result.replace(WIN_USERS_REGEX, '$1<user>');
  result = result.replace(POSIX_USERS_REGEX, '$1<user>');

  for (const pat of SECRET_REDACTION_PATTERNS) {
    result = result.replace(pat, '<REDACTED>');
  }

  return result;
}

/**
 * 将体检报告格式化为可直接粘贴至 GitHub Issue 的脱敏 Markdown
 */
export function formatMarkdownReport(
  report,
  { redact = true, category, homedir = os.homedir() } = {}
) {
  const clean = (val) =>
    redact ? redactText(val, { dshHome: report?.dshHome, homedir }) : String(val ?? '');

  const allIssues = Array.isArray(report?.issues) ? report.issues : [];
  const filteredIssues = category
    ? allIssues.filter((i) => i.category === category)
    : allIssues;

  const hasCriticalInList = filteredIssues.some((i) => i.severity === 'critical');
  const scores = report?.scores || {
    overall: 0,
    grade: 'D',
    categoryScores: { security: 0, conflict: 0, budget: 0, hygiene: 0 },
    counts: { critical: 0, warning: 0, info: 0 },
  };
  const stats = report?.stats || { totalDependencies: 0, thirdPartyPlugins: 0, enabledBundles: 0 };
  const budget = report?.summaries?.budget || { totalDiskBytes: 0, totalEstimatedTokens: 0, topDiskPlugins: [] };

  const envParts = [
    `Third-party \`${stats.thirdPartyPlugins}\``,
    `Enabled Bundles \`${stats.enabledBundles}\``,
    `Disk \`${formatBytes(budget.totalDiskBytes || 0)}\``,
    `Est. Tool Tokens \`~${budget.totalEstimatedTokens || 0}\``,
  ];

  if (report?.runtime) {
    if (report.runtime.nodeVersion) envParts.unshift(`Node \`${report.runtime.nodeVersion}\``);
    if (report.runtime.platform) envParts.splice(1, 0, `OS \`${report.runtime.platform}\``);
    if (typeof report.runtime.registeredToolsCount === 'number') {
      envParts.push(`Runtime Tools \`${report.runtime.registeredToolsCount}\``);
    }
  }

  const deltaParts = [];
  if (report?.diff && !report.diff.unchanged) {
    const d = report.diff;
    if (d.overallDelta !== 0) {
      deltaParts.push(`Score \`${d.overallDelta > 0 ? `+${d.overallDelta}` : d.overallDelta}\``);
    }
    if (d.addedCount > 0) deltaParts.push(`Added \`+${d.addedCount}\``);
    if (d.resolvedCount > 0) deltaParts.push(`Resolved \`-${d.resolvedCount}\``);
    if (Math.abs(d.diskBytesDelta || 0) >= 1024) {
      const sign = d.diskBytesDelta > 0 ? '+' : '-';
      deltaParts.push(`Disk \`${sign}${formatBytes(Math.abs(d.diskBytesDelta))}\``);
    }
  }

  const lines = [
    `## 🩺 DSH Checkup Report (\`${clean(report?.profile || 'unknown')}\`)`,
    '',
    `**Health Score:** \`${scores.overall} / 100\` (Grade **${scores.grade}**) — Critical \`${scores.counts.critical}\` · Warning \`${scores.counts.warning}\` · Info \`${scores.counts.info}\``,
    ...(deltaParts.length > 0 ? [`**Delta vs Last Scan:** ${deltaParts.join(' · ')}`] : []),
    `**Env:** ${envParts.join(' · ')}`,
    `**Scan Time:** ${report?.durationMs ?? 0}ms${category ? ` · **Filter:** \`${category}\`` : ''}`,
    '',
    '| Dimension | Score |',
    '| :--- | :---: |',
    ...CAT_TABLE_META.map((m) => `| ${m.label} | ${scores.categoryScores?.[m.key] ?? 0} |`),
    '',
  ];

  const topDisk = Array.isArray(budget.topDiskPlugins) ? budget.topDiskPlugins : [];
  if (topDisk.length > 0 && (!category || category === 'budget')) {
    lines.push('<details>');
    lines.push(`<summary>Top Disk &amp; Static Token Plugins (${topDisk.length})</summary>`);
    lines.push('');
    lines.push('| Plugin | Status | Disk | Static Tools | Est. Tokens |');
    lines.push('| :--- | :---: | ---: | ---: | ---: |');
    for (const item of topDisk) {
      lines.push(
        `| \`${clean(item.name)}\` | ${item.enabled ? 'enabled' : 'idle'} | ${formatBytes(item.diskBytes || 0)} | ${item.toolCount ?? 0} | ~${item.estimatedToolTokens ?? 0} |`
      );
    }
    lines.push('');
    lines.push('</details>');
    lines.push('');
  }

  if (filteredIssues.length === 0) {
    lines.push('✅ No issues detected under current filter.');
    lines.push('');
  } else {
    lines.push(hasCriticalInList ? '<details open>' : '<details>');
    lines.push(`<summary>Detected Issues (${filteredIssues.length})</summary>`);
    lines.push('');
    for (const issue of filteredIssues) {
      const tag = SEV_TAG[issue.severity] || 'INFO';
      const evidenceText = issue.evidence ? ` — \`${clean(issue.evidence)}\`` : '';
      lines.push(
        `- **[${tag}]** \`${clean(issue.plugin)}\`: ${clean(issue.title)}${evidenceText}`
      );
      if (issue.detail) {
        lines.push(`  - ${clean(issue.detail)}`);
      }
    }
    lines.push('');
    lines.push('</details>');
    lines.push('');
  }

  lines.push(
    `_Generated by [@qingfeng155/dsh-checkup](${REPO_URL}) v${report?.version || FALLBACK_VERSION}_`
  );

  return lines.join('\n') + '\n';
}

/**
 * 生成适合群聊 / 社区晒分的 4 行脱敏短摘要
 */
export function formatShareSummary(report, { redact = true, homedir = os.homedir() } = {}) {
  const clean = (val) =>
    redact ? redactText(val, { dshHome: report?.dshHome, homedir }) : String(val ?? '');

  const scores = report?.scores || {
    overall: 0,
    grade: 'D',
    categoryScores: { security: 0, conflict: 0, budget: 0, hygiene: 0 },
    counts: { critical: 0, warning: 0, info: 0 },
  };
  const stats = report?.stats || { thirdPartyPlugins: 0 };
  const budget = report?.summaries?.budget || { totalDiskBytes: 0, totalEstimatedTokens: 0 };
  const diff = report?.diff;

  let deltaSuffix = '';
  if (diff && typeof diff.overallDelta === 'number' && diff.overallDelta !== 0) {
    deltaSuffix = `，较上次 ${diff.overallDelta > 0 ? `+${diff.overallDelta}` : diff.overallDelta} 分`;
  }

  const lines = [
    `🩺 DSH 插件体检（${clean(report?.profile || 'default')}）：${scores.overall} / 100（评级 ${scores.grade}${deltaSuffix}）`,
    `安全 ${scores.categoryScores?.security ?? 0} · 冲突 ${scores.categoryScores?.conflict ?? 0} · 体积 ${scores.categoryScores?.budget ?? 0} · 残骸 ${scores.categoryScores?.hygiene ?? 0} | 严重 ${scores.counts?.critical ?? 0} · 警告 ${scores.counts?.warning ?? 0} · 提示 ${scores.counts?.info ?? 0}`,
    `第三方插件 ${stats.thirdPartyPlugins ?? 0} 个 · 磁盘 ${formatBytes(budget.totalDiskBytes || 0)} · 预估常驻 ~${budget.totalEstimatedTokens || 0} Tokens/轮`,
    `体检工具：@qingfeng155/dsh-checkup (${REPO_URL})`,
  ];

  return lines.join('\n') + '\n';
}
