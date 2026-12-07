import path from 'node:path';
import type { Issue } from '../model';
import type { RuleFamilyDecision } from '../ruleFamilyState';
import { buildRuleFamilies, buildRuleFamilyBacklog, familyIdOfIssue } from '../ruleFamilies';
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
  const scopeOf = (familyId: string, action: string): AuthorizationScope | undefined =>
    scopeFromList(allByFamily.get(familyId) ?? [], action);
  const cards: AuthorizationFamily[] = families.map((family) => {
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
  return cards.concat(backlogCards(issues, toSample));
}

/** 摊开某族/某组命中的分布：命中数、文件数、目录数、集中度、Top5 文件，AI 会批量改的族再给行数区间 */
function scopeFromList(list: Issue[], action: string): AuthorizationScope | undefined {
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
}

/**
 * 规则表外的项（backlog）以前在授权页上是隐形的：侧栏说“3131 项人工判断”，
 * 到了授权页只看到 10 个族，谁也说不清剩下的到底是什么。
 * 这里按来源各给一张卡，规则明细写在卡里，命中清单也能展开。
 */
function backlogCards(
  issues: Issue[],
  toSample: (issue: Issue) => AuthorizationSample
): AuthorizationFamily[] {
  const backlog = buildRuleFamilyBacklog(issues);
  const bySource = new Map<string, Issue[]>();
  for (const issue of issues) {
    if (familyIdOfIssue(issue)) {
      continue;
    }
    if (!['spotbugs', 'qcsec', 'astgrep', 'checkstyle'].includes(issue.source)) {
      continue;
    }
    const bucket = bySource.get(issue.source) ?? [];
    bucket.push(issue);
    bySource.set(issue.source, bucket);
  }
  const labelOfSource: Record<string, string> = {
    spotbugs: 'SpotBugs',
    qcsec: '配置安全',
    astgrep: 'AST 语义',
    checkstyle: '代码质量'
  };
  return backlog.map((group) => {
    const id = `backlog:${group.source}`;
    const all = bySource.get(group.source) ?? [];
    const ruleTop = (group.ruleCounts ?? [])
      .slice(0, 8)
      .map((rule) => `${rule.rule} ${rule.count}`)
      .join('，');
    return {
      id,
      label: `规则表之外的 ${labelOfSource[group.source] ?? group.source} 项（未归类）`,
      action: 'manual' as const,
      count: group.count,
      rules: group.rules,
      reason:
        `这些规则还没进规则族表，插件不知道该怎么改，所以既不自动改也不授权批量改；` +
        `确认后可以补进规则表再批量处理。共 ${group.rules.length} 条规则：${ruleTop}${group.rules.length > 8 ? ' 等' : ''}`,
      scope: scopeFromList(all, 'manual'),
      samples: all.slice(0, 3).map(toSample),
      all: all.slice(0, 120).map(toSample),
      allTotal: all.length
    };
  });
}
