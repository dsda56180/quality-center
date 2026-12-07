/**
 * 升级计划文件（Plan V4）：把「要升什么、升到哪、会改成什么样」落成可审、可回滚、可进 CI 的产物。
 *
 * 关键约定：
 * - plan 只写 .quality-center/upgrade/<planId>/ 下的 plan.json 与 pom.diff，绝不改 pom.xml；
 * - apply 必须带 planId + pomHash，哈希对不上就拒绝落盘（AI 在会话中间改过 pom 时不会误覆盖）；
 * - apply 重新执行同一组候选后校验 pomHashAfter，保证落盘结果与预览的 diff 完全一致；
 * - 每次 plan / apply / revert 都追加一条事件到 upgrade/upgrade-events.jsonl，失败原因也落盘。
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { Issue } from './model';
import {
  applyUpgrade,
  isFrameworkManaged,
  planUpgrades,
  UpgradeCandidate,
  UpgradeContext,
  UpgradeMode
} from './upgrader';
import { buildCommandArgs, inferFrameworkVersion, isDependencyManagementAllowed, loadPolicy } from './upgradePolicy';
import { crossLineGranted, isAuthorizationActive, loadAuthorization, bindAuthorizationRun } from './authorization';
import { readRunState } from './runState';
import { verifyCompanionVersions } from './compatibility';
import { isManagedFrameworkProperty } from './explain';
import { resolveAvailableTarget } from './repoAvailability';
import { localizeIssue } from './zh';
import {
  appendUpgradeEvent,
  refreshUpgradeIndex,
  UpgradeEventSource,
  UpgradeEventStep
} from './upgradeEvents';

export const PLAN_SCHEMA_VERSION = '4';

/** 候选分组：按风险与联动关系排队，AI/CI 一组一组推进，失败可二分 */
export type PlanGroup = 'framework' | 'family' | 'independent' | 'cross-line';

export const PLAN_GROUP_ORDER: PlanGroup[] = ['framework', 'family', 'independent', 'cross-line'];

export const PLAN_GROUP_LABEL: Record<PlanGroup, string> = {
  framework: '框架升级',
  family: '框架族对齐',
  independent: '独立依赖',
  'cross-line': '跨大版本（需人工确认）'
};

export interface PlanCandidate {
  id: string;
  packageName: string;
  groupId: string;
  artifactId: string;
  from: string;
  to: string;
  mode: UpgradeMode;
  cveCount: number;
  source: string;
  sourceKind: string;
  note?: string;
  property?: string;
  affects?: string[];
  /** 跨大版本（如 poi 4.x → 5.x）：必须人工确认，不能当同线补丁处理 */
  crossLine: boolean;
  /** 目标版本来源：advisory 原版 / 仓库降级 / rebase 保留 */
  toSource?: 'advisory' | 'repo-lower' | 'preserved';
  /** 目标版本可解析状态：published 表示仓库元数据确认存在 */
  versionStatus?: 'published' | 'unverified';
  /** 推进顺序所属分组 */
  group: PlanGroup;
}

export interface PlanSkipped {
  packageName: string;
  reason: string;
  decision: 'manual' | 'policy-denied' | 'unsupported' | 'unavailable-fix';
  /** 当前解析版本，来自扫描结果或依赖树 */
  installedVersion?: string;
  /** 可用的同线修复版本 */
  fixedVersion?: string;
  /** 该包关联的漏洞数 */
  cveCount?: number;
  /** dependency:tree 里直接引入该传递依赖的父节点 */
  introducedBy?: string[];
}

export interface PlanCounts {
  /** 计划里出现过的全部依赖项：可执行 + 未纳入 */
  total: number;
  /** 真正能落盘的候选（扣除当前策略阻断项） */
  eligible: number;
  /** skipped + 当前策略阻断项：最多只能人工处理 */
  blocked: number;
}

export interface PlanDiffItem {
  file: string;
  line: number;
  old: string;
  new: string;
  /** 差异所在行的上下文，用来识别父 POM、dependencyManagement 等结构变更 */
  context?: string;
}

export interface PlanDiffSummary {
  file: string;
  hunks: number;
  totalChanges: number;
  items: PlanDiffItem[];
  truncated: boolean;
  /** plan=当前 pom 与计划目标快照的差异；worktree=无快照时退回工作区改动 */
  basis?: 'plan' | 'worktree';
}

export interface UpgradePlanFile {
  schemaVersion: string;
  planId: string;
  createdAt: string;
  project: {
    root: string;
    /** 计划的目标 Java 版本；未迁移时等于当前版本 */
    javaVersion?: string;
    /** 项目当前的 Java 版本（仅在发生迁移时出现） */
    sourceJavaVersion?: string;
    frameworkVersion?: string;
    frameworkTarget?: string;
    policySources: string[];
    buildCommand: string[];
  };
  pomHash: string;
  pomHashAfter: string;
  /** 生成计划时 issues.json 的哈希：与 pomHash 一起用于判断计划能否复用 */
  issuesHash?: string;
  candidates: PlanCandidate[];
  /** 分组汇总，按推荐推进顺序排列 */
  groups: { name: PlanGroup; label: string; cveCount: number; candidates: string[] }[];
  skipped: PlanSkipped[];
  /** 计划阶段对修复版本做仓库可解析性预检的结果 */
  repositoryCheck?: {
    checked: number;
    downgraded: string[];
    unavailable: string[];
  };
  /** total / eligible / blocked 同源计数；旧计划没有该字段时由 checkUpgradePlan 现算 */
  counts?: PlanCounts;
  gates: { name: string; command: string[]; expectation: string }[];
  patchFile: string;
}

export interface CreatePlanResult {
  plan: UpgradePlanFile;
  planDir: string;
  planPath: string;
  patchPath: string;
  patch: string;
  /** 策略拒绝的依赖，直接展示给用户 */
  blockedByPolicy: string[];
  /** pom 与扫描结果都没变，复用了已有计划 */
  reused?: boolean;
}

export interface ApplyPlanResult {
  ok: boolean;
  mode: 'dry-run' | 'write';
  planId: string;
  changed: {
    label: string;
    old: string;
    new: string;
  }[];
  patch: string;
  /** 失败/跳过原因码，便于统计哪类拒绝最常见 */
  code?: string;
  reason?: string;
  hashBefore: string;
  hashAfter: string;
  /** 本次实际落盘的包名 */
  applied?: string[];
  /** 只应用了部分候选（按组/按包推进） */
  partial?: boolean;
  /** 下一个建议推进的分组，已全部应用时为空 */
  nextGroup?: PlanGroup;
  /** 本次涉及跨大版本候选，需 allowCrossLine 才允许写 */
  crossLine?: string[];
  /** 当前策略拒绝的候选，不会被写入 */
  blocked?: { packageName: string; reason: string }[];
}

export interface RevertPlanResult {
  ok: boolean;
  planId: string;
  hashBefore: string;
  hashAfter: string;
  code?: string;
  reason?: string;
}

/**
 * pending   pom 仍是计划生成时的内容，可以直接 apply
 * partial   已有若干组落盘，pom 等于某一步落盘后的哈希
 * applied   全部落盘且落盘记录齐全
 * stale     计划生成后 pom 被改过，且一项都没落盘 —— 计划只是过期，不是风险，重新生成即可
 * drift     已有落盘，但 pom 又被改过 —— 再写会覆盖手工改动，必须人工确认
 */
export interface CheckPlanResult {
  ok: boolean;
  planId: string;
  state: 'pending' | 'partial' | 'applied' | 'stale' | 'drift';
  message: string;
  expectedHash: string;
  actualHash: string;
  appliedCount?: number;
  total?: number;
  /** total / eligible / blocked 同源；apply 进度只按 eligible 计算 */
  counts?: PlanCounts;
  /** stale / drift 时：计划补丁的 hunk 数与前三处差异，面板直接解释“差在哪” */
  diffSummary?: PlanDiffSummary;
  nextGroup?: PlanGroup;
  /** 当前策略拒绝、不能再落盘的候选（例如未授权 dependencyManagement） */
  blocked?: { packageName: string; reason: string }[];
}

export function hashText(text: string): string {
  return `sha256:${crypto.createHash('sha256').update(text, 'utf8').digest('hex')}`;
}

/** 取版本主号，用于判断是否跨大版本 */
function majorOf(version: string): string {
  return version.match(/(\d+)/)?.[1] ?? version;
}

export function isCrossLine(from: string, to: string): boolean {
  const a = majorOf(from);
  const b = majorOf(to);
  return a !== b;
}

/**
 * 目标版本自身要求的 JDK 下限。计划只应给出“当前 JDK 能落地”的候选；
 * 需要更高 JDK 的版本应进 skipped，而不是混在 cross-line 里等 AI 跳过。
 */
function requiredJavaFor(packageName: string, to: string): number | undefined {
  const major = Number(majorOf(to)) || 0;
  if (packageName.startsWith('org.springframework.boot:') && major >= 3) {
    return 17;
  }
  if (
    packageName.startsWith('org.springframework:spring-') &&
    major >= 6
  ) {
    return 17;
  }
  if (packageName.startsWith('org.springframework.security:') && major >= 6) {
    return 17;
  }
  if (packageName.startsWith('org.springframework.data:') && major >= 3) {
    return 17;
  }
  if (packageName.startsWith('org.springframework.kafka:') && major >= 4) {
    return 17;
  }
  if (packageName.startsWith('org.springframework.amqp:') && major >= 3) {
    return 17;
  }
  if (packageName.startsWith('org.springframework.retry:') && major >= 2) {
    return 17;
  }
  if (packageName === 'com.microsoft.sqlserver:mssql-jdbc') {
    const match = /jre(\d+)/i.exec(to);
    if (match) {
      return Number(match[1]);
    }
  }
  return undefined;
}

/** 候选分组：框架先走，框架族跟着 BOM 对齐，独立依赖其次，跨大版本最后且需人工确认 */
function groupOf(candidate: UpgradeCandidate, crossLine: boolean): PlanGroup {
  // Java 源码级别是框架升级的前置条件，必须和 parent/BOM 同组落盘
  if (candidate.packageName === 'java.version') {
    return 'framework';
  }
  if (crossLine) {
    return 'cross-line';
  }
  if (candidate.groupId === 'org.springframework.boot') {
    return 'framework';
  }
  // 属性会覆盖框架 BOM 的依赖必须跟框架同组落盘，否则框架组单独构建必然解析失败
  if (isManagedFrameworkProperty(candidate.property)) {
    return 'framework';
  }
  return isFrameworkManaged(candidate.packageName) ? 'family' : 'independent';
}

/** 读 .quality-center/issues.json；兼容 AgentPayload 形态与其它产出方的字段命名（package/currentVersion） */
export function readIssues(root: string): Issue[] {
  const file = path.join(root, '.quality-center', 'issues.json');
  if (!fs.existsSync(file)) {
    return [];
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    const list: unknown[] = Array.isArray(parsed)
      ? parsed
      : parsed && Array.isArray((parsed as { issues?: unknown[] }).issues)
        ? (parsed as { issues: unknown[] }).issues
        : [];
    return list
      .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
      // 读盘时按当前词典重新中文化：issues.json 是旧版本扫描写的，文案改进后不必重扫才能生效
      .map((item) => localizeIssue(normalizeIssue(item)));
  } catch {
    return [];
  }
}

/** 字段归一化：不同产出方对依赖名的字段叫法不同，读入层必须兜住，否则计划会静默为空 */
function normalizeIssue(raw: Record<string, unknown>): Issue {
  const packageName =
    (typeof raw.packageName === 'string' && raw.packageName) ||
    (typeof raw.package === 'string' && raw.package) ||
    undefined;
  const installedVersion =
    (typeof raw.installedVersion === 'string' && raw.installedVersion) ||
    (typeof raw.currentVersion === 'string' && raw.currentVersion) ||
    undefined;
  const fixedVersion =
    (typeof raw.fixedVersion === 'string' && raw.fixedVersion) ||
    (Array.isArray(raw.fixedVersions) ? raw.fixedVersions.join(',') : undefined);
  return {
    ...(raw as unknown as Issue),
    source: raw.source as Issue['source'],
    severity: raw.severity as Issue['severity'],
    rule: typeof raw.rule === 'string' ? raw.rule : '',
    message: typeof raw.message === 'string' ? raw.message : '',
    packageName,
    installedVersion,
    fixedVersion
  };
}

function splitLines(text: string): string[] {
  // 去掉末尾换行再切分，否则会多出一个空行上下文，导致 git apply 失败
  const trimmed = text.endsWith('\n') ? text.slice(0, -1) : text;
  return trimmed.split('\n');
}

interface DiffOp {
  type: ' ' | '-' | '+';
  text: string;
}

/** 行级 LCS diff；超大文件退化为整段替换，避免 DP 表撑爆内存 */
function diffOps(a: string[], b: string[]): DiffOp[] {
  const prefix: DiffOp[] = [];
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) {
    prefix.push({ type: ' ', text: a[start] });
    start += 1;
  }

  const suffix: DiffOp[] = [];
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
    suffix.unshift({ type: ' ', text: a[endA] });
  }

  const middleA = a.slice(start, endA);
  const middleB = b.slice(start, endB);
  const cells = (middleA.length + 1) * (middleB.length + 1);
  const middle: DiffOp[] = [];
  if (cells > 4_000_000) {
    middleA.forEach((text) => middle.push({ type: '-', text }));
    middleB.forEach((text) => middle.push({ type: '+', text }));
  } else {
    const width = middleB.length + 1;
    const table = new Uint32Array(cells);
    for (let i = middleA.length - 1; i >= 0; i -= 1) {
      for (let j = middleB.length - 1; j >= 0; j -= 1) {
        const index = i * width + j;
        table[index] =
          middleA[i] === middleB[j]
            ? table[(i + 1) * width + (j + 1)] + 1
            : Math.max(table[(i + 1) * width + j], table[index + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < middleA.length && j < middleB.length) {
      if (middleA[i] === middleB[j]) {
        middle.push({ type: ' ', text: middleA[i] });
        i += 1;
        j += 1;
      } else if (table[(i + 1) * width + j] >= table[i * width + (j + 1)]) {
        middle.push({ type: '-', text: middleA[i] });
        i += 1;
      } else {
        middle.push({ type: '+', text: middleB[j] });
        j += 1;
      }
    }
    while (i < middleA.length) {
      middle.push({ type: '-', text: middleA[i] });
      i += 1;
    }
    while (j < middleB.length) {
      middle.push({ type: '+', text: middleB[j] });
      j += 1;
    }
  }

  return [...prefix, ...middle, ...suffix];
}

/** 生成统一 diff 文本（3 行上下文），可直接 git apply */
export function unifiedDiff(oldText: string, newText: string, file = 'pom.xml', context = 3): string {
  if (oldText === newText) {
    return '';
  }
  const a = splitLines(oldText);
  const b = splitLines(newText);
  const ops = diffOps(a, b);

  const changed = ops
    .map((op, index) => ({ op, index }))
    .filter((item) => item.op.type !== ' ')
    .map((item) => item.index);
  if (changed.length === 0) {
    return '';
  }

  const hunks: { start: number; end: number }[] = [];
  let start = Math.max(0, changed[0] - context);
  let end = Math.min(ops.length - 1, changed[0] + context);
  for (const index of changed.slice(1)) {
    if (index - context <= end + 1) {
      end = Math.min(ops.length - 1, index + context);
    } else {
      hunks.push({ start, end });
      start = Math.max(0, index - context);
      end = Math.min(ops.length - 1, index + context);
    }
  }
  hunks.push({ start, end });

  const lines: string[] = [`--- a/${file}`, `+++ b/${file}`];
  let aLine = 1;
  let bLine = 1;
  let cursor = 0;
  for (const hunk of hunks) {
    while (cursor < hunk.start) {
      if (ops[cursor].type !== '+') {
        aLine += 1;
      }
      if (ops[cursor].type !== '-') {
        bLine += 1;
      }
      cursor += 1;
    }
    const body = ops.slice(hunk.start, hunk.end + 1);
    const aCount = body.filter((op) => op.type !== '+').length;
    const bCount = body.filter((op) => op.type !== '-').length;
    lines.push(`@@ -${aLine},${aCount} +${bLine},${bCount} @@`);
    for (const op of body) {
      lines.push(`${op.type}${op.text}`);
      if (op.type !== '+') {
        aLine += 1;
      }
      if (op.type !== '-') {
        bLine += 1;
      }
      cursor += 1;
    }
  }
  return `${lines.join('\n')}\n`;
}

function planRoot(root: string): string {
  return path.join(root, '.quality-center', 'upgrade');
}

function newPlanId(): string {
  const now = new Date();
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `up-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(
    now.getMinutes()
  )}${pad(now.getSeconds())}`;
}

/** 新计划写入后，把旧的活动计划标 superseded；旧文件、steps 与事件仍保留，log/revert 可读 */
function supersedeOtherPlans(root: string, keepPlanId: string): string[] {
  const dir = planRoot(root);
  if (!fs.existsSync(dir)) {
    return [];
  }
  const superseded: string[] = [];
  const now = new Date().toISOString();
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === keepPlanId) {
      continue;
    }
    const planDir = path.join(dir, entry.name);
    if (!fs.existsSync(path.join(planDir, 'plan.json'))) {
      continue;
    }
    if (fs.existsSync(path.join(planDir, 'reverted.json')) || fs.existsSync(path.join(planDir, 'superseded.json'))) {
      continue;
    }
    writeJson(path.join(planDir, 'superseded.json'), {
      supersededAt: now,
      supersededBy: keepPlanId
    });
    superseded.push(entry.name);
  }
  return superseded;
}

/** 扫描结果的稳定指纹：只取问题标识，不含 generatedAt / 耗时，重扫同一批问题才能命中复用 */
function issueSetHash(issues: Issue[]): string {
  const keys = issues
    .map((issue) =>
      [issue.source, issue.rule, issue.packageName ?? '', issue.file ?? '', issue.line ?? 0, issue.severity].join('|')
    )
    .sort();
  return hashText(keys.join('\n'));
}

/** 生成计划：只读 pom，不写 pom；产物写到 .quality-center/upgrade/<planId>/ */
export function createUpgradePlan(
  root: string,
  issues: Issue[],
  options?: {
    planId?: string;
    reuse?: boolean;
    source?: UpgradeEventSource;
    /** rebase 时保留原计划的目标版本：只重算当前版本，不重新推导 to */
    preserveTargets?: Record<string, string>;
    /** 忽略仓库元数据缓存，强制重新拉取 */
    refreshRepo?: boolean;
    /** 仓库元数据缓存 TTL，默认 24 小时 */
    repoCacheTtlMs?: number;
    /** 版本探测方式：metadata（默认，HTTP 元数据）或 maven（Maven Resolver） */
    repoResolver?: 'metadata' | 'maven';
    /** Maven Resolver 模式只读本地仓库 */
    offlineRepo?: boolean;
  }
): CreatePlanResult {
  const eventSource = options?.source ?? 'unknown';
  const pomFile = path.join(root, 'pom.xml');
  if (!fs.existsSync(pomFile)) {
    throw new Error(`未找到 pom.xml：${pomFile}`);
  }
  const original = fs.readFileSync(pomFile, 'utf8');
  const pomHash = hashText(original);
  const issuesHash = issueSetHash(issues);

  // 复用：pom 与扫描结果都没变、且计划还没落盘时，不新建带时间戳的目录
  if (options?.reuse && !options?.planId) {
    const reusable = findReusablePlan(root, pomHash, issuesHash);
    if (reusable) {
      appendUpgradeEvent(root, {
        planId: reusable.plan.planId,
        action: 'plan.reused',
        source: eventSource,
        ok: true,
        hashBefore: reusable.plan.pomHash,
        hashAfter: reusable.plan.pomHashAfter,
        groups: reusable.plan.groups.map((group) => group.name),
        stats: {
          candidates: reusable.plan.candidates.length,
          skipped: reusable.plan.skipped.length
        }
      });
      refreshUpgradeIndex(root);
      return reusable;
    }
  }
  const loaded = loadPolicy(root, original);
  const authNow = loadAuthorization(root);
  const authorizedDm = isAuthorizationActive(authNow)
    ? authNow.value.upgrade.dependencyManagement.packages.map((item) => item.packageName)
    : [];
  const context: UpgradeContext = {
    frameworkTarget: loaded.frameworkTarget,
    currentJavaVersion: loaded.javaVersion,
    targetJavaVersion: loaded.targetJavaVersion,
    allowDependencyManagement: loaded.policy.allowDependencyManagement,
    dependencyManagementAllowlist: [
      ...new Set([...loaded.policy.dependencyManagementAllowlist, ...authorizedDm])
    ]
  };
  const raw = planUpgrades(root, issues, context);
  const plannedCandidates = raw.candidates.map((candidate: UpgradeCandidate) => {
    const preserved = options?.preserveTargets?.[candidate.packageName];
    return preserved && preserved !== candidate.to ? { ...candidate, to: preserved } : candidate;
  });

  const forbidden = new Set(loaded.policy.forbiddenPackages);
  const blockedByPolicy: string[] = [];
  const candidates: PlanCandidate[] = [];
  const issueSummary = (packageName: string): {
    installedVersion?: string;
    fixedVersion?: string;
    cveCount: number;
  } => {
    const matched = issues.filter((issue) => (issue.packageName ?? '') === packageName);
    return {
      installedVersion: matched.find((issue) => issue.installedVersion)?.installedVersion,
      fixedVersion: matched.find((issue) => issue.fixedVersion)?.fixedVersion,
      cveCount: matched.length
    };
  };
  const skipped: PlanSkipped[] = raw.skipped.map((item) => ({
    packageName: item.packageName,
    reason: item.reason,
    decision: /dependencyManagement|策略未授权/.test(item.reason) ? ('policy-denied' as const) : ('manual' as const),
    introducedBy: item.introducedBy,
    ...issueSummary(item.packageName)
  }));

  const currentJava = Number(loaded.targetJavaVersion ?? loaded.javaVersion ?? 0);
  const compatibleCandidates = plannedCandidates.filter((candidate: UpgradeCandidate) => {
    const requiredJava = requiredJavaFor(candidate.packageName, candidate.to);
    if (requiredJava && currentJava < requiredJava) {
      skipped.push({
        packageName: candidate.packageName,
        reason: `目标版本 ${candidate.to} 需要 Java ${requiredJava}，当前 Java ${currentJava}；先完成 JDK 升级再升这个依赖`,
        decision: 'manual',
        ...issueSummary(candidate.packageName)
      });
      return false;
    }
    return true;
  });

  const repositoryCheck: NonNullable<UpgradePlanFile['repositoryCheck']> = {
    checked: 0,
    downgraded: [],
    unavailable: []
  };
  const versionSources = new Map<
    string,
    { toSource: NonNullable<PlanCandidate['toSource']>; versionStatus: NonNullable<PlanCandidate['versionStatus']> }
  >();
  const availableCandidates = compatibleCandidates.filter((candidate: UpgradeCandidate) => {
    // fixedVersion 是“漏洞已修复的版本”，不是“仓库一定存在的版本”。
    // 计划阶段先查 maven-metadata.xml：不可解析的目标直接转人工，避免生成永远落不了盘的 eligible。
    const preserved = options?.preserveTargets?.[candidate.packageName] === candidate.to;
    const resolved = resolveAvailableTarget(root, candidate.packageName, candidate.to, candidate.alternatives ?? [], {
      refresh: options?.refreshRepo,
      ttlMs: options?.repoCacheTtlMs,
      resolver: options?.repoResolver,
      offline: options?.offlineRepo
    });
    if (!resolved.ok) {
      repositoryCheck.unavailable.push(candidate.packageName);
      skipped.push({
        packageName: candidate.packageName,
        reason: resolved.reason ?? `修复版本 ${candidate.to} 在仓库不可解析`,
        decision: 'unavailable-fix',
        ...issueSummary(candidate.packageName)
      });
      return false;
    }
    if (resolved.checked) {
      repositoryCheck.checked += 1;
    }
    if (resolved.checked && resolved.to && resolved.to !== candidate.to) {
      repositoryCheck.downgraded.push(`${candidate.packageName}:${candidate.to}->${resolved.to}`);
      candidate.to = resolved.to;
      candidate.note = `${candidate.note ?? ''}${candidate.note ? '；' : ''}漏洞库版本不可解析，已降级到仓库存在的 ${resolved.to}`;
    }
    versionSources.set(candidate.packageName, {
      toSource:
        resolved.checked && resolved.to !== candidate.to
          ? 'repo-lower'
          : preserved
            ? 'preserved'
            : 'advisory',
      versionStatus: resolved.checked ? 'published' : 'unverified'
    });
    return true;
  });

  let text = original;
  availableCandidates.forEach((candidate: UpgradeCandidate) => {
    if (forbidden.has(candidate.packageName)) {
      blockedByPolicy.push(candidate.packageName);
      skipped.push({
        packageName: candidate.packageName,
        reason: '策略禁用该依赖（forbiddenPackages），需替换而不是升级',
        decision: 'policy-denied',
        ...issueSummary(candidate.packageName)
      });
      return;
    }
    const applied = applyUpgrade(text, candidate);
    if (!applied) {
      skipped.push({
        packageName: candidate.packageName,
        reason: '无法在 pom.xml 中定位该依赖，需人工处理',
        decision: 'manual'
      });
      return;
    }
    text = applied.text;
    // 策略显式指定 targetJavaVersion 时，Java 级别与 Boot 3.x 父 POM 都是用户授权的迁移，
    // 不再按“未知跨大版本”阻断，否则 framework 组无法一次落盘。
    const authorizedJavaMigration = candidate.packageName === 'java.version';
    const authorizedBootLine =
      candidate.groupId === 'org.springframework.boot' &&
      Boolean(loaded.targetJavaVersion && loaded.targetJavaVersion !== loaded.javaVersion) &&
      Boolean(loaded.frameworkTarget?.startsWith('3.')) &&
      loaded.policy.allowNextFrameworkLine;
    const crossLine = authorizedJavaMigration || authorizedBootLine ? false : isCrossLine(candidate.from, candidate.to);
    candidates.push({
      id: `c${candidates.length + 1}`,
      packageName: candidate.packageName,
      groupId: candidate.groupId,
      artifactId: candidate.artifactId,
      from: candidate.from,
      to: candidate.to,
      mode: candidate.mode,
      cveCount: candidate.cveCount,
      source: candidate.source,
      sourceKind: candidate.sourceKind,
      note: candidate.note,
      property: candidate.property,
      affects: candidate.affects,
      crossLine,
      toSource: versionSources.get(candidate.packageName)?.toSource,
      versionStatus: versionSources.get(candidate.packageName)?.versionStatus,
      group: groupOf(candidate, crossLine)
    });
  });

  // 按分组排队：框架 → 框架族 → 独立依赖 → 跨大版本；组内 CVE 多的先来
  candidates.sort(
    (a, b) =>
      PLAN_GROUP_ORDER.indexOf(a.group) - PLAN_GROUP_ORDER.indexOf(b.group) || b.cveCount - a.cveCount
  );
  const groups = PLAN_GROUP_ORDER.filter((name) => candidates.some((item) => item.group === name)).map(
    (name) => {
      const items = candidates.filter((item) => item.group === name);
      return {
        name,
        label: PLAN_GROUP_LABEL[name],
        cveCount: items.reduce((sum, item) => sum + item.cveCount, 0),
        candidates: items.map((item) => item.packageName)
      };
    }
  );

  const patch = unifiedDiff(original, text);
  const planId = options?.planId ?? newPlanId();

  const frameworkVersion = inferFrameworkVersion(original);
  const creationPolicyBlocked = candidates.filter(
    (item) => item.mode === 'manage' && !isDependencyManagementAllowed(loaded.policy, item.packageName)
  ).length;
  const counts: PlanCounts = {
    total: candidates.length + skipped.length,
    eligible: candidates.length - creationPolicyBlocked,
    blocked: skipped.length + creationPolicyBlocked
  };

  const plan: UpgradePlanFile = {
    schemaVersion: PLAN_SCHEMA_VERSION,
    planId,
    createdAt: new Date().toISOString(),
    project: {
      root,
      javaVersion: loaded.targetJavaVersion ?? loaded.javaVersion,
      sourceJavaVersion: loaded.targetJavaVersion && loaded.targetJavaVersion !== loaded.javaVersion ? loaded.javaVersion : undefined,
      frameworkVersion,
      frameworkTarget: loaded.frameworkTarget,
      policySources: loaded.sources,
      buildCommand: ['mvn', ...buildCommandArgs(loaded.policy, { skipTests: true })]
    },
    pomHash,
    pomHashAfter: hashText(text),
    issuesHash,
    candidates,
    groups,
    skipped,
    repositoryCheck,
    counts,
    gates: [
      {
        name: loaded.policy.buildGate,
        command: ['mvn', ...buildCommandArgs(loaded.policy, { skipTests: true })],
        expectation: 'BUILD SUCCESS'
      },
      {
        name: 'rescan',
        command: ['node', '<扩展目录>/out/cli.js', 'scan', root, '--only', 'trivy', '--json', '--no-export'],
        expectation: '目标 CVE 消失'
      },
      {
        name: 'tests',
        command: ['mvn', ...buildCommandArgs(loaded.policy, { skipTests: false })],
        expectation: loaded.policy.buildGate === 'test' ? '72 项及本项目全部单测通过' : '跨大版本或策略要求时必跑'
      }
    ],
    patchFile: 'pom.diff'
  };

  // 没有候选就不落盘：避免留下 0 候选的空计划，让 check / status / apply 走进死胡同
  if (candidates.length === 0) {
    appendUpgradeEvent(root, {
      planId: plan.planId,
      action: 'plan.created',
      source: eventSource,
      ok: true,
      code: 'no-candidates',
      hashBefore: pomHash,
      hashAfter: plan.pomHashAfter,
      stats: { candidates: 0, skipped: skipped.length }
    });
    refreshUpgradeIndex(root);
    return { plan, planDir: '', planPath: '', patchPath: '', patch: '', blockedByPolicy };
  }

  const dir = path.join(planRoot(root), planId);
  fs.mkdirSync(dir, { recursive: true });
  const planPath = path.join(dir, 'plan.json');
  const patchPath = path.join(dir, 'pom.diff');
  fs.writeFileSync(planPath, `${JSON.stringify(plan, null, 2)}\n`, 'utf8');
  fs.writeFileSync(patchPath, patch, 'utf8');
  // 计划前后快照：让“当前 pom 与计划的差异”可以完整展开，而不是只看前几处
  fs.writeFileSync(path.join(dir, 'pom.before.xml'), original, 'utf8');
  fs.writeFileSync(path.join(dir, 'pom.after.xml'), text, 'utf8');
  const supersededPlans = supersedeOtherPlans(root, planId);

  appendUpgradeEvent(root, {
    planId: plan.planId,
    action: 'plan.created',
    source: eventSource,
    ok: true,
    hashBefore: plan.pomHash,
    hashAfter: plan.pomHashAfter,
    groups: plan.groups.map((group) => group.name),
    stats: {
      candidates: candidates.length,
      skipped: skipped.length,
      blocked: blockedByPolicy.length,
      superseded: supersededPlans.length
    }
  });
  refreshUpgradeIndex(root);

  return { plan, planDir: dir, planPath, patchPath, patch, blockedByPolicy };
}

/** 计划 rebase：保留原候选的目标版本，只按当前 pom 重算 from；skipped 原因原样保留 */
export function rebaseUpgradePlan(
  root: string,
  sourcePlanId: string,
  options?: {
    source?: UpgradeEventSource;
    refreshRepo?: boolean;
    repoCacheTtlMs?: number;
    repoResolver?: 'metadata' | 'maven';
    offlineRepo?: boolean;
  }
): CreatePlanResult {
  const sourcePlan = readUpgradePlan(root, sourcePlanId);
  const preserveTargets: Record<string, string> = {};
  sourcePlan.candidates.forEach((item) => {
    preserveTargets[item.packageName] = item.to;
  });
  const issues = readIssues(root);
  const result = createUpgradePlan(root, issues, {
    planId: `${newPlanId()}-reb`,
    source: options?.source ?? 'unknown',
    preserveTargets,
    refreshRepo: options?.refreshRepo,
    repoCacheTtlMs: options?.repoCacheTtlMs,
    repoResolver: options?.repoResolver,
    offlineRepo: options?.offlineRepo
  });
  if (!result.planPath) {
    return result;
  }
  // 已升级成候选的包不再保留旧 skipped（否则 rebase 后 skipped 越滚越大），
  // 但保留仍未成为候选的人工/策略阻断项。
  const candidateNames = new Set(result.plan.candidates.map((item) => item.packageName));
  const seen = new Set<string>();
  const mergedSkipped = sourcePlan.skipped.filter((item) => !candidateNames.has(item.packageName));
  mergedSkipped.forEach((item) => seen.add(item.packageName));
  result.plan.skipped.forEach((item) => {
    if (!seen.has(item.packageName) && !candidateNames.has(item.packageName)) {
      mergedSkipped.push(item);
      seen.add(item.packageName);
    }
  });
  if (mergedSkipped.length !== result.plan.skipped.length) {
    result.plan.skipped = mergedSkipped;
    const policyBlocked = result.plan.candidates.filter(
      (item) =>
        item.mode === 'manage' && !isDependencyManagementAllowed(loadPolicy(root).policy, item.packageName)
    ).length;
    result.plan.counts = planCounts(result.plan, policyBlocked);
    writeJson(result.planPath, result.plan);
  }
  appendUpgradeEvent(root, {
    planId: result.plan.planId,
    action: 'plan.rebased',
    source: options?.source ?? 'unknown',
    ok: true,
    code: 'from-plan',
    reason: sourcePlan.planId,
    hashBefore: result.plan.pomHash,
    hashAfter: result.plan.pomHashAfter,
    groups: result.plan.groups.map((group) => group.name),
    stats: {
      candidates: result.plan.candidates.length,
      skipped: result.plan.skipped.length
    }
  });
  refreshUpgradeIndex(root);
  return result;
}

/** 找到一份与当前 pom / 扫描结果完全一致、且仍未落盘的计划 */
function findReusablePlan(root: string, pomHash: string, issuesHash: string): CreatePlanResult | undefined {
  const dir = planRoot(root);
  if (!fs.existsSync(dir)) {
    return undefined;
  }
  const ids = fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
    .reverse();
  for (const id of ids) {
    const planPath = path.join(dir, id, 'plan.json');
    const patchPath = path.join(dir, id, 'pom.diff');
    if (!fs.existsSync(planPath) || !fs.existsSync(patchPath)) {
      continue;
    }
    if (fs.existsSync(path.join(dir, id, 'reverted.json')) || fs.existsSync(path.join(dir, id, 'superseded.json'))) {
      continue;
    }
    try {
      const plan = JSON.parse(fs.readFileSync(planPath, 'utf8')) as UpgradePlanFile;
      if (plan.pomHash === pomHash && plan.issuesHash === issuesHash) {
        return {
          plan,
          planDir: path.join(dir, id),
          planPath,
          patchPath,
          patch: fs.readFileSync(patchPath, 'utf8'),
          blockedByPolicy: [],
          reused: true
        };
      }
    } catch {
      // 坏文件跳过
    }
  }
  return undefined;
}

/** 读取计划：显式 planId 或目录下最新的一份 */
export function readUpgradePlan(root: string, planId?: string): UpgradePlanFile {
  const dir = planRoot(root);
  if (!fs.existsSync(dir)) {
    throw new Error('还没有升级计划：先执行 upgrade plan');
  }
  const ids = fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  // 已回滚的计划不再算“当前计划”：否则最新目录是一个 revert 掉的计划，
  // check/plan 门禁会把它当成进行中，挡住真正还在推进的旧计划。
  const activeIds = ids.filter(
    (id) =>
      !fs.existsSync(path.join(dir, id, 'reverted.json')) &&
      !fs.existsSync(path.join(dir, id, 'superseded.json'))
  );
  const id = planId ?? activeIds[activeIds.length - 1] ?? ids[ids.length - 1];
  if (!id) {
    throw new Error('还没有升级计划：先执行 upgrade plan');
  }
  const file = path.join(dir, id, 'plan.json');
  if (!fs.existsSync(file)) {
    throw new Error(`计划不存在：${id}`);
  }
  return JSON.parse(fs.readFileSync(file, 'utf8')) as UpgradePlanFile;
}

function toCandidate(plan: UpgradePlanFile, item: PlanCandidate): UpgradeCandidate {
  return {
    packageName: item.packageName,
    groupId: item.groupId,
    artifactId: item.artifactId,
    from: item.from,
    to: item.to,
    cveCount: item.cveCount,
    mode: item.mode,
    source: item.source,
    sourceKind: item.sourceKind as UpgradeCandidate['sourceKind'],
    property: item.property,
    affects: item.affects,
    alternatives: [item.to],
    note: item.note
  };
}

/** 每一步落盘的记录：按组/按包推进时保留完整轨迹，便于 check 与 revert */
export interface PlanStep {
  at: string;
  hashBefore: string;
  hashAfter: string;
  packages: string[];
  group?: PlanGroup;
}

function stepFile(root: string, planId: string): string {
  return path.join(planRoot(root), planId, 'steps.json');
}

function readSteps(root: string, planId: string): PlanStep[] {
  const file = stepFile(root, planId);
  if (!fs.existsSync(file)) {
    return [];
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as PlanStep[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** 只读导出：交接文件、状态机需要展示「哪一步在什么时候落的盘」 */
export function readPlanSteps(root: string, planId: string): PlanStep[] {
  return readSteps(root, planId);
}

function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

/** 把计划候选还原成可执行候选（apply 与面板预览都走同一个函数，保证两边逐字节一致） */
export function planCandidateToUpgrade(plan: UpgradePlanFile, item: PlanCandidate): UpgradeCandidate {
  return toCandidate(plan, item);
}

/** 应用计划（对外入口）：执行 core 并把结果写进事件流，成功与失败都留档 */
export function applyUpgradePlan(
  root: string,
  options: {
    planId?: string;
    write: boolean;
    expectedHash?: string;
    packages?: string[];
    group?: PlanGroup;
    allowCrossLine?: boolean;
    source?: UpgradeEventSource;
  }
): ApplyPlanResult {
  const eventSource = options.source ?? 'unknown';
  const startedAt = Date.now();
  let result: ApplyPlanResult;
  try {
    result = applyUpgradePlanCore(root, options);
  } catch (error) {
    appendUpgradeEvent(root, {
      planId: options.planId ?? '',
      action: 'apply.fail',
      source: eventSource,
      ok: false,
      code: 'exception',
      reason: error instanceof Error ? error.message : String(error),
      durationMs: Date.now() - startedAt
    });
    throw error;
  }
  const durationMs = Date.now() - startedAt;
  const action = !result.ok
    ? 'apply.fail'
    : result.mode === 'dry-run'
      ? 'apply.preview'
      : result.applied && result.applied.length > 0
        ? 'apply.write'
        : 'apply.skip';
  appendUpgradeEvent(root, {
    planId: result.planId,
    action,
    source: eventSource,
    ok: result.ok,
    code: result.code,
    reason: result.reason,
    hashBefore: result.hashBefore,
    hashAfter: result.hashAfter,
    packages: result.applied && result.applied.length > 0 ? result.applied : options.packages,
    group: options.group,
    durationMs,
    stats: {
      applied: result.applied?.length,
      blocked: result.blocked?.length
    }
  });
  if (result.mode === 'write') {
    refreshUpgradeIndex(root);
  }
  return result;
}

/** 应用计划：默认只预览；write=true 时原子写回。支持按分组 / 按包推进，失败可二分定位 */
function applyUpgradePlanCore(
  root: string,
  options: {
    planId?: string;
    write: boolean;
    expectedHash?: string;
    /** 只应用这些包（packageName 或候选 id） */
    packages?: string[];
    /** 只应用某个分组 */
    group?: PlanGroup;
    /** 跨大版本候选默认拒绝写入，显式确认后才允许 */
    allowCrossLine?: boolean;
  }
): ApplyPlanResult {
  const plan = readUpgradePlan(root, options.planId);
  const pomFile = path.join(root, 'pom.xml');
  const original = fs.readFileSync(pomFile, 'utf8');
  const hashBefore = hashText(original);
  const mode: ApplyPlanResult['mode'] = options.write ? 'write' : 'dry-run';
  const fail = (reason: string, extra?: Partial<ApplyPlanResult>): ApplyPlanResult => ({
    ok: false,
    mode,
    planId: plan.planId,
    changed: [],
    patch: '',
    reason,
    hashBefore,
    hashAfter: hashBefore,
    ...extra
  });

  if (options.expectedHash && options.expectedHash !== hashBefore) {
    return fail(`pom 已被改动（当前 ${hashBefore}，期望 ${options.expectedHash}）；请重新执行 upgrade plan`, {
      code: 'pom-drift'
    });
  }

  const steps = readSteps(root, plan.planId);
  const knownHashes = [plan.pomHash, ...steps.map((step) => step.hashAfter)];
  if (!knownHashes.includes(hashBefore)) {
    return fail(
      `当前 pom 与计划的任何已知状态都不一致（${hashBefore}）；可能被手工改过，请重新执行 upgrade plan`,
      { code: 'unknown-state' }
    );
  }

  let selected = plan.candidates;
  if (options.packages && options.packages.length > 0) {
    const wanted = new Set(options.packages);
    selected = plan.candidates.filter((item) => wanted.has(item.packageName) || wanted.has(item.id));
    if (selected.length === 0) {
      return fail(`指定的包不在这份计划里：${options.packages.join(', ')}`, { code: 'not-in-plan' });
    }
  }
  if (options.group) {
    if (!PLAN_GROUP_ORDER.includes(options.group)) {
      return fail(`未知分组：${options.group}（可选 ${PLAN_GROUP_ORDER.join(' / ')}）`, { code: 'bad-group' });
    }
    selected = selected.filter((item) => item.group === options.group);
    if (selected.length === 0) {
      return fail(`分组 ${options.group} 里没有候选`, { code: 'empty-group' });
    }
  }

  const appliedBefore = new Set(steps.flatMap((step) => step.packages));
  selected = selected.filter((item) => !appliedBefore.has(item.packageName));
  const policy = loadPolicy(root).policy;
  const blocked = policyBlockedCandidates(plan, policy);
  const blockedNames = new Set(blocked.map((item) => item.packageName));
  const blockedNow = selected.filter((item) => blockedNames.has(item.packageName));
  selected = selected.filter((item) => !blockedNames.has(item.packageName));
  const remainingGroups = PLAN_GROUP_ORDER.filter((name) =>
    plan.candidates.some(
      (item) =>
        item.group === name && !appliedBefore.has(item.packageName) && !blockedNames.has(item.packageName)
    )
  );
  if (selected.length === 0) {
    return {
      ok: true,
      mode,
      planId: plan.planId,
      changed: [],
      patch: '',
      applied: [],
      partial: remainingGroups.length > 0,
      code: blockedNow.length > 0 ? 'policy-blocked' : 'already-applied',
      reason:
        blockedNow.length > 0
          ? `策略拒绝 ${blockedNow.map((item) => item.packageName).join(', ')}：需要新增 dependencyManagement，当前策略未授权；已跳过，继续 ${remainingGroups[0] ?? '收尾'}`
          : '选中的候选已经在上一步落盘，无需重复写入',
      hashBefore,
      hashAfter: hashBefore,
      nextGroup: remainingGroups[0],
      blocked
    };
  }

  const authorization = loadAuthorization(root);
  if (authorization.exists && isAuthorizationActive(authorization) && authorization.value) {
    const runId = readRunState(root)?.runId;
    if (runId) {
      const bound = bindAuthorizationRun(root, authorization.value, runId);
      if (!bound.ok) {
        return fail(bound.error ?? '授权已绑定其他 run，不能复用', { code: 'authorization-bound' });
      }
    }
  }
  const crossLineItems = selected.filter((item) => item.crossLine);
  const crossLinePkgs = crossLineItems.map((item) => item.packageName);
  const crossLineDenied = crossLineItems.filter((item) => {
    if (authorization.exists) {
      // 有授权文件时，以清单为唯一依据：过期/撤销/指纹漂移都不得用参数绕过
      return !isAuthorizationActive(authorization) || !crossLineGranted(authorization.value, item.packageName, item.to);
    }
    return !options.allowCrossLine;
  });
  if (crossLineDenied.length > 0) {
    const names = crossLineDenied.map((item) => (item.to ? `${item.packageName}@${item.to}` : item.packageName));
    const reason = authorization.exists
      ? isAuthorizationActive(authorization)
        ? `跨大版本未在授权清单里（或目标版本不符）：${names.join(', ')}；先由人更新授权再 apply`
        : `授权文件存在但已失效（${authorization.status}），跨大版本 ${names.join(', ')} 不能落盘；重新授权后再试`
      : `包含跨大版本候选：${names.join(', ')}；确认兼容性后传 allowCrossLine=true 或用计划逐个人工处理`;
    return fail(reason, {
      code: authorization.exists ? 'cross-line-not-authorized' : 'cross-line-denied',
      crossLine: crossLinePkgs
    });
  }

  let text = original;
  const changed: ApplyPlanResult['changed'] = [];
  for (const item of selected) {
    const applied = applyUpgrade(text, toCandidate(plan, item));
    if (!applied) {
      return fail(`无法定位 ${item.packageName}，已中止且未改动 pom`, { code: 'locate-failed' });
    }
    text = applied.text;
    applied.changes.forEach((change) => changed.push({ label: change.label, old: change.old, new: change.new }));
  }

  const hashAfter = hashText(text);
  const wholePlan = appliedBefore.size === 0 && selected.length === plan.candidates.length;
  if (wholePlan && hashAfter !== plan.pomHashAfter) {
    return fail(`应用结果与计划不一致（${hashAfter} ≠ ${plan.pomHashAfter}）`, { code: 'plan-mismatch' });
  }

  const patch = unifiedDiff(original, text);
  const appliedNames = selected.map((item) => item.packageName);
  const cumulative = [...appliedBefore, ...appliedNames];
  const nextGroup = PLAN_GROUP_ORDER.find((name) =>
    plan.candidates.some(
      (item) =>
        item.group === name && !cumulative.includes(item.packageName) && !blockedNames.has(item.packageName)
    )
  );
  const partial = !!nextGroup;

  if (options.write) {
    const dir = path.join(planRoot(root), plan.planId);
    const backup = path.join(dir, 'pom.before.xml');
    if (!fs.existsSync(backup)) {
      fs.writeFileSync(backup, original, 'utf8');
    }
    const tmp = `${pomFile}.quality-center.tmp`;
    fs.writeFileSync(tmp, text, 'utf8');
    fs.renameSync(tmp, pomFile);
    // 跨线落盘后立刻复核实际解析版本：POM 写对不代表 companion 跟着升
    if (crossLineItems.length > 0 && authorization.exists) {
      const check = verifyCompanionVersions(
        root,
        crossLineItems.map((item) => ({ packageName: item.packageName, to: item.to }))
      );
      if (!check.ok) {
        fs.writeFileSync(tmp, original, 'utf8');
        fs.renameSync(tmp, pomFile);
        return fail(
          `${check.error ?? '跨线 companion 复核失败'}；已恢复落盘前的 pom，未写入步骤记录`,
          { code: 'companion-mismatch', crossLine: crossLinePkgs }
        );
      }
    }

    const nextSteps = [
      ...steps,
      {
        at: new Date().toISOString(),
        hashBefore,
        hashAfter,
        packages: appliedNames,
        group: options.group
      }
    ];
    writeJson(stepFile(root, plan.planId), nextSteps);

    if (!partial) {
      writeJson(path.join(dir, 'applied.json'), {
        planId: plan.planId,
        appliedAt: new Date().toISOString(),
        hashBefore: plan.pomHash,
        hashAfter,
        candidates: plan.candidates.map((item) => `${item.packageName} ${item.from} → ${item.to}`)
      });
    }
  }

  return {
    ok: true,
    mode,
    planId: plan.planId,
    changed,
    patch,
    hashBefore,
    hashAfter,
    applied: appliedNames,
    partial,
    nextGroup,
    crossLine: crossLinePkgs.length > 0 ? crossLinePkgs : undefined,
    blocked: blocked.length > 0 ? blocked : undefined
  };
}

/** 回滚（对外入口）：执行 core 并把结果、回滚前的步骤轨迹一起写进事件流 */
export function revertUpgradePlan(
  root: string,
  planId?: string,
  options?: { source?: UpgradeEventSource }
): RevertPlanResult {
  const eventSource = options?.source ?? 'unknown';
  const startedAt = Date.now();
  let resolvedId = planId ?? '';
  let steps: UpgradeEventStep[] = [];
  try {
    resolvedId = readUpgradePlan(root, planId).planId;
    steps = readSteps(root, resolvedId);
  } catch {
    // 读取失败时交给 core 抛同样的错
  }
  let result: RevertPlanResult;
  try {
    result = revertUpgradePlanCore(root, planId);
  } catch (error) {
    appendUpgradeEvent(root, {
      planId: resolvedId,
      action: 'revert.fail',
      source: eventSource,
      ok: false,
      code: 'exception',
      reason: error instanceof Error ? error.message : String(error),
      durationMs: Date.now() - startedAt
    });
    throw error;
  }
  const appliedBefore = new Set(steps.flatMap((step) => step.packages)).size;
  appendUpgradeEvent(root, {
    planId: result.planId,
    action: result.ok ? 'revert.ok' : 'revert.fail',
    source: eventSource,
    ok: result.ok,
    code: result.code,
    reason: result.reason,
    hashBefore: result.hashBefore,
    hashAfter: result.hashAfter,
    durationMs: Date.now() - startedAt,
    // steps.json 会被清空，这里留档，revert 之后仍能复盘走了哪几步
    steps: result.ok ? steps : undefined,
    stats: { applied: appliedBefore }
  });
  refreshUpgradeIndex(root);
  return result;
}

/** 回滚：把 pom 恢复到计划生成前的快照；当前内容必须与最后一次落盘一致才允许回滚 */
function revertUpgradePlanCore(root: string, planId?: string): RevertPlanResult {
  const plan = readUpgradePlan(root, planId);
  const dir = path.join(planRoot(root), plan.planId);
  const backupFile = path.join(dir, 'pom.before.xml');
  const pomFile = path.join(root, 'pom.xml');
  const current = fs.readFileSync(pomFile, 'utf8');
  const hashBefore = hashText(current);
  if (!fs.existsSync(backupFile)) {
    return {
      ok: false,
      planId: plan.planId,
      hashBefore,
      hashAfter: hashBefore,
      code: 'no-snapshot',
      reason: '没有可回滚的快照（计划尚未落盘）'
    };
  }
  const steps = readSteps(root, plan.planId);
  const lastApplied = steps.length > 0 ? steps[steps.length - 1].hashAfter : plan.pomHashAfter;
  if (hashBefore !== lastApplied) {
    return {
      ok: false,
      planId: plan.planId,
      hashBefore,
      hashAfter: hashBefore,
      code: 'pom-drift',
      reason: `pom 已被手工改动（当前 ${hashBefore}，最后一次落盘 ${lastApplied}）；请先确认改动再回滚`
    };
  }
  const restored = fs.readFileSync(backupFile, 'utf8');
  const tmp = `${pomFile}.quality-center.tmp`;
  fs.writeFileSync(tmp, restored, 'utf8');
  fs.renameSync(tmp, pomFile);
  writeJson(path.join(dir, 'reverted.json'), {
    planId: plan.planId,
    revertedAt: new Date().toISOString(),
    from: hashBefore,
    to: hashText(restored),
    steps
  });
  fs.rmSync(path.join(dir, 'applied.json'), { force: true });
  writeJson(stepFile(root, plan.planId), []);
  return { ok: true, planId: plan.planId, hashBefore, hashAfter: hashText(restored) };
}

/** 当前策略下的不可落盘候选：manage 需要用 dependencyManagement，未授权时只报告 */
function policyBlockedCandidates(
  plan: UpgradePlanFile,
  policy: ReturnType<typeof loadPolicy>['policy']
): { packageName: string; reason: string }[] {
  return plan.candidates
    .filter((item) => item.mode === 'manage' && !isDependencyManagementAllowed(policy, item.packageName))
    .map((item) => ({
      packageName: item.packageName,
      reason: '需新增 dependencyManagement 固定传递依赖，策略未授权'
    }));
}

/** 高信号差异优先排到前面：结构变更、框架父版本、关键属性，避免前 3 条被普通属性淹没 */
function diffItemScore(item: PlanDiffItem): number {
  const text = `${item.context ?? ''}\n${item.old}\n${item.new}`;
  let score = 0;
  if (/<dependencyManagement>/i.test(item.new) && !/<\/dependencyManagement>/i.test(item.new)) {
    score += 6;
  }
  if (/spring-boot-starter-parent|<parent>/i.test(text)) {
    score += 5;
  }
  if (/guava/i.test(text)) {
    score += 4;
  }
  if (/<version>/i.test(text) || /\.version>/i.test(text)) {
    score += 1;
  }
  return score;
}

function parseDiffSummary(patch: string, basis?: 'plan' | 'worktree'): PlanDiffSummary | undefined {
  if (!patch.trim()) {
    return undefined;
  }
  const lines = patch.split(/\r?\n/);
  const items: PlanDiffItem[] = [];
  let hunks = 0;
  let totalChanges = 0;
  let file = 'pom.xml';
  let oldLine = 0;
  let context = '';
  let pendingRemoved: { line: number; text: string; context: string }[] = [];
  let inHunk = false;
  const flushRemoved = (): void => {
    for (const removed of pendingRemoved) {
      items.push({ file, line: removed.line, old: removed.text, new: '', context: removed.context });
      totalChanges += 1;
    }
    pendingRemoved = [];
  };
  for (const line of lines) {
    if (line.startsWith('--- ')) {
      const raw = line.slice(4).replace(/^a\//, '').trim();
      file = raw || 'pom.xml';
      continue;
    }
    if (line.startsWith('+++ ')) {
      continue;
    }
    if (line.startsWith('@@ ')) {
      flushRemoved();
      const match = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
      if (!match) {
        inHunk = false;
        continue;
      }
      hunks += 1;
      oldLine = Number(match[1]);
      inHunk = true;
      continue;
    }
    if (!inHunk) {
      continue;
    }
    if (line.startsWith('-')) {
      pendingRemoved.push({ line: oldLine, text: line.slice(1), context });
      oldLine += 1;
      continue;
    }
    if (line.startsWith('+')) {
      const newText = line.slice(1);
      const removed = pendingRemoved.shift();
      if (removed) {
        items.push({ file, line: removed.line, old: removed.text, new: newText, context: removed.context });
      } else {
        items.push({ file, line: oldLine, old: '', new: newText, context });
      }
      totalChanges += 1;
      continue;
    }
    if (line.startsWith(' ')) {
      flushRemoved();
      context = line.slice(1);
      oldLine += 1;
    }
  }
  flushRemoved();
  const ordered = items
    .map((item, index) => ({ item, index, score: diffItemScore(item) }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((entry) => entry.item);
  return {
    file,
    hunks,
    totalChanges,
    items: ordered.slice(0, 8),
    truncated: totalChanges > 8,
    basis
  };
}

/** 工作区 pom 的真实改动；stale/drift 时它比计划自带的 patch 更能回答“差在哪” */
function workingTreePomDiff(root: string): string | undefined {
  try {
    const out = execFileSync('git', ['-C', root, 'diff', '--unified=3', '--', 'pom.xml'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true
    });
    return out && /^@@ /m.test(out) ? out : undefined;
  } catch {
    return undefined;
  }
}

/** 计划目标快照与当前 pom 的真实差异；没有快照时退回工作区改动 */
export function planMismatchPatch(
  root: string,
  plan: UpgradePlanFile
): { patch: string; basis: 'plan' | 'worktree' } | undefined {
  const afterFile = path.join(planRoot(root), plan.planId, 'pom.after.xml');
  if (fs.existsSync(afterFile)) {
    const expected = fs.readFileSync(afterFile, 'utf8');
    const current = fs.readFileSync(path.join(root, 'pom.xml'), 'utf8');
    if (expected !== current) {
      return { patch: unifiedDiff(expected, current), basis: 'plan' };
    }
  }
  const actual = workingTreePomDiff(root);
  return actual ? { patch: actual, basis: 'worktree' } : undefined;
}

/** 解析 pom 差异：优先当前 pom 与计划目标快照，非 git 环境回退到计划自带的 pom.diff */
export function readPlanDiffSummary(root: string, plan: UpgradePlanFile): PlanDiffSummary | undefined {
  const mismatch = planMismatchPatch(root, plan);
  if (mismatch) {
    return parseDiffSummary(mismatch.patch, mismatch.basis);
  }
  const patchFile = path.join(planRoot(root), plan.planId, 'pom.diff');
  try {
    return parseDiffSummary(fs.readFileSync(patchFile, 'utf8'), 'worktree');
  } catch {
    return undefined;
  }
}

/** 统一计数口径：可执行只算当前真能落盘的候选，skipped 与策略阻断都计入 blocked */
export function planCounts(plan: UpgradePlanFile, policyBlockedCount = 0): PlanCounts {
  const skippedCount = Array.isArray(plan.skipped) ? plan.skipped.length : 0;
  const candidateCount = Array.isArray(plan.candidates) ? plan.candidates.length : 0;
  const blocked = skippedCount + Math.max(0, policyBlockedCount);
  return {
    total: candidateCount + skippedCount,
    eligible: Math.max(0, candidateCount - Math.max(0, policyBlockedCount)),
    blocked
  };
}

/** CI 门禁：计划是否仍然有效、当前 pom 是否与计划一致 */
export function checkUpgradePlan(root: string, planId?: string): CheckPlanResult {
  const plan = readUpgradePlan(root, planId);
  const pomFile = path.join(root, 'pom.xml');
  const current = fs.readFileSync(pomFile, 'utf8');
  const actualHash = hashText(current);
  const total = plan.candidates.length;
  const steps = readSteps(root, plan.planId);
  const appliedCount = new Set(steps.flatMap((step) => step.packages)).size;
  const appliedNames = new Set(steps.flatMap((step) => step.packages));
  const blocked = policyBlockedCandidates(plan, loadPolicy(root).policy);
  const blockedNames = new Set(blocked.map((item) => item.packageName));
  const counts = planCounts(plan, blocked.length);
  const diffSummary = readPlanDiffSummary(root, plan);
  const nextGroup = PLAN_GROUP_ORDER.find((name) =>
    plan.candidates.some(
      (item) =>
        item.group === name && !appliedNames.has(item.packageName) && !blockedNames.has(item.packageName)
    )
  );
  if (actualHash === plan.pomHash) {
    return {
      ok: false,
      planId: plan.planId,
      state: 'pending',
      message: '计划已生成但尚未落盘（pom 仍是升级前内容）',
      expectedHash: plan.pomHash,
      actualHash,
      appliedCount: 0,
      total,
      counts,
      nextGroup,
      blocked
    };
  }
  if (actualHash !== plan.pomHashAfter) {
    // 部分应用也是合法中间态：pom 必须等于某一步落盘后的哈希
    if (steps.some((step) => step.hashAfter === actualHash)) {
      return {
        ok: false,
        planId: plan.planId,
        state: 'partial',
        message: `部分应用：已落盘 ${appliedCount}/${counts.eligible} 个可执行候选（${counts.blocked} 项阻塞），下一组 ${nextGroup ? PLAN_GROUP_LABEL[nextGroup] : '无'}`,
        expectedHash: plan.pomHashAfter,
        actualHash,
        appliedCount,
        total,
        counts,
        diffSummary,
        nextGroup,
        blocked
      };
    }
    if (steps.length === 0) {
      // 一项都没落盘：计划只是过期，不存在“覆盖手工改动”的风险，属于可重规划而非阻塞
      return {
        ok: false,
        planId: plan.planId,
        state: 'stale',
        message: '计划生成后 pom 被改过（0 项落盘）：当前 pom 比计划新，计划已过期',
        expectedHash: plan.pomHash,
        actualHash,
        appliedCount: 0,
        total,
        counts,
        diffSummary,
        nextGroup,
        blocked
      };
    }
    return {
      ok: false,
      planId: plan.planId,
      state: 'drift',
      message: 'pom 与计划不一致：可能被手工改动，或需要重新生成计划',
      expectedHash: plan.pomHashAfter,
      actualHash,
      appliedCount,
      total,
      counts,
      diffSummary
    };
  }
  const appliedFile = path.join(planRoot(root), plan.planId, 'applied.json');
  if (!fs.existsSync(appliedFile)) {
    return {
      ok: false,
      planId: plan.planId,
      state: 'drift',
      message: 'pom 内容与计划一致，但缺少 applied.json 落盘记录（可能被手工写入）',
      expectedHash: plan.pomHashAfter,
      actualHash,
      appliedCount,
      total,
      counts,
      diffSummary
    };
  }
  return {
    ok: true,
    planId: plan.planId,
    state: 'applied',
    message: 'pom 与计划一致，落盘记录齐全',
    expectedHash: plan.pomHashAfter,
    actualHash,
    appliedCount,
    total,
    counts,
    blocked
  };
}
