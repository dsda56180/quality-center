import path from 'node:path';
import type { Issue } from '../model';
import type { RuleFamilyDecision } from '../ruleFamilyState';
import { buildRuleFamilies, familyIdOfIssue } from '../ruleFamilies';
import type { AuthorizationFamily, AuthorizationSample, AuthorizationScope } from './authorizationPage';

/**
 * 授权页的族卡数据：族清单 + 每族摊开到项目里的范围（命中/文件/目录/集中度/改动量）+ 全部命中（截断）。
 * 抽出来是为了让真的授权页和预览脚本用同一份逻辑，避免“预览好看、页面另一套”。
 */
export function buildAuthorizationFamilyCards(
  issues: Issue[],
  decisions: Record<string, RuleFamilyDecision> = {}
): AuthorizationFamily[] {
  const families = buildRuleFamilies(issues, decisions).filter(
    (family) => family.action !== 'informational' && family.count > 0
  );
  const samplesByFamily = new Map<string, Issue[]>();
  const allByFamily = new Map<string, Issue[]>();
  for (const issue of issues) {
    const familyId = familyIdOfIssue(issue);
    if (!familyId) {
      continue;
    }
    const bucket = samplesByFamily.get(familyId) ?? [];
    if (bucket.length < 3) {
      bucket.push(issue);
      samplesByFamily.set(familyId, bucket);
    }
    const all = allByFamily.get(familyId) ?? [];
    all.push(issue);
    allByFamily.set(familyId, all);
  }
  const toSample = (issue: Issue): AuthorizationSample => ({
    file: issue.file,
    line: issue.line,
    rule: issue.rule,
    // 中文说明优先：英文原始信息留到最后一行的佐证，不再当主文案
    message: issue.zhSummary || issue.message,
    zhSummary: issue.zhSummary,
    advice: issue.advice,
    risk: issue.risk,
    raw: issue.message,
    severity: issue.severity
  });
  const scopeOf = (familyId: string, action: string): AuthorizationScope | undefined => {
    const list = allByFamily.get(familyId) ?? [];
    if (!list.length) {
      return undefined;
    }
    const fileCounts = new Map<string, number>();
    for (const issue of list) {
      if (!issue.file) {
        continue;
      }
      fileCounts.set(issue.file, (fileCounts.get(issue.file) ?? 0) + 1);
    }
    const sorted = [...fileCounts.entries()].sort((left, right) => right[1] - left[1]);
    const dirs = new Set(sorted.map(([file]) => path.dirname(file)));
    const top3 = sorted.slice(0, 3).reduce((sum, [, count]) => sum + count, 0);
    const perItem = action === 'batch-auto' ? [1, 2] : [1, 3];
    return {
      hits: list.length,
      files: fileCounts.size,
      dirs: dirs.size,
      perFile: fileCounts.size ? Math.round((list.length / fileCounts.size) * 10) / 10 : 0,
      topFiles: sorted.slice(0, 5).map(([file, count]) => ({ file, count })),
      top3Share: list.length ? top3 / list.length : 0,
      // 只有 AI 真会动的族才给行数区间；人工族不编数字
      lines:
        action === 'batch-auto' || action === 'batch-confirm' || action === 'group-auto-manual'
          ? [list.length * perItem[0], list.length * perItem[1]]
          : undefined
    };
  };
  return families.map((family) => {
    const all = allByFamily.get(family.id) ?? [];
    return {
      id: family.id,
      label: family.label,
      action: family.action,
      count: family.count,
      rules: family.rules,
      reason: family.reason,
      scope: scopeOf(family.id, family.action),
      samples: (samplesByFamily.get(family.id) ?? []).map(toSample),
      all: all.slice(0, 120).map(toSample),
      allTotal: all.length
    };
  });
}
