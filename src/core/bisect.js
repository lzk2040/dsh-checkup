import fs from 'node:fs';
import path from 'node:path';
import {
  isOfficialPackage,
  loadProfileContext,
  readJsonSafe,
  resolveDshHome,
  selectDefaultProfile,
} from './dsh-env.js';
import { applyFix } from './fixer.js';
import { createSnapshot, getSnapshotsDir, rollbackSnapshot } from './snapshot.js';

const SELF_PLUGIN_NAME = '@qingfeng155/dsh-checkup';
const MAX_BISECT_HISTORY = 10;

/**
 * 获取目标 profile 的 bisect 状态文件路径
 */
export function getBisectStatePath(dshHome, profileName) {
  return path.join(getSnapshotsDir(dshHome, profileName), 'bisect-state.json');
}

/**
 * 获取目标 profile 的 bisect 历史归档文件路径
 */
export function getBisectHistoryPath(dshHome, profileName) {
  return path.join(getSnapshotsDir(dshHome, profileName), 'bisect-history.json');
}

/**
 * 只读读取已归档的 bisect 历史记录（按时间倒序，异常或不存在时返回空数组）
 */
export function readBisectHistory(dshHome, profileName) {
  try {
    const historyPath = getBisectHistoryPath(dshHome, profileName);
    if (!fs.existsSync(historyPath)) return [];
    const { data, error } = readJsonSafe(historyPath);
    if (error || !Array.isArray(data)) return [];
    return data;
  } catch {
    return [];
  }
}

function appendBisectHistory(dshHome, profileName, entry) {
  try {
    const historyPath = getBisectHistoryPath(dshHome, profileName);
    const prev = readBisectHistory(dshHome, profileName);
    const next = [entry, ...prev].slice(0, MAX_BISECT_HISTORY);
    fs.mkdirSync(path.dirname(historyPath), { recursive: true });
    fs.writeFileSync(historyPath, JSON.stringify(next, null, 2) + '\n', 'utf8');
  } catch {
    // 历史归档写入失败绝不阻塞回滚主流程
  }
}

function dedupePreserveOrder(items) {
  const seen = new Set();
  const out = [];
  for (const item of items || []) {
    if (typeof item !== 'string' || !item.trim()) continue;
    if (!seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out;
}

function estimateRemainingSteps(suspectCount, confirmedClean) {
  if (suspectCount <= 0) return 0;
  if (suspectCount === 1 && confirmedClean) return 0;
  return Math.max(1, Math.ceil(Math.log2(suspectCount + (confirmedClean ? 0 : 1))));
}

function writeBisectState(statePath, state) {
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2) + '\n', 'utf8');
}

function readBisectState(statePath) {
  if (!fs.existsSync(statePath)) return null;
  const { data, error } = readJsonSafe(statePath);
  if (error || !data || typeof data !== 'object') {
    throw new Error(`bisect 状态文件损坏：${statePath}。请检查快照并使用 --rollback 恢复后删除该文件。`);
  }
  return data;
}

function writeProfileBundles(pkgPath, baselineOrder, activeSet) {
  const { data: pkg, error } = readJsonSafe(pkgPath);
  if (error || !pkg || !pkg.dsh?.profile || !Array.isArray(pkg.dsh.profile.bundles)) {
    throw new Error(`无法读取或写入 profile package.json：${pkgPath}`);
  }
  const nextPkg = structuredClone(pkg);
  nextPkg.dsh.profile.bundles = baselineOrder.filter((name) => activeSet.has(name));
  fs.writeFileSync(pkgPath, JSON.stringify(nextPkg, null, 2) + '\n', 'utf8');
  return nextPkg.dsh.profile.bundles;
}

function resolveProfileOrThrow(customHome, requestedProfile) {
  const dshHome = resolveDshHome(customHome);
  const profileName = selectDefaultProfile(dshHome, requestedProfile);
  if (!profileName) {
    throw new Error(`在 ${dshHome}/profiles 下未找到可用的 DSH profile`);
  }
  return { dshHome, profileName };
}

function collectUntrackedPatchEntries(ctx, baselineOrder) {
  if (!ctx?.patch?.exists || !Array.isArray(ctx.patch.entries)) return [];
  const baselineSet = new Set(baselineOrder);

  // 按文档顺序合并同 id 条目（Cordis patch 后项覆盖前项），仅看顶层/insert 直接挂载项（indent <= 2）
  const mergedById = new Map();
  for (const entry of ctx.patch.entries) {
    if (entry.indent > 2) continue;
    const prev = mergedById.get(entry.id);
    if (!prev) {
      mergedById.set(entry.id, {
        id: entry.id,
        name: entry.name || null,
        lineNo: entry.lineNo,
        disabled: entry.disabled === true,
      });
    } else {
      if (entry.name) prev.name = entry.name;
      if (entry.disabled !== null && entry.disabled !== undefined) {
        prev.disabled = entry.disabled === true;
      }
    }
  }

  const seenNames = new Set();
  const untracked = [];
  for (const item of mergedById.values()) {
    if (!item.name || item.disabled) continue;
    if (isOfficialPackage(item.name) || item.name === SELF_PLUGIN_NAME) continue;
    if (baselineSet.has(item.name)) continue;
    if (seenNames.has(item.name)) continue;
    seenNames.add(item.name);
    untracked.push({ id: item.id, name: item.name, lineNo: item.lineNo });
  }
  return untracked;
}

/**
 * 启动一次基于快照的二分排错会话（自动保留官方包与 dsh-checkup 自身）
 */
export function bisectStart({ dshHome: customHome, profile, exclude = [] } = {}) {
  const { dshHome, profileName } = resolveProfileOrThrow(customHome, profile);
  const statePath = getBisectStatePath(dshHome, profileName);

  if (fs.existsSync(statePath)) {
    throw new Error(
      `Profile "${profileName}" 已存在尚未重置的 bisect 会话。请先运行 "dsh-checkup bisect status" 查看或 "dsh-checkup bisect reset" 恢复基线快照后再重新开始。`
    );
  }

  const ctx = loadProfileContext(dshHome, profileName);
  if (!ctx.pkg || !Array.isArray(ctx.pkg?.dsh?.profile?.bundles)) {
    throw new Error(`无法读取 profile "${profileName}" 的 dsh.profile.bundles`);
  }

  const baselineOrder = dedupePreserveOrder(ctx.pkg.dsh.profile.bundles);
  const excludeSet = new Set(dedupePreserveOrder(exclude));
  const untrackedPatchEntries = collectUntrackedPatchEntries(ctx, baselineOrder);

  const fixedBundles = [];
  const candidates = [];
  for (const name of baselineOrder) {
    if (isOfficialPackage(name) || name === SELF_PLUGIN_NAME || excludeSet.has(name)) {
      fixedBundles.push(name);
    } else {
      candidates.push(name);
    }
  }

  if (candidates.length === 0) {
    if (untrackedPatchEntries.length > 0) {
      const patchSummary = untrackedPatchEntries.map((e) => `${e.name} (L${e.lineNo})`).join(', ');
      throw new Error(
        `Profile "${profileName}" 的 package.json bundles 中没有可二分排查的第三方已启用插件；但在 cordis.patch.yml 中检测到 ${untrackedPatchEntries.length} 个未纳管的第三方挂载项：${patchSummary}，请对照行号手动排查。`
      );
    }
    throw new Error(`Profile "${profileName}" 没有可二分排查的第三方已启用插件。`);
  }

  const snap = createSnapshot({
    dshHome,
    profileName,
    action: 'bisect-baseline',
    summary: `二分排错基线快照（共 ${candidates.length} 个第三方候选插件）`,
  });

  const cut = Math.ceil(candidates.length / 2);
  const disabledHalf = candidates.slice(0, cut);
  const enabledHalf = candidates.slice(cut);

  const activeSet = new Set([...fixedBundles, ...enabledHalf]);
  const activeBundles = writeProfileBundles(ctx.pkgPath, baselineOrder, activeSet);

  const now = new Date().toISOString();
  const state = {
    version: 1,
    profile: profileName,
    status: 'in_progress',
    baselineSnapshotId: snap.id,
    startedAt: now,
    updatedAt: now,
    baselineOrder,
    fixedBundles,
    cleared: [],
    suspects: candidates,
    disabledHalf,
    enabledHalf,
    activeBundles,
    untrackedPatchEntries,
    confirmedCleanWithoutSuspects: false,
    step: 1,
    estimatedRemainingSteps: estimateRemainingSteps(candidates.length, false),
    culprit: null,
    history: [],
  };

  writeBisectState(statePath, state);
  return state;
}

/**
 * 标记当前二分测试步的验证结果（good = 问题消失，bad = 问题仍复现）
 */
export function bisectMark({ dshHome: customHome, profile, verdict } = {}) {
  if (verdict !== 'good' && verdict !== 'bad') {
    throw new Error(`无效的 bisect 判定值 "${verdict}"，仅支持 good 或 bad`);
  }

  const { dshHome, profileName } = resolveProfileOrThrow(customHome, profile);
  const statePath = getBisectStatePath(dshHome, profileName);
  const state = readBisectState(statePath);

  if (!state) {
    throw new Error(`Profile "${profileName}" 当前没有进行中的 bisect 会话，请先运行 "dsh-checkup bisect start"。`);
  }

  if (state.status !== 'in_progress') {
    throw new Error(
      `当前 bisect 会话已结束（状态: ${state.status}${state.culprit ? `，元凶: ${state.culprit}` : ''}）。请运行 "dsh-checkup bisect reset"${state.culprit ? ' 或 "dsh-checkup bisect reset --disable-culprit"' : ''} 收尾。`
    );
  }

  const now = new Date().toISOString();
  const history = [
    ...(state.history || []),
    {
      step: state.step,
      verdict,
      disabledHalf: state.disabledHalf,
      enabledHalf: state.enabledHalf,
      at: now,
    },
  ];

  let nextSuspects;
  let nextCleared = [...(state.cleared || [])];
  let confirmedClean = Boolean(state.confirmedCleanWithoutSuspects);

  if (verdict === 'good') {
    nextSuspects = [...state.disabledHalf];
    nextCleared = dedupePreserveOrder([...nextCleared, ...state.enabledHalf]);
    confirmedClean = true;

    if (nextSuspects.length === 1) {
      const doneState = {
        ...state,
        status: 'found',
        culprit: nextSuspects[0],
        suspects: nextSuspects,
        cleared: nextCleared,
        confirmedCleanWithoutSuspects: confirmedClean,
        disabledHalf: nextSuspects,
        enabledHalf: [],
        estimatedRemainingSteps: 0,
        updatedAt: now,
        history,
      };
      writeBisectState(statePath, doneState);
      return doneState;
    }
  } else {
    nextSuspects = [...state.enabledHalf];

    if (nextSuspects.length === 0) {
      const doneState = {
        ...state,
        status: 'inconclusive',
        culprit: null,
        suspects: [],
        cleared: nextCleared,
        confirmedCleanWithoutSuspects: confirmedClean,
        disabledHalf: [],
        enabledHalf: [],
        estimatedRemainingSteps: 0,
        updatedAt: now,
        history,
      };
      writeBisectState(statePath, doneState);
      return doneState;
    }

    if (nextSuspects.length === 1 && confirmedClean) {
      const doneState = {
        ...state,
        status: 'found',
        culprit: nextSuspects[0],
        suspects: nextSuspects,
        cleared: nextCleared,
        confirmedCleanWithoutSuspects: confirmedClean,
        disabledHalf: nextSuspects,
        enabledHalf: [],
        estimatedRemainingSteps: 0,
        updatedAt: now,
        history,
      };
      writeBisectState(statePath, doneState);
      return doneState;
    }
  }

  // 进入下一轮折半测试
  const cut = Math.ceil(nextSuspects.length / 2);
  const nextDisabledHalf = nextSuspects.slice(0, cut);
  const nextEnabledHalf = nextSuspects.slice(cut);

  const ctx = loadProfileContext(dshHome, profileName);
  const activeSet = new Set([...state.fixedBundles, ...nextCleared, ...nextEnabledHalf]);
  const activeBundles = writeProfileBundles(ctx.pkgPath, state.baselineOrder, activeSet);

  const nextState = {
    ...state,
    status: 'in_progress',
    step: state.step + 1,
    suspects: nextSuspects,
    cleared: nextCleared,
    confirmedCleanWithoutSuspects: confirmedClean,
    disabledHalf: nextDisabledHalf,
    enabledHalf: nextEnabledHalf,
    activeBundles,
    estimatedRemainingSteps: estimateRemainingSteps(nextSuspects.length, confirmedClean),
    updatedAt: now,
    history,
  };

  writeBisectState(statePath, nextState);
  return nextState;
}

/**
 * 查看当前 profile 的 bisect 状态与最近历史记录
 */
export function bisectStatus({ dshHome: customHome, profile } = {}) {
  const { dshHome, profileName } = resolveProfileOrThrow(customHome, profile);
  const statePath = getBisectStatePath(dshHome, profileName);
  const state = readBisectState(statePath);
  const history = readBisectHistory(dshHome, profileName);
  return {
    active: Boolean(state),
    profile: profileName,
    state,
    history,
  };
}

/**
 * 结束 bisect 会话：一键回滚基线快照，自动归档排查结果，可选仅禁用已锁定的元凶插件
 */
export function bisectReset({ dshHome: customHome, profile, disableCulprit = false } = {}) {
  const { dshHome, profileName } = resolveProfileOrThrow(customHome, profile);
  const statePath = getBisectStatePath(dshHome, profileName);
  const state = readBisectState(statePath);

  if (!state) {
    throw new Error(`Profile "${profileName}" 当前没有可重置的 bisect 会话。`);
  }

  rollbackSnapshot({
    dshHome,
    profileName,
    snapshotId: state.baselineSnapshotId,
  });

  let disabledCulprit = null;
  let disableSnapshotId = null;

  if (disableCulprit && state.status === 'found' && state.culprit) {
    const fixRes = applyFix({
      dshHome,
      profile: profileName,
      action: 'disable-plugin',
      target: state.culprit,
    });
    disabledCulprit = state.culprit;
    disableSnapshotId = fixRes.snapshotId || null;
  }

  const archivedRecord = {
    profile: profileName,
    status: state.status,
    culprit: state.culprit || null,
    step: state.step || 1,
    startedAt: state.startedAt || null,
    finishedAt: new Date().toISOString(),
    baselineSnapshotId: state.baselineSnapshotId,
    disabledCulprit,
    disableSnapshotId,
  };
  appendBisectHistory(dshHome, profileName, archivedRecord);

  fs.rmSync(statePath, { force: true });

  return {
    profile: profileName,
    previousStatus: state.status,
    culprit: state.culprit || null,
    restoredSnapshotId: state.baselineSnapshotId,
    disabledCulprit,
    disableSnapshotId,
  };
}
