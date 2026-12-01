/** 计划候选记账：只处理“授权快照之后新出现的间接依赖候选”，避免其被算成 eligible。 */

export interface PlanAccountingCandidate {
  packageName: string;
  mode?: string;
  crossLine?: boolean;
}

export function countPlanDmAwaiting(
  candidates: readonly PlanAccountingCandidate[],
  applied: ReadonlySet<string>,
  authorizationPresent: boolean,
  isDmGranted: (packageName: string) => boolean
): number {
  if (!authorizationPresent) return 0;
  return candidates.filter(
    (item) =>
      item.crossLine !== true &&
      item.mode === 'manage' &&
      !applied.has(item.packageName) &&
      !isDmGranted(item.packageName)
  ).length;
}

export interface PlanSkippedLike {
  packageName: string;
  decision?: string;
  installedVersion?: string;
  fixedVersion?: string;
  cveCount?: number;
  reason: string;
}

/** 只把仓库预检判定为不可用修复版本的 skipped 项收进独立账本。 */
export function selectUnavailableFixes<T extends PlanSkippedLike>(items: readonly T[]): T[] {
  return items.filter((item) => item.decision === 'unavailable-fix');
}

