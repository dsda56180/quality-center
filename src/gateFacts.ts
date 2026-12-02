import { GateFacts, Issue, SEVERITY_ORDER } from './model';

/**
 * 生产门禁事实源：必须在 rules.mute / baseline / 聚合之前计算。
 *
 * 面板需要“可操作的问题”，门禁需要“未经美化的全部问题”。两者混用会让
 * 静音一条 trivy 或把历史项放进 baseline 之后，critical/high/secrets 变成 0，
 * 生产准入就会在错误的事实上 PASS。
 */
export function computeGateFacts(
  rawIssues: readonly Issue[],
  mutedTotal = 0,
  ignoredTotal = 0
): GateFacts {
  const rawBySeverity = {} as Record<string, number>;
  for (const severity of SEVERITY_ORDER) {
    rawBySeverity[severity] = 0;
  }
  const rawBySource: Record<string, number> = {};
  for (const issue of rawIssues) {
    rawBySeverity[issue.severity] = (rawBySeverity[issue.severity] ?? 0) + 1;
    rawBySource[issue.source] = (rawBySource[issue.source] ?? 0) + 1;
  }
  return {
    rawTotal: rawIssues.length,
    rawBySeverity,
    rawBySource,
    mutedTotal: Math.max(0, mutedTotal),
    ignoredTotal: Math.max(0, ignoredTotal)
  };
}
