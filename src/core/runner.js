import fs from 'node:fs';
import {
  listProfiles,
  loadProfileContext,
  resolveDshHome,
  selectDefaultProfile,
} from './dsh-env.js';
import { runSecurityAudit } from './rules/security.js';
import { runConflictAudit } from './rules/conflict.js';
import { runBudgetAudit } from './rules/budget.js';
import { runHygieneAudit } from './rules/hygiene.js';
import { computeScores } from './scorer.js';
import { computeCheckupDiff, readLastCheckup, saveLastCheckup } from './history.js';
import { readBisectHistory } from './bisect.js';

const SEVERITY_ORDER = { critical: 0, warning: 1, info: 2 };

function readPackageVersion() {
  try {
    const pkgUrl = new URL('../../package.json', import.meta.url);
    const parsed = JSON.parse(fs.readFileSync(pkgUrl, 'utf8'));
    return typeof parsed?.version === 'string' && parsed.version ? parsed.version : '0.4.0';
  } catch {
    return '0.4.0';
  }
}

const PKG_VERSION = readPackageVersion();

/**
 * 执行一次完整的只读体检，返回结构化报告
 */
export function runCheckup(options = {}) {
  const startedAt = Date.now();
  const dshHome = resolveDshHome(options.dshHome);

  if (!fs.existsSync(dshHome)) {
    throw new Error(`未找到 DSH 目录：${dshHome}（可通过 --dsh-home 指定）`);
  }

  const availableProfiles = listProfiles(dshHome);
  const profileName = selectDefaultProfile(dshHome, options.profile);
  if (!profileName) {
    throw new Error(`在 ${dshHome}/profiles 下未找到任何 profile`);
  }

  const ctx = loadProfileContext(dshHome, profileName);

  const security = runSecurityAudit(ctx);
  const conflict = runConflictAudit(ctx);
  const budget = runBudgetAudit(ctx);
  const hygiene = runHygieneAudit(ctx);

  const issues = [
    ...security.issues,
    ...conflict.issues,
    ...budget.issues,
    ...hygiene.issues,
  ].sort((a, b) => (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9));

  const scores = computeScores(issues);

  const report = {
    version: PKG_VERSION,
    timestamp: new Date().toISOString(),
    durationMs: Date.now() - startedAt,
    dshHome,
    profile: profileName,
    availableProfiles,
    stats: {
      totalDependencies: ctx.plugins.length,
      thirdPartyPlugins: ctx.plugins.filter((p) => !p.official).length,
      enabledBundles: ctx.bundles.length,
    },
    scores,
    summaries: {
      security: security.summary,
      conflict: conflict.summary,
      budget: budget.summary,
      hygiene: hygiene.summary,
    },
    issues,
  };

  const previous = readLastCheckup(dshHome, profileName);
  report.diff = computeCheckupDiff(previous, report);

  const bisectHistory = readBisectHistory(dshHome, profileName);
  report.lastBisect = bisectHistory.find((item) => item?.culprit) || bisectHistory[0] || null;

  if (options.saveHistory !== false) {
    saveLastCheckup(dshHome, profileName, report);
  }

  return report;
}
