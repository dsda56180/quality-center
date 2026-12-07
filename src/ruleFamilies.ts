/**
 * 静态规则族分类：只给“族级处理建议”，不在扫描阶段自动改代码。
 *
 * 规则表是数据，不是 if/else 分支；新增规则时同步 fixture 与
 * scripts/check-rule-families.cjs，避免分类逻辑散落在多个调用点。
 * 第一轮一律 shadow=true：只展示分组和 dry-run 输入，连续两个 run
 * 的分类准确率达标后，才允许对 batch-auto 族开启自动写入。
 */
import type { Issue } from './model';
import type { RuleFamilyDecision } from './ruleFamilyState';

export type RuleFamilyAction =
  | 'informational'
  | 'batch-auto'
  | 'batch-confirm'
  | 'group-auto-manual'
  | 'manual'
  | 'backlog';

export interface RuleFamilyDefinition {
  id: string;
  label: string;
  source: 'spotbugs' | 'qcsec' | 'astgrep' | 'checkstyle';
  rules: string[];
  action: RuleFamilyAction;
  reason: string;
}

export interface RuleFamilySummary {
  id: string;
  label: string;
  action: RuleFamilyAction;
  count: number;
  rules: string[];
  reason: string;
  /** 影子模式：先分类、先 dry-run，不自动写 */
  shadow: true;
  /** 用户对整族的接受/拒绝/人工决定；未决定时为空 */
  decision?: RuleFamilyDecision;
}

const STATIC_SOURCES = new Set(['spotbugs', 'qcsec', 'astgrep', 'checkstyle']);

const TABLE: RuleFamilyDefinition[] = [
  {
    id: 'endpoint-marker',
    label: 'Spring 端点标记',
    source: 'spotbugs',
    rules: ['SPRING_ENDPOINT'],
    action: 'informational',
    reason: '端点识别标记，不是缺陷；只展示，不进入待修分母'
  },
  {
    id: 'serial-version',
    label: '序列化版本',
    source: 'spotbugs',
    rules: ['SE_NO_SERIALVERSIONID'],
    action: 'batch-confirm',
    reason: '实体类可能参与 Redis/HTTP 序列化，不能无脑自动加 serialVersionUID'
  },
  {
    id: 'expose-internal',
    label: '返回/保存内部可变对象',
    source: 'spotbugs',
    rules: ['EI_EXPOSE_REP', 'EI_EXPOSE_REP2'],
    action: 'batch-confirm',
    reason: '要沿调用方确认防御性拷贝是否会改变业务语义'
  },
  {
    id: 'log-crlf',
    label: '日志换行注入',
    source: 'spotbugs',
    rules: ['CRLF_INJECTION_LOGS'],
    action: 'batch-auto',
    reason: '统一转义日志参数，属于可逆小改；仍先出样本 diff'
  },
  {
    id: 'inner-anon-static',
    label: '匿名内部类可静态化',
    source: 'spotbugs',
    rules: ['SIC_INNER_SHOULD_BE_STATIC_ANON'],
    action: 'batch-confirm',
    reason: '样本常是 TypeReference 等带泛型匿名类，简单静态化可能改变类型捕获'
  },
  {
    id: 'null-return',
    label: '返回值空指针路径',
    source: 'spotbugs',
    rules: ['NP_NULL_ON_SOME_PATH_FROM_RETURN_VALUE'],
    action: 'group-auto-manual',
    reason: '按空值来源分组：可证明的加保护，业务上允许为空的转人工'
  },
  {
    id: 'unicode-case',
    label: 'Unicode 大小写/编码',
    source: 'spotbugs',
    rules: ['IMPROPER_UNICODE'],
    action: 'batch-confirm',
    reason: '改 Locale 或大小写策略会影响业务匹配，必须先确认语义'
  },
  {
    id: 'bean-property-injection',
    label: 'Bean 属性注入',
    source: 'spotbugs',
    rules: ['BEAN_PROPERTY_INJECTION'],
    action: 'batch-confirm',
    reason: 'BeanUtils.copyProperties 的样本要确认来源是否受控，不能批量放开'
  },
  {
    id: 'catch-exception',
    label: '过宽异常捕获',
    source: 'spotbugs',
    rules: ['REC_CATCH_EXCEPTION'],
    action: 'manual',
    reason: '捕获范围要按业务失败语义拆，无法用一个 diff 批量替换'
  },
  {
    id: 'qcsec-config',
    label: '配置安全',
    source: 'qcsec',
    rules: [],
    action: 'manual',
    reason: '暴露面、权限模型与凭证策略要按部署环境决定'
  },
  {
    id: 'astgrep-semantic',
    label: 'AST 语义规则',
    source: 'astgrep',
    rules: [],
    action: 'manual',
    reason: '权限模型、输入校验与安全设计需要业务判断'
  },
  {
    id: 'checkstyle-semantic',
    label: 'Checkstyle 语义项',
    source: 'checkstyle',
    rules: [],
    action: 'manual',
    reason: '未命中确定性修复清单，需人工复核'
  }
];

function findFamily(issue: Issue): RuleFamilyDefinition | undefined {
  const rule = String(issue.rule ?? '').toUpperCase();
  return TABLE.find(
    (family) => family.source === issue.source && (family.rules.length === 0 || family.rules.includes(rule))
  );
}

/** 当前规则表里的全部 familyId（写入校验的合法集合） */
export function ruleFamilyIds(): string[] {
  return TABLE.map((family) => family.id);
}

/** 单个 issue 落在哪个族：授权页要按族抓真实样本，必须和统计用同一套匹配 */
export function familyIdOfIssue(issue: Issue): string | undefined {
  if (!STATIC_SOURCES.has(issue.source)) {
    return undefined;
  }
  return findFamily(issue)?.id;
}

/**
 * 写入校验：只接受规则表里真实存在的族。
 * 未知规则名（backlog）不能被当成族决定，否则 finalize 会把人工条件读成“已决定”。
 */
export function isRuleFamilyId(id: string): boolean {
  return TABLE.some((family) => family.id === id);
}

/**
 * 按规则族聚合静态问题。未知规则保留在 backlog，不猜分类、不自动改；
 * CVE / 密钥不进入规则族统计，它们各自有独立流程。
 */
export function buildRuleFamilies(
  issues: Issue[],
  decisions: Record<string, RuleFamilyDecision> = {}
): RuleFamilySummary[] {
  const counts = new Map<string, { family: RuleFamilyDefinition; count: number; rules: Set<string> }>();
  for (const issue of issues) {
    if (!STATIC_SOURCES.has(issue.source)) {
      continue;
    }
    const family = findFamily(issue);
    if (!family) {
      continue;
    }
    const current = counts.get(family.id) ?? { family, count: 0, rules: new Set<string>() };
    current.count += 1;
    if (issue.rule) {
      current.rules.add(issue.rule);
    }
    counts.set(family.id, current);
  }
  return [...counts.values()]
    .map(({ family, count, rules }) => ({
      id: family.id,
      label: family.label,
      action: family.action,
      count,
      rules: [...rules].sort(),
      reason: family.reason,
      shadow: true as const,
      decision: decisions[family.id]
    }))
    .sort((a, b) => b.count - a.count);
}

/** 未命中规则表的静态项：单独列 backlog，不硬塞进某个族 */
export function buildRuleFamilyBacklog(
  issues: Issue[]
): { source: string; rules: string[]; count: number; ruleCounts: { rule: string; count: number }[] }[] {
  const bySource = new Map<string, { rules: Set<string>; count: number; ruleCounts: Map<string, number> }>();
  for (const issue of issues) {
    if (!STATIC_SOURCES.has(issue.source)) {
      continue;
    }
    if (findFamily(issue)) {
      continue;
    }
    const rule = issue.rule || '(unknown)';
    const current =
      bySource.get(issue.source) ?? { rules: new Set<string>(), count: 0, ruleCounts: new Map<string, number>() };
    current.count += 1;
    current.rules.add(rule);
    current.ruleCounts.set(rule, (current.ruleCounts.get(rule) ?? 0) + 1);
    bySource.set(issue.source, current);
  }
  return [...bySource.entries()].map(([source, value]) => ({
    source,
    rules: [...value.rules].sort(),
    count: value.count,
    // 规则明细：光说“734 项未归类”等于没说，得让它点得开、看得见是哪些规则
    ruleCounts: [...value.ruleCounts.entries()]
      .map(([rule, count]) => ({ rule, count }))
      .sort((left, right) => right.count - left.count)
  }));
}

export const RULE_FAMILY_TABLE = TABLE;
