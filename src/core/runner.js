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

const SEVERITY_ORDER = { critical: 0, warning: 1, info: 2 };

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

  return {
    version: '0.1.0',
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
}
