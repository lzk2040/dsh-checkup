#!/usr/bin/env node
import {
  applyFix,
  bisectMark,
  bisectReset,
  bisectStart,
  bisectStatus,
  formatBytes,
  formatMarkdownReport,
  formatShareSummary,
  listSnapshots,
  resolveDshHome,
  rollbackSnapshot,
  runCheckup,
  selectDefaultProfile,
} from '../core/index.js';

const VALID_FAIL_ON = new Set(['critical', 'warning', 'info']);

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
  const opts = {
    json: false,
    markdown: false,
    share: false,
    noHistory: false,
    help: false,
    dryRun: false,
    listSnapshots: false,
    disableCulprit: false,
    exclude: [],
    bisectAction: null,
  };
  const positionals = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json') opts.json = true;
    else if (arg === '--markdown') opts.markdown = true;
    else if (arg === '--share') opts.share = true;
    else if (arg === '--no-history') opts.noHistory = true;
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--list-snapshots') opts.listSnapshots = true;
    else if (arg === '--disable-culprit') opts.disableCulprit = true;
    else if (arg === '-h' || arg === '--help') opts.help = true;
    else if ((arg === '-p' || arg === '--profile') && argv[i + 1]) opts.profile = argv[++i];
    else if (arg === '--dsh-home' && argv[i + 1]) opts.dshHome = argv[++i];
    else if ((arg === '-c' || arg === '--category') && argv[i + 1]) opts.category = argv[++i];
    else if (arg === '--fix' && argv[i + 1]) opts.fix = argv[++i];
    else if (arg === '--target' && argv[i + 1]) opts.target = argv[++i];
    else if (arg === '--rollback' && argv[i + 1]) opts.rollback = argv[++i];
    else if (arg === '--fail-on') {
      opts.failOn = argv[i + 1] || '';
      if (argv[i + 1]) i++;
    } else if (arg === '--exclude' && argv[i + 1]) {
      const parts = argv[++i]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      opts.exclude.push(...parts);
    } else if (!arg.startsWith('-')) {
      positionals.push(arg);
    }
  }
  if (positionals[0] === 'bisect') {
    opts.bisectAction = positionals[1] || 'status';
  }
  return opts;
}

function shouldFailGate(issues, failOn) {
  if (!failOn) return false;
  const counts = { critical: 0, warning: 0, info: 0 };
  for (const item of issues) {
    if (counts[item.severity] !== undefined) counts[item.severity]++;
  }
  if (failOn === 'critical') return counts.critical > 0;
  if (failOn === 'warning') return counts.critical + counts.warning > 0;
  if (failOn === 'info') return counts.critical + counts.warning + counts.info > 0;
  return false;
}

function printHelp() {
  console.log(`dsh-checkup — DeepSeek Harness 插件全面体检医生

用法:
  dsh-checkup [选项]
  dsh-checkup bisect <start|good|bad|status|history|reset> [选项]

体检选项:
  -p, --profile <name>     指定体检的 profile（默认自动识别 desktop/web）
  --dsh-home <path>        指定 DSH 主目录（默认 ~/.dsh 或 $DSH_HOME）
  -c, --category <name>    仅显示指定维度 (security|conflict|budget|hygiene)
  --json                   以 JSON 格式输出结构化结果
  --markdown               输出已脱敏的 Markdown 报告（可直接粘贴至 GitHub Issue）
  --share                  输出适合群聊/社区晒分的 4 行脱敏短摘要
  --no-history             本次体检不写入历史记录（仍读取上次记录做对比）
  --fail-on <level>        CI 质量门禁：达到指定级别 (critical|warning|info) 时返回退出码 2

离线二分排错（专治白屏/运行时冲突，自动写前快照）:
  bisect start             创建基线快照并开始折半停用第三方插件
  bisect good              标记当前配置正常（问题消失），继续收敛
  bisect bad               标记当前配置异常（问题仍在），继续收敛
  bisect status            查看当前二分排错进度与上次归档记录
  bisect history           查看最近归档的二分排错历史记录
  bisect reset             回滚基线快照、归档结果并结束会话（配合 --disable-culprit 仅禁用元凶）
  --exclude <a,b>          bisect start 时强制保留不参与禁用的插件（逗号分隔）
  --disable-culprit        配合 bisect reset 恢复其余插件并安全禁用已锁定的元凶

可逆修复与回滚选项（写前强制快照）:
  --fix <action>           执行白名单修复 (archive-backups | remove-idle-deps | disable-plugin | fix-broken-patch-line)
  --target <plugin>        配合 --fix disable-plugin 指定要禁用的插件名
  --dry-run                仅预演将要修改的内容，不写入磁盘
  --list-snapshots         列出当前 profile 的所有历史快照
  --rollback <snapshotId>  一键回滚到指定快照
  -h, --help               显示帮助信息
`);
}

function formatUntrackedPatches(list) {
  return (list || []).map((e) => `${e.name} (id: ${e.id}, L${e.lineNo})`).join(', ');
}

function renderBisectState(state) {
  const untracked = state.untrackedPatchEntries || [];

  if (state.status === 'found') {
    console.log(
      `\n${ANSI.green}${ANSI.bold}🎯 已精准锁定元凶插件：${state.culprit}${ANSI.reset}（共耗时 ${state.step} 步）`
    );
    console.log(
      `  ${ANSI.cyan}恢复其余插件并仅禁用元凶:${ANSI.reset} dsh-checkup bisect reset --profile ${state.profile} --disable-culprit`
    );
    console.log(
      `  ${ANSI.gray}仅恢复全部原始插件:${ANSI.reset}       dsh-checkup bisect reset --profile ${state.profile}\n`
    );
    return;
  }

  if (state.status === 'inconclusive') {
    console.log(
      `\n${ANSI.yellow}${ANSI.bold}⚠️ 已禁用全部候选第三方插件，问题依然复现${ANSI.reset}`
    );
    if (untracked.length > 0) {
      console.log(
        `  ${ANSI.yellow}重点排查 (cordis.patch.yml):${ANSI.reset} 检测到 ${untracked.length} 个未纳入 bundles 二分的第三方挂载项：${formatUntrackedPatches(untracked)}`
      );
      console.log(`  为防改坏 YAML 语法，bisect 不会自动改写 cordis.patch.yml，请对照行号手动核查或先备份后测试。`);
    } else {
      console.log(`  故障大概率来自 DSH 核心、被排除的官方包或配置文件本身。`);
    }
    console.log(
      `  ${ANSI.cyan}一键恢复基线快照:${ANSI.reset} dsh-checkup bisect reset --profile ${state.profile}\n`
    );
    return;
  }

  console.log(
    `\n${ANSI.bold}🔎 二分排错 [Step ${state.step}]${ANSI.reset} ${ANSI.gray}Profile: ${state.profile} · 剩余嫌疑 ${state.suspects.length} 个（预计最多还需 ${state.estimatedRemainingSteps} 步）${ANSI.reset}`
  );
  console.log(`  基线快照: ${ANSI.gray}${state.baselineSnapshotId}${ANSI.reset}`);
  console.log(`  ${ANSI.yellow}本轮临时禁用 (${state.disabledHalf.length}):${ANSI.reset} ${state.disabledHalf.join(', ')}`);
  console.log(
    `  ${ANSI.green}本轮保持启用 (${state.enabledHalf.length}):${ANSI.reset} ${state.enabledHalf.join(', ') || '(仅基线与已排除项)'}`
  );
  if (untracked.length > 0) {
    console.log(
      `  ${ANSI.yellow}注意 (cordis.patch.yml):${ANSI.reset} 另有 ${untracked.length} 个未在 bundles 声明的第三方挂载项（不参与自动折半）：${formatUntrackedPatches(untracked)}`
    );
  }
  console.log(
    `\n  👉 请重启 DSH 验证：正常执行 ${ANSI.green}dsh-checkup bisect good --profile ${state.profile}${ANSI.reset}，仍异常执行 ${ANSI.red}dsh-checkup bisect bad --profile ${state.profile}${ANSI.reset}\n`
  );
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

  console.log(`\n${ANSI.bold}🩺 DSH 插件体检报告 (@qingfeng155/dsh-checkup v${report.version})${ANSI.reset}`);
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
  if (report.diff) {
    const d = report.diff;
    if (d.unchanged) {
      console.log(`较上次体检: ${ANSI.gray}无变化（与上次结果一致）${ANSI.reset}`);
    } else {
      const parts = [];
      if (d.overallDelta !== 0) {
        const dc = d.overallDelta > 0 ? ANSI.green : ANSI.red;
        parts.push(`${dc}分数 ${d.overallDelta > 0 ? `+${d.overallDelta}` : d.overallDelta}${ANSI.reset}`);
      }
      if (d.addedCount > 0) parts.push(`${ANSI.yellow}新增 ${d.addedCount} 项问题${ANSI.reset}`);
      if (d.resolvedCount > 0) parts.push(`${ANSI.green}已解决 ${d.resolvedCount} 项${ANSI.reset}`);
      if (Math.abs(d.diskBytesDelta || 0) >= 1024) {
        const sign = d.diskBytesDelta > 0 ? '+' : '-';
        parts.push(`体积 ${sign}${formatBytes(Math.abs(d.diskBytesDelta))}`);
      }
      if (d.estimatedTokensDelta) {
        parts.push(`Token ${d.estimatedTokensDelta > 0 ? `+${d.estimatedTokensDelta}` : d.estimatedTokensDelta}`);
      }
      console.log(`较上次体检: ${parts.join(' · ')}`);
    }
  }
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
    if (opts.failOn !== undefined && !VALID_FAIL_ON.has(opts.failOn)) {
      throw new Error(`无效的 --fail-on 级别 "${opts.failOn}"，可选值：critical | warning | info`);
    }

    const dshHome = resolveDshHome(opts.dshHome);

    if (opts.bisectAction) {
      const action = opts.bisectAction;
      if (action === 'start') {
        const state = bisectStart({ dshHome, profile: opts.profile, exclude: opts.exclude });
        if (opts.json) console.log(JSON.stringify(state, null, 2));
        else renderBisectState(state);
        return;
      }
      if (action === 'good' || action === 'bad') {
        const state = bisectMark({ dshHome, profile: opts.profile, verdict: action });
        if (opts.json) console.log(JSON.stringify(state, null, 2));
        else renderBisectState(state);
        return;
      }
      if (action === 'status') {
        const res = bisectStatus({ dshHome, profile: opts.profile });
        if (opts.json) {
          console.log(JSON.stringify(res, null, 2));
        } else if (!res.active) {
          console.log(`\nProfile "${res.profile}" 当前没有进行中的 bisect 会话。`);
          const lastFound = (res.history || []).find((h) => h?.culprit);
          const lastEntry = lastFound || (res.history || [])[0];
          if (lastEntry) {
            if (lastEntry.culprit) {
              const modeTag = lastEntry.disabledCulprit ? '已安全禁用' : '已回滚恢复全部插件';
              console.log(
                `  ${ANSI.cyan}最近锁定元凶:${ANSI.reset} ${ANSI.bold}${lastEntry.culprit}${ANSI.reset}（耗时 ${lastEntry.step} 步 · ${modeTag} · ${lastEntry.finishedAt}）`
              );
            } else {
              console.log(
                `  ${ANSI.gray}最近排错记录: 状态 ${lastEntry.status}（第 ${lastEntry.step} 步结束 · ${lastEntry.finishedAt}）${ANSI.reset}`
              );
            }
          }
          console.log('');
        } else {
          renderBisectState(res.state);
        }
        return;
      }
      if (action === 'history' || action === 'log') {
        const res = bisectStatus({ dshHome, profile: opts.profile });
        const list = res.history || [];
        if (opts.json) {
          console.log(JSON.stringify({ profile: res.profile, history: list }, null, 2));
        } else if (list.length === 0) {
          console.log(`\nProfile "${res.profile}" 暂无已归档的 bisect 历史记录。\n`);
        } else {
          console.log(`\n🔎 Profile "${res.profile}" 二分排错历史记录 (${list.length} 条):`);
          for (const item of list) {
            const label = item.culprit
              ? `${ANSI.green}锁定元凶 ${item.culprit}${ANSI.reset}${item.disabledCulprit ? ' [已禁用]' : ' [仅恢复基线]'}`
              : `${ANSI.gray}状态 ${item.status}${ANSI.reset}`;
            console.log(`  - ${item.finishedAt}  |  ${item.step} 步  |  ${label}`);
          }
          console.log('');
        }
        return;
      }
      if (action === 'reset') {
        const res = bisectReset({
          dshHome,
          profile: opts.profile,
          disableCulprit: opts.disableCulprit,
        });
        if (opts.json) {
          console.log(JSON.stringify(res, null, 2));
        } else {
          console.log(
            `\n${ANSI.green}✓ 已回滚基线快照 ${res.restoredSnapshotId} 并结束 bisect 会话${ANSI.reset}`
          );
          if (res.disabledCulprit) {
            console.log(
              `  ${ANSI.cyan}已安全禁用元凶插件:${ANSI.reset} ${res.disabledCulprit}（新快照 ${res.disableSnapshotId} 可随时撤销）`
            );
          } else if (res.culprit) {
            console.log(
              `  ${ANSI.cyan}已归档元凶记录:${ANSI.reset} ${res.culprit}（随时可通过 dsh-checkup bisect history 查看）`
            );
          }
          console.log('');
        }
        return;
      }
      throw new Error(`不支持的 bisect 子命令 "${action}"，可选：start | good | bad | status | history | reset`);
    }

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

    const report = runCheckup({
      dshHome,
      profile: opts.profile,
      saveHistory: !opts.noHistory,
    });
    if (opts.share) {
      process.stdout.write(formatShareSummary(report, { redact: true }));
    } else if (opts.markdown) {
      process.stdout.write(formatMarkdownReport(report, { redact: true, category: opts.category }));
    } else if (opts.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      renderReport(report, opts.category);
    }

    const gatedIssues = opts.category
      ? report.issues.filter((i) => i.category === opts.category)
      : report.issues;
    if (shouldFailGate(gatedIssues, opts.failOn)) {
      process.exitCode = 2;
    }
  } catch (err) {
    console.error(`${ANSI.red}执行失败:${ANSI.reset} ${err.message}`);
    process.exit(1);
  }
}

main();
