import fs from 'node:fs';
import path from 'node:path';

const CATEGORY_KEYS = ['security', 'conflict', 'budget', 'hygiene'];

/**
 * 获取上次体检历史记录文件路径（~/.dsh/checkup-history/<profile>.json）
 */
export function getHistoryPath(dshHome, profileName) {
  if (!profileName || /[\\/]|\.\./.test(profileName)) {
    throw new Error(`非法的 profile 名称：${profileName}`);
  }
  return path.join(dshHome, 'checkup-history', `${profileName}.json`);
}

/**
 * 读取指定 profile 上一次保存的体检摘要（仅含脱敏聚合指标与问题 ID，不含本机路径）
 */
export function readLastCheckup(dshHome, profileName) {
  try {
    const filePath = getHistoryPath(dshHome, profileName);
    if (!fs.existsSync(filePath)) return null;
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || typeof parsed.overall !== 'number') {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/**
 * 从完整体检报告中提取精简的历史快照记录
 */
export function buildHistoryRecord(report) {
  const scores = report?.scores || {};
  const budget = report?.summaries?.budget || {};
  const stats = report?.stats || {};
  const issues = Array.isArray(report?.issues) ? report.issues : [];

  return {
    timestamp: report?.timestamp || new Date().toISOString(),
    version: report?.version || '',
    overall: Number(scores.overall || 0),
    grade: scores.grade || 'D',
    categoryScores: {
      security: Number(scores.categoryScores?.security || 0),
      conflict: Number(scores.categoryScores?.conflict || 0),
      budget: Number(scores.categoryScores?.budget || 0),
      hygiene: Number(scores.categoryScores?.hygiene || 0),
    },
    counts: {
      critical: Number(scores.counts?.critical || 0),
      warning: Number(scores.counts?.warning || 0),
      info: Number(scores.counts?.info || 0),
    },
    totalDiskBytes: Number(budget.totalDiskBytes || 0),
    totalEstimatedTokens: Number(budget.totalEstimatedTokens || 0),
    thirdPartyPlugins: Number(stats.thirdPartyPlugins || 0),
    issueIds: issues.map((i) => i.id).filter(Boolean),
  };
}

/**
 * 持久化当前体检摘要供下次对比；若目录只读则静默跳过，绝不阻塞主流程
 */
export function saveLastCheckup(dshHome, profileName, report) {
  try {
    const filePath = getHistoryPath(dshHome, profileName);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const record = buildHistoryRecord(report);
    fs.writeFileSync(filePath, JSON.stringify(record, null, 2), 'utf8');
    return true;
  } catch {
    return false;
  }
}

/**
 * 计算本次体检与上次体检的结构化差值（分数、四维得分、新增/已解决问题、体积与 Token 变化）
 */
export function computeCheckupDiff(previous, currentReport) {
  if (!previous || typeof previous !== 'object' || typeof previous.overall !== 'number') {
    return null;
  }

  const current = buildHistoryRecord(currentReport);
  const prevCat = previous.categoryScores || {};
  const categoryDeltas = {};
  for (const key of CATEGORY_KEYS) {
    categoryDeltas[key] = current.categoryScores[key] - Number(prevCat[key] ?? current.categoryScores[key]);
  }

  const prevIdSet = new Set(Array.isArray(previous.issueIds) ? previous.issueIds : []);
  const currentIssues = Array.isArray(currentReport?.issues) ? currentReport.issues : [];
  const currentIdSet = new Set(currentIssues.map((i) => i.id).filter(Boolean));

  const addedIssues = currentIssues
    .filter((i) => i?.id && !prevIdSet.has(i.id))
    .map((i) => ({
      id: i.id,
      severity: i.severity,
      category: i.category,
      plugin: i.plugin,
      title: i.title,
    }));

  const resolvedIssueIds = [...prevIdSet].filter((id) => !currentIdSet.has(id));

  const overallDelta = current.overall - previous.overall;
  const diskBytesDelta = current.totalDiskBytes - Number(previous.totalDiskBytes ?? current.totalDiskBytes);
  const estimatedTokensDelta =
    current.totalEstimatedTokens - Number(previous.totalEstimatedTokens ?? current.totalEstimatedTokens);
  const thirdPartyDelta =
    current.thirdPartyPlugins - Number(previous.thirdPartyPlugins ?? current.thirdPartyPlugins);

  const unchanged =
    overallDelta === 0 &&
    addedIssues.length === 0 &&
    resolvedIssueIds.length === 0 &&
    diskBytesDelta === 0 &&
    estimatedTokensDelta === 0 &&
    thirdPartyDelta === 0 &&
    CATEGORY_KEYS.every((k) => categoryDeltas[k] === 0);

  return {
    previousTimestamp: previous.timestamp || null,
    previousOverall: previous.overall,
    overallDelta,
    categoryDeltas,
    diskBytesDelta,
    estimatedTokensDelta,
    thirdPartyDelta,
    addedIssues,
    resolvedIssueIds,
    addedCount: addedIssues.length,
    resolvedCount: resolvedIssueIds.length,
    unchanged,
  };
}
