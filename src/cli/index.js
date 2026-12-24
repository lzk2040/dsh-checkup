#!/usr/bin/env node
import {
  applyFix,
  formatBytes,
  listSnapshots,
  resolveDshHome,
  rollbackSnapshot,
  runCheckup,
  selectDefaultProfile,
} from '../core/index.js';

const ANSI = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  cyan: '\x1b[36m',
  gray: '\x1b[90m',
};

const CAT_LABELS = {
  security: '安全与权限',
  conflict: '冲突与劫持',
  budget: '体积与 Token 税',
  hygiene: '兼容与环境残骸',
};

const SEV_STYLE = {
  critical: { tag: '严重', color: ANSI.red },
  warning: { tag: '警告', color: ANSI.yellow },
  info: { tag: '提示', color: ANSI.cyan },
};

function parseArgs(argv) {
  const opts = { json: false, help: false, dryRun: false, listSnapshots: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json') opts.json = true;
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--list-snapshots') opts.listSnapshots = true;
    else if (arg === '-h' || arg === '--help') opts.help = true;
    else if ((arg === '-p' || arg === '--profile') && argv[i + 1]) opts.profile = argv[++i];
    else if (arg === '--dsh-home' && argv[i + 1]) opts.dshHome = argv[++i];
    else if ((arg === '-c' || arg === '--category') && argv[i + 1]) opts.category = argv[++i];
    else if (arg === '--fix' && argv[i + 1]) opts.fix = argv[++i];
    else if (arg === '--target' && argv[i + 1]) opts.target = argv[++i];
    else if (arg === '--rollback' && argv[i + 1]) opts.rollback = argv[++i];
  }
  return opts;
}

function printHelp() {
  console.log(`dsh-checkup — DeepSeek Harness 插件全面体检医生

用法:
  dsh-checkup [选项]

体检选项:
  -p, --profile <name>     指定体检的 profile（默认自动识别 desktop/web）
  --dsh-home <path>        指定 DSH 主目录（默认 ~/.dsh 或 $DSH_HOME）
  -c, --category <name>    仅显示指定维度 (security|conflict|budget|hygiene)
  --json                   以 JSON 格式输出结构化结果

可逆修复与回滚选项（写前强制快照）:
  --fix <action>           执行白名单修复 (archive-backups | remove-idle-deps | disable-plugin | fix-broken-patch-line)
  --target <plugin>        配合 --fix disable-plugin 指定要禁用的插件名
  --dry-run                仅预演将要修改的内容，不写入磁盘
  --list-snapshots         列出当前 profile 的所有历史快照
  --rollback <snapshotId>  一键回滚到指定快照
  -h, --help               显示帮助信息
`);
}

function scoreColor(score) {
  if (score >= 90) return ANSI.green;
  if (score >= 75) return ANSI.cyan;
  if (score >= 60) return ANSI.yellow;
  return ANSI.red;
}

function displayWidth(str) {
  let w = 0;
  for (const ch of str) {
    w += ch.charCodeAt(0) > 0x7f ? 2 : 1;
  }
  return w;
}

function padDisplayEnd(str, targetWidth) {
  const pad = Math.max(0, targetWidth - displayWidth(str));
  return str + ' '.repeat(pad);
}

function renderReport(report, categoryFilter) {
  const { scores, stats, summaries } = report;
  const c = scoreColor(scores.overall);

  console.log(`\n${ANSI.bold}🩺 DSH 插件体检报告 (@lzk2040/dsh-checkup v${report.version})${ANSI.reset}`);
  console.log(
    `${ANSI.gray}目录: ${report.dshHome}  |  Profile: ${report.profile} (可用: ${report.availableProfiles.join(', ')})  |  耗时: ${report.durationMs}ms${ANSI.reset}`
  );
  console.log('─'.repeat(72));

  console.log(
    `综合健康分: ${c}${ANSI.bold}${scores.overall} / 100  [评级 ${scores.grade}]${ANSI.reset}   ` +
      `${ANSI.red}严重 ${scores.counts.critical}${ANSI.reset}  ` +
      `${ANSI.yellow}警告 ${scores.counts.warning}${ANSI.reset}  ` +
      `${ANSI.cyan}提示 ${scores.counts.info}${ANSI.reset}`
  );
  console.log(
    `插件概览  : 依赖总数 ${stats.totalDependencies}（第三方 ${stats.thirdPartyPlugins}），已启用 Bundles ${stats.enabledBundles}，第三方体积 ${formatBytes(summaries.budget.totalDiskBytes)}`
  );
  console.log('');

  console.log(`${ANSI.bold}四维得分:${ANSI.reset}`);
  for (const [key, label] of Object.entries(CAT_LABELS)) {
    const val = scores.categoryScores[key];
    const barLen = Math.round(val / 5);
    const bar = '█'.repeat(barLen) + '░'.repeat(20 - barLen);
    console.log(
      `  ${padDisplayEnd(label, 18)} ${scoreColor(val)}${bar} ${String(val).padStart(3)} 分${ANSI.reset}`
    );
  }

  const topDisk = summaries.budget.topDiskPlugins || [];
  if (topDisk.length > 0 && (!categoryFilter || categoryFilter === 'budget')) {
    console.log(`\n${ANSI.bold}第三方插件体积 Top ${topDisk.length}:${ANSI.reset}`);
    for (const item of topDisk) {
      const status = item.enabled ? `${ANSI.green}已启用${ANSI.reset}` : `${ANSI.gray}未启用${ANSI.reset}`;
      console.log(
        `  - ${item.name.padEnd(32)} ${formatBytes(item.diskBytes).padStart(10)}  [${status}]  静态工具数: ${item.toolCount}`
      );
    }
  }

  const filtered = categoryFilter
    ? report.issues.filter((i) => i.category === categoryFilter)
    : report.issues;

  console.log(`\n${ANSI.bold}发现的问题 (${filtered.length} 项):${ANSI.reset}`);
  if (filtered.length === 0) {
    console.log(`  ${ANSI.green}✓ 太棒了！未发现异常问题。${ANSI.reset}\n`);
    return;
  }

  filtered.forEach((issue, idx) => {
    const st = SEV_STYLE[issue.severity] || SEV_STYLE.info;
    const catLabel = CAT_LABELS[issue.category] || issue.category;
    console.log(
      `\n${idx + 1}. ${st.color}[${st.tag}]${ANSI.reset} ${ANSI.bold}${issue.title}${ANSI.reset} ${ANSI.gray}(${catLabel} · ${issue.plugin})${ANSI.reset}`
    );
    console.log(`   详情: ${issue.detail}`);
    console.log(`   建议: ${ANSI.green}${issue.suggestion}${ANSI.reset}`);
    if (issue.fixAction) {
      const targetFlag = issue.fixAction.target ? ` --target ${issue.fixAction.target}` : '';
      console.log(
        `   ${ANSI.cyan}可逆修复: dsh-checkup --profile ${report.profile} --fix ${issue.fixAction.action}${targetFlag} --dry-run${ANSI.reset}`
      );
    }
  });
  console.log('');
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    process.exit(0);
  }

  try {
    const dshHome = resolveDshHome(opts.dshHome);

    if (opts.listSnapshots) {
      const profileName = selectDefaultProfile(dshHome, opts.profile);
      const snapshots = profileName ? listSnapshots(dshHome, profileName) : [];
      if (opts.json) {
        console.log(JSON.stringify({ profile: profileName, snapshots }, null, 2));
      } else {
        console.log(`\n📦 Profile "${profileName}" 历史快照 (${snapshots.length} 个):`);
        for (const s of snapshots) {
          console.log(`  - ${s.id}  |  ${s.createdAt}  |  ${s.summary || s.action}`);
        }
        console.log('');
      }
      return;
    }

    if (opts.fix) {
      const result = applyFix({
        dshHome,
        profile: opts.profile,
        action: opts.fix,
        target: opts.target,
        dryRun: opts.dryRun,
      });
      if (opts.json) {
        console.log(JSON.stringify(result, null, 2));
      } else {
        console.log(`\n${ANSI.green}✓ ${result.summary}${ANSI.reset}`);
        if (result.affected?.length > 0) {
          console.log(`  受影响项 (${result.affected.length}): ${result.affected.slice(0, 10).join(', ')}${result.affected.length > 10 ? ' ...' : ''}`);
        }
        if (result.snapshotId) {
          console.log(`  ${ANSI.gray}如需撤销: dsh-checkup --profile ${result.profile} --rollback ${result.snapshotId}${ANSI.reset}`);
        }
        console.log('');
      }
      return;
    }

    if (opts.rollback) {
      const profileName = selectDefaultProfile(dshHome, opts.profile);
      const result = rollbackSnapshot({
        dshHome,
        profileName,
        snapshotId: opts.rollback,
      });
      if (opts.json) {
        console.log(JSON.stringify(result, null, 2));
      } else {
        console.log(
          `\n${ANSI.green}✓ 已回滚快照 ${result.snapshotId}${ANSI.reset}（恢复配置 ${result.restoredFiles.length} 个，还原归档文件 ${result.restoredArchived.length} 个）\n`
        );
      }
      return;
    }

    const report = runCheckup({ dshHome, profile: opts.profile });
    if (opts.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      renderReport(report, opts.category);
    }
  } catch (err) {
    console.error(`${ANSI.red}执行失败:${ANSI.reset} ${err.message}`);
    process.exit(1);
  }
}

main();
