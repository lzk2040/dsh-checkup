const WEIGHTS = {
  security: 0.35,
  conflict: 0.25,
  budget: 0.2,
  hygiene: 0.2,
};

const PENALTY = {
  critical: 25,
  warning: 10,
  info: 3,
};

/**
 * 计算单个维度的健康分（0~100）
 */
function scoreCategory(issues) {
  let score = 100;
  for (const issue of issues) {
    score -= PENALTY[issue.severity] ?? 0;
  }
  return Math.max(0, Math.min(100, score));
}

/**
 * 计算四维分数、综合加权健康分及评级
 */
export function computeScores(allIssues) {
  const byCategory = {
    security: [],
    conflict: [],
    budget: [],
    hygiene: [],
  };

  for (const issue of allIssues) {
    if (byCategory[issue.category]) {
      byCategory[issue.category].push(issue);
    }
  }

  const categoryScores = {
    security: scoreCategory(byCategory.security),
    conflict: scoreCategory(byCategory.conflict),
    budget: scoreCategory(byCategory.budget),
    hygiene: scoreCategory(byCategory.hygiene),
  };

  const overall = Math.round(
    categoryScores.security * WEIGHTS.security +
      categoryScores.conflict * WEIGHTS.conflict +
      categoryScores.budget * WEIGHTS.budget +
      categoryScores.hygiene * WEIGHTS.hygiene
  );

  const grade = overall >= 90 ? 'A' : overall >= 75 ? 'B' : overall >= 60 ? 'C' : 'D';

  const counts = { critical: 0, warning: 0, info: 0 };
  for (const issue of allIssues) {
    if (counts[issue.severity] !== undefined) counts[issue.severity]++;
  }

  return { overall, grade, categoryScores, counts };
}
