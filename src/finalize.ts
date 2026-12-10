/**
 * 运行收尾：把基线、当前扫描、计划进度、构建/测试状态合成一份可审计的最终报告。
 *
 * 动机：之前 AI 自己数 500/660，和 issues.json 的 582 对不上；收尾必须由插件从事实文件计算，
 * AI 只负责转述，不再参与算数。
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { checkUpgradePlan, PLAN_GROUP_LABEL, readUpgradePlan } from './upgradePlanFile';
import { readScanBaseline } from './scanDigest';
import { patchRun, readRunState } from './runState';
import type { GateFacts, Issue, ScanInputs, ScanMeta } from './model';
import {
  RULE_FAMILY_TABLE,
  buildRuleFamilies,
  buildRuleFamilyBacklog,
  familyIdOfIssue,
  type RuleFamilySummary
} from './ruleFamilies';
import { readRuleFamilyDecisions } from './ruleFamilyState';
import { buildLedger, readRetentionDecisions, writeLedger, type Ledger } from './ledger';
import { readGateAnswers } from './gates';
import {
  consumeAuthorization,
  crossLineGranted,
  dependencyManagementGranted,
  familyGrantFor,
  isAuthorizationActive,
  loadAuthorization
} from './authorization';
import { readReleasePolicy, type ReleasePolicy } from './releasePolicy';
import { appendReleaseGateHistory } from './releaseGateHistory';
import {
  computeRelease,
  readReleaseGateConfig,
  RELEASE_WAIVER_LEDGER,
  syncReleaseWaiverLedger,
  type ReleaseEvidence,
  type ReleaseResult
} from './releaseGate';
import { scanFreshness } from './scanFreshness';

function digestEvidence(value: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify(value ?? null)).digest('hex');
}

function evidenceSummary(value: unknown): string {
  return digestEvidence(value).slice(0, 12);
}
import { countPlanDmAwaiting, selectUnavailableFixes } from './planAccounting';
import { appendAuthorizationEvent, ensureWorkQueue, queueSummary, readBatchResults, readWorkQueue, verifiedBatchItemCount } from './workQueue';

export type RiskLevel = 'P0' | 'P1' | 'P2';
export type RiskAcceptanceStatus = 'pending' | 'accepted' | 'rejected';

export interface RiskAcceptance {
  status: RiskAcceptanceStatus;
  acceptedBy?: string;
  acceptedAt?: string;
  mitigation?: string;
  verification?: string;
  expiresAt?: string;
  /** 已有接受记录但字段不全（缺缓解/到期/签字）：仍是“已接受”，只是要补齐，不是“未接受” */
  incomplete?: boolean;
}

/** 高风险改动必须随收尾一起登记；没有这张卡，AI 只给一句“上线前清理缓存”不足以做决策 */
export interface RiskItem {
  riskId: string;
  level: RiskLevel;
  title: string;
  change: string;
  evidence: string[];
  impact: string[];
  failureMode: string;
  options: string[];
  recommended?: string;
  rollback?: string;
  verification: string[];
  acceptance: RiskAcceptance;
}

export interface ReadinessResult {
  level: 'ready' | 'conditional' | 'blocked';
  blockers: string[];
  conditions: string[];
  nextActions: string[];
}

export interface FinalizeResult {
  ok: boolean;
  /** completed 只代表本轮收尾完成，不代表可上线；发布结论看 readiness */
  status?: 'completed' | 'blocked';
  /** 本轮 run 是否已收尾；与“可上线”分开表达 */
  runClosed?: boolean;
  /** 是否达到发布就绪；等价于 readiness.level === ready */
  releaseReady?: boolean;
  /** 生产门禁配置存在但无效时的错误；CLI 会拒绝放行，面板需要明确展示 */
  releaseConfigError?: string;
  reason?: string;
  baseline?: { at: string; total: number; bySource: Record<string, number> };
  current?: {
    at: string;
    total: number;
    bySource: Record<string, number>;
    /** 本次扫描实际启用的来源；旧结果没有该字段时按全量扫描处理 */
    scanSources?: string[];
    /** 生产门禁使用的未过滤计数；旧结果没有该字段时不能当作完整证据 */
    gateFacts?: GateFacts;
    /** 扫描配置与 Trivy 工具/漏洞库事实 */
    scanMeta?: ScanMeta;
    /** 信息项（如 SPRING_ENDPOINT 端点标记）不计入有效分母 */
    informational?: number;
    effectiveTotal?: number;
  };
  delta?: {
    added: number;
    removed: number;
    totalChange: number;
    bySource: Record<string, { before: number; after: number; change: number }>;
    newlyVisible: string[];
  };
  plan?: Record<string, unknown>;
  build?: Record<string, unknown>;
  blocked?: string[];
  /** 收尾后仍未自动处理的项：必须写进报告，不能只留在面板或聊天里 */
  remaining?: {
    policyDenied: {
      packageName: string;
      installedVersion?: string;
      fixedVersion?: string;
      cveCount?: number;
      reason?: string;
    }[];
    crossLine: {
      packageName: string;
      from?: string;
      to: string;
      cveCount?: number;
    }[];
    reportOnly: { source: string; label: string; count: number; reason: string }[];
    /** 漏洞库修复版本在仓库不可解析：不能自动升级，也不是可执行项 */
    unavailableFix?: {
      packageName: string;
      installedVersion?: string;
      fixedVersion?: string;
      cveCount?: number;
      reason: string;
    }[];
    secrets: number;
    /** 端点标记等信息项，展示但不进入待修分母 */
    informational?: number;
  };
  /** AI 收尾时登记的失败/隔离/未完成/人工项，供下一轮复盘 */
  carryover?: CarryoverItem[];
  /** 五类计数：让用户知道“修完了什么、还剩什么、为什么不能继续” */
  counts?: {
    fixed: number;
    eligibleRemaining: number;
    awaitingAuthorization?: number;
    blockedPolicy: number;
    /** 修复版本不可发布/镜像未同步，已转人工；不进入 eligible */
    unavailableFix?: number;
    manual: number;
    acceptedRisk: number;
    /** gitleaks 密钥数，独立于是否生成升级计划 */
    secrets?: number;
    /** 已决定保留：不参与可执行/人工，但必须在报告里说清多少项、依据是什么 */
    retained?: number;
    /** 端点标记等信息项：展示用，不进分母 */
    informational?: number;
  };
  /** 授权审计：终态报告引用事件序号，避免只看最后一个状态 */
  authorizationAudit?: {
    file: string;
    eventCount: number;
    lastEventAt?: string;
    lastEvent?: string;
  };
  authorization?: { authorizationId: string; status: string; runId?: string; terminalPolicy?: string };
  batchLedger?: {
    queued: number;
    running: number;
    verificationPending: number;
    needsReplan: number;
    failedBatch: number;
  };
  /** 静态规则族：第一轮只做影子分类与 dry-run，不自动改 */
  ruleFamilies?: RuleFamilySummary[];
  ruleFamilyBacklog?: { source: string; rules: string[]; count: number; ruleCounts?: { rule: string; count: number }[] }[];
  /**
   * 「人工判断」这个数字的构成：每一类各多少项、为什么人工、具体是哪些规则。
   * 只给一个总数等于让用户盲签，所以必须能逐类摊开。
   */
  manualBreakdown?: {
    id: string;
    label: string;
    count: number;
    why: string;
    rules?: { rule: string; count: number }[];
    /** 这一类的处置入口；有就说明去哪看/去哪改 */
    open?: 'authorization' | 'decisions';
  }[];
  /** 可执行项账本：不再只靠 AI 声明的 eligibleRemaining */
  completion?: {
    eligibleRemaining: number;
    awaitingAuthorization?: number;
    manual: number;
    blocked: number;
    /** 已决定保留：不是未完成、也不是人工待办 */
    retained?: number;
    items: {
      kind:
        | 'plan'
        | 'rule-family'
        | 'scope'
        | 'secrets'
        | 'policy'
        | 'unavailable-fix'
        | 'manual'
        | 'retained'
        | 'authorization';
      id: string;
      count: number;
      status: 'eligible' | 'manual' | 'blocked' | 'awaiting-authorization' | 'retained';
      reason: string;
    }[];
  };
  /** 本次授权范围的覆盖矩阵；缺阶段或还开着项时不能当作已全面完成 */
  scopeCoverage?: {
    scope: string;
    label: string;
    /** 范围级授权：all/upgrade/static 等是否在清单里 */
    authorized: boolean;
    /** full=范围与执行清单完整；partial=只授权了部分规则族/DM；scope-only=只有范围没有执行清单 */
    authorizationLevel: 'full' | 'partial' | 'scope-only' | 'none';
    authorizedFamilies?: number;
    totalFamilies?: number;
    phaseEntered: boolean;
    /** 当前授权下仍可自动执行、但尚未处理的项 */
    executableOpen: number;
    /** 未进授权清单、只能等下一轮授权的项 */
    awaitingCount: number;
    /** 需要人工判断或已拒绝的项 */
    manualCount: number;
    openCount: number;
    status:
      | 'covered'
      | 'not-run'
      | 'in-progress'
      | 'awaiting-authorization'
      | 'manual'
      | 'blocked';
  }[];
  releasePolicy?: ReleasePolicy;
  /** 生产准入是 opt-in：release-gate.json 未启用时此字段不存在。 */
  release?: ReleaseResult;
  risks?: RiskItem[];
  readiness?: ReadinessResult;
  evidence?: string[];
  reportFile?: string;
  markdownFile?: string;
  /**
   * 结论与调用成败分开：ok=false 只代表“没能产出结论”（例如没扫描、扫完又改了源码）。
   * 结论是 blocked 时 ok 仍为 true，避免 AI 把“本轮没通过”误读成“工具挂了”反复重试。
   */
  verdict?: 'ready' | 'conditional' | 'blocked' | 'not-ready';
  executed?: boolean;
  /** 一本账：每族/每条规则现在处在哪一档，面板与正文都只读它 */
  ledger?: Ledger;
}

export type CarryoverKind = 'failed' | 'quarantined' | 'unfinished' | 'manual';

export interface CarryoverItem {
  kind: CarryoverKind;
  target: string;
  reason: string;
  action?: string;
  evidence?: string;
}

export interface FinalizeOptions {
  carryover?: CarryoverItem[];
  risks?: RiskItem[];
  /**
   * AI 显式声明的“当前策略下仍可执行项”。未声明时按未落盘计划项推导；
   * 任何大于 0 的取值都会阻止收尾，避免“还有活没干就结束”。
   */
  eligibleRemaining?: number;
  /**
   * 显式允许“队列未清空也收尾”：只用于 report-and-finish 下把剩余批次如实记为 blocked。
   * 默认 false，避免把没执行的工作伪装成已完成。
   */
  allowPartial?: boolean;
}

const CARRYOVER_KINDS: CarryoverKind[] = ['failed', 'quarantined', 'unfinished', 'manual'];
const RISK_LEVELS: RiskLevel[] = ['P0', 'P1', 'P2'];
const RISK_ACCEPTANCE_STATUS: RiskAcceptanceStatus[] = ['pending', 'accepted', 'rejected'];
const SOURCES = ['checkstyle', 'gitleaks', 'trivy', 'spotbugs', 'qcsec', 'astgrep'];
const SCOPE_LABEL: Record<string, string> = {
  upgrade: '依赖升级',
  code: '代码与编译',
  secrets: '密钥与泄露',
  static: '静态与安全扫描'
};

function cleanText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

/** 收尾登记的条目要能跨会话复用，限制长度并拒绝空目标/空原因 */
function sanitizeCarryover(input: unknown): CarryoverItem[] {
  if (!Array.isArray(input)) {
    return [];
  }
  const result: CarryoverItem[] = [];
  for (const raw of input.slice(0, 100)) {
    if (!raw || typeof raw !== 'object') {
      continue;
    }
    const item = raw as Record<string, unknown>;
    const target = cleanText(item.target, 200);
    const reason = cleanText(item.reason, 600);
    if (!target || !reason) {
      continue;
    }
    const kind = CARRYOVER_KINDS.includes(item.kind as CarryoverKind)
      ? (item.kind as CarryoverKind)
      : 'unfinished';
    result.push({
      kind,
      target,
      reason,
      action: cleanText(item.action, 300) || undefined,
      evidence: cleanText(item.evidence, 200) || undefined
    });
  }
  return result;
}

function cleanList(value: unknown, maxItems: number, maxLength: number): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .map((item) => cleanText(item, maxLength))
    .filter(Boolean)
    .slice(0, maxItems);
}

function sanitizeAcceptance(input: unknown, options: { lenient?: boolean } = {}): RiskAcceptance {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const requested = RISK_ACCEPTANCE_STATUS.includes(raw.status as RiskAcceptanceStatus)
    ? (raw.status as RiskAcceptanceStatus)
    : 'pending';
  const acceptedBy = cleanText(raw.acceptedBy, 80);
  const acceptedAt = cleanText(raw.acceptedAt, 40);
  const mitigation = cleanText(raw.mitigation, 600);
  const verification = cleanText(raw.verification, 600);
  const expiresAt = cleanText(raw.expiresAt, 20);
  // P0 接受必须有签字人、时间、缓解措施与到期日；缺一项就退回 pending，不能让“接受”变成一句口头禅
  const complete = Boolean(acceptedBy && acceptedAt && mitigation && expiresAt);
  // 已落盘的接受记录不能因为少个到期日就被回滚成“未接受”：那会让用户每轮都被同一张卡问一遍。
  // 这里保留接受状态，只标 incomplete，由条件项要求补齐，不改变既有事实。
  if (options.lenient) {
    return {
      status: requested,
      acceptedBy: acceptedBy || undefined,
      acceptedAt: acceptedAt || undefined,
      mitigation: mitigation || undefined,
      verification: verification || undefined,
      expiresAt: expiresAt || undefined,
      ...(requested === 'accepted' && !complete ? { incomplete: true } : {})
    };
  }
  return {
    status: requested === 'accepted' && !complete ? 'pending' : requested,
    acceptedBy: acceptedBy || undefined,
    acceptedAt: acceptedAt || undefined,
    mitigation: mitigation || undefined,
    verification: verification || undefined,
    expiresAt: expiresAt || undefined
  };
}

function sanitizeRisk(input: unknown, options: { lenient?: boolean } = {}): RiskItem | undefined {
  if (!input || typeof input !== 'object') {
    return undefined;
  }
  const raw = input as Record<string, unknown>;
  const riskId = cleanText(raw.riskId, 80);
  const title = cleanText(raw.title, 160);
  const change = cleanText(raw.change, 1000);
  const failureMode = cleanText(raw.failureMode, 600);
  if (!riskId || !title || !change || !failureMode) {
    return undefined;
  }
  return {
    riskId,
    level: RISK_LEVELS.includes(raw.level as RiskLevel) ? (raw.level as RiskLevel) : 'P1',
    title,
    change,
    evidence: cleanList(raw.evidence, 20, 300),
    impact: cleanList(raw.impact, 20, 300),
    failureMode,
    options: cleanList(raw.options, 10, 500),
    recommended: cleanText(raw.recommended, 600) || undefined,
    rollback: cleanText(raw.rollback, 600) || undefined,
    verification: cleanList(raw.verification, 20, 300),
    acceptance: sanitizeAcceptance(raw.acceptance, options)
  };
}

function readAcceptedRisks(root: string): RiskItem[] {
  const file = path.join(root, '.quality-center', 'accepted-risks.json');
  const raw = readJson<{ risks?: unknown[] }>(file);
  if (!raw || !Array.isArray(raw.risks)) {
    return [];
  }
  // 历史记录按宽松口径读：接受是既成事实，不能因为字段不全被“回滚”
  return raw.risks
    .map((item) => sanitizeRisk(item, { lenient: true }))
    .filter((item): item is RiskItem => Boolean(item));
}

/**
 * 把本轮风险卡和已接受记录合并：同一 riskId 以“更明确的接受状态”为准。
 * 已接受记录不会因为 AI 下次少传一张卡而消失，避免审计断链。
 */
function mergeRisks(root: string, input: RiskItem[] | undefined): RiskItem[] {
  const byId = new Map<string, RiskItem>();
  for (const item of readAcceptedRisks(root)) {
    byId.set(item.riskId, item);
  }
  for (const item of input ?? []) {
    const existing = byId.get(item.riskId);
    if (!existing) {
      byId.set(item.riskId, item);
      continue;
    }
    const incomingAccepted = item.acceptance.status === 'accepted';
    const existingAccepted = existing.acceptance.status === 'accepted';
    byId.set(item.riskId, {
      ...item,
      acceptance: incomingAccepted || !existingAccepted ? item.acceptance : existing.acceptance
    });
  }
  return [...byId.values()];
}

function writeAcceptedRisks(root: string, risks: RiskItem[]): void {
  const accepted = risks.filter((item) => item.acceptance.status === 'accepted');
  const file = path.join(root, '.quality-center', 'accepted-risks.json');
  let previous: RiskItem[] = [];
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as { risks?: RiskItem[] };
    previous = Array.isArray(raw.risks) ? raw.risks : [];
  } catch {
    previous = [];
  }
  fs.writeFileSync(
    file,
    `${JSON.stringify({ schemaVersion: '1', updatedAt: new Date().toISOString(), risks: accepted }, null, 2)}\n`,
    'utf8'
  );
  appendRiskAudit(root, previous, accepted);
}

/** append-only 审计：接受、续期、撤销都留痕；accepted-risks.json 只是当前快照 */
function appendRiskAudit(root: string, previous: RiskItem[], next: RiskItem[]): void {
  const file = path.join(root, '.quality-center', 'risk-audit.jsonl');
  const events: Record<string, unknown>[] = [];
  const before = new Map(previous.map((item) => [item.riskId, item]));
  const after = new Map(next.map((item) => [item.riskId, item]));
  const now = new Date().toISOString();
  for (const item of next) {
    const old = before.get(item.riskId);
    if (
      !old ||
      old.acceptance.acceptedBy !== item.acceptance.acceptedBy ||
      old.acceptance.acceptedAt !== item.acceptance.acceptedAt ||
      old.acceptance.expiresAt !== item.acceptance.expiresAt ||
      old.acceptance.mitigation !== item.acceptance.mitigation
    ) {
      events.push({
        at: now,
        event: old ? 'renewed' : 'accepted',
        riskId: item.riskId,
        level: item.level,
        acceptedBy: item.acceptance.acceptedBy,
        expiresAt: item.acceptance.expiresAt,
        mitigation: item.acceptance.mitigation,
        verification: item.acceptance.verification
      });
    }
  }
  for (const item of previous) {
    if (!after.has(item.riskId)) {
      events.push({ at: now, event: 'revoked', riskId: item.riskId, level: item.level, acceptedBy: item.acceptance.acceptedBy });
    }
  }
  if (events.length > 0) {
    fs.appendFileSync(file, `${events.map((event) => JSON.stringify(event)).join('\n')}\n`, 'utf8');
  }
}

function riskExpiry(risks: RiskItem[]): { expired: string[]; expiring: string[] } {
  const expired: string[] = [];
  const expiring: string[] = [];
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  for (const risk of risks) {
    if (risk.acceptance.status !== 'accepted' || !risk.acceptance.expiresAt) {
      continue;
    }
    const expiry = Date.parse(risk.acceptance.expiresAt);
    if (!Number.isFinite(expiry)) {
      continue;
    }
    const days = Math.ceil((expiry - today.getTime()) / 86_400_000);
    if (days < 0) {
      expired.push(`${risk.riskId}（${risk.acceptance.expiresAt}）`);
    } else if (days <= 7) {
      expiring.push(`${risk.riskId}（${days} 天后到期）`);
    }
  }
  return { expired, expiring };
}

function riskBlockReason(risks: RiskItem[]): string | undefined {
  const { expired } = riskExpiry(risks);
  if (expired.length > 0) {
    return `有 ${expired.length} 个已接受风险已过期：${expired.join(', ')}。重新评估并续期，或撤销接受。`;
  }
  const pendingP0 = risks.filter(
    (item) => item.level === 'P0' && item.acceptance.status !== 'accepted'
  );
  if (pendingP0.length > 0) {
    return (
      `有 ${pendingP0.length} 个 P0 风险未接受：${pendingP0.map((item) => item.riskId).join(', ')}。` +
      '先补齐影响面、失败表现、缓解措施、回滚与验证清单；用户明确接受后才能收尾。'
    );
  }
  const incompleteP0 = risks.filter(
    (item) =>
      item.level === 'P0' &&
      (item.evidence.length === 0 || item.impact.length === 0 || item.verification.length === 0)
  );
  if (incompleteP0.length > 0) {
    return (
      `有 ${incompleteP0.length} 个 P0 风险卡缺必填证据：${incompleteP0.map((item) => item.riskId).join(', ')}。` +
      'P0 必须写清 evidence、impact、verification，不能只写一句结论。'
    );
  }
  return undefined;
}

function readJson<T>(file: string): T | undefined {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return undefined;
  }
}

function summaryOf(summary: Record<string, unknown> | undefined, total: number): Record<string, number> {
  const result: Record<string, number> = { total };
  for (const source of SOURCES) {
    result[source] = Number(summary?.[source] ?? 0);
  }
  for (const severity of ['critical', 'high', 'medium', 'low']) {
    result[severity] = Number(summary?.[severity] ?? 0);
  }
  return result;
}

/** 取源码与构建清单的最新修改时间；跳过 target/.git/.quality-center，避免把构建产物算成“改动” */
function latestSourceMtime(root: string): number {
  const skip = new Set(['target', '.git', '.quality-center', 'node_modules', '.idea', '.mvn']);
  let latest = 0;
  const walk = (dir: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (skip.has(entry.name)) {
        continue;
      }
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && /\.(java|kt|xml|properties|yml|yaml)$/i.test(entry.name)) {
        try {
          latest = Math.max(latest, fs.statSync(full).mtimeMs);
        } catch {
          // 文件在遍历时消失：忽略
        }
      }
    }
  };
  const pom = path.join(root, 'pom.xml');
  try {
    latest = fs.statSync(pom).mtimeMs;
  } catch {
    // 非 Maven 项目：只按源码判断
  }
  walk(path.join(root, 'src'));
  return latest;
}

export function finalizeRun(root: string, options: FinalizeOptions = {}): FinalizeResult {
  const issuesFile = path.join(root, '.quality-center', 'issues.json');
  const currentRaw = readJson<{
    generatedAt?: string;
    issues?: unknown[];
    summary?: Record<string, unknown>;
    scanSources?: string[];
    inputs?: ScanInputs;
    gateFacts?: GateFacts;
    scanMeta?: ScanMeta;
  }>(issuesFile);
  if (!currentRaw || !Array.isArray(currentRaw.issues)) {
    return { ok: false, reason: '还没有当前扫描结果：先执行 quality_scan 复扫', executed: false, verdict: 'not-ready' };
  }
  const current: NonNullable<FinalizeResult['current']> = {
    at: currentRaw.generatedAt ?? '',
    total: currentRaw.issues.length,
    bySource: summaryOf(currentRaw.summary, currentRaw.issues.length),
    ...(Array.isArray(currentRaw.scanSources) ? { scanSources: currentRaw.scanSources } : {}),
    ...(currentRaw.gateFacts ? { gateFacts: currentRaw.gateFacts } : {}),
    ...(currentRaw.scanMeta ? { scanMeta: currentRaw.scanMeta } : {})
  };
  // SPRING_ENDPOINT 是 Spring 端点识别标记，不是缺陷；展示原始 338，但分母用有效 261
  const informational = (currentRaw.issues as { source?: string; rule?: string }[]).filter(
    (issue) => issue.source === 'spotbugs' && String(issue.rule ?? '').toUpperCase() === 'SPRING_ENDPOINT'
  ).length;
  const consolidationCount = (
    Array.isArray((currentRaw as { suggestions?: unknown }).suggestions)
      ? ((currentRaw as { suggestions?: { category?: string }[] }).suggestions ?? [])
      : []
  ).filter((item) => item.category === 'duplicate').length;
  current.informational = informational;
  current.effectiveTotal = Math.max(0, current.total - informational);
  // 密钥数必须独立于“有没有升级计划”：没有 plan 时 remaining 为空，不能把 gitleaks 8 误读成 0。
  const secretCount = Number(current.bySource.gitleaks ?? 0);

  const state = readRunState(root);
  // 收尾必须基于“改动之后的复扫”：AI 经常做完修复直接 finalize，面板于是永远看不到新结果。
  // 用事实文件的 mtime 兜底，和 AI 自己怎么说无关。
  const currentMs = Date.parse(current.at) || fs.statSync(issuesFile).mtimeMs;
  const latestChange = latestSourceMtime(root);
  if (latestChange && currentMs + 2000 < latestChange) {
    return {
      ok: false,
      executed: false,
      verdict: 'not-ready',
      reason:
        `当前扫描结果早于源码/依赖变更（扫描 ${new Date(currentMs).toISOString()}，` +
        `最新变更 ${new Date(latestChange).toISOString()}）：先完成改动，再 quality_scan 复扫，最后 quality_finalize。`
    };
  }
  const releaseGateConfig = readReleaseGateConfig(root);
  const releaseConfigError = releaseGateConfig.errors.length > 0 ? releaseGateConfig.errors.join('；') : undefined;
  const authNow = loadAuthorization(root);
  const scopes = authNow.value?.scopes?.length
    ? authNow.value.scopes
    : state?.scopes?.length
      ? state.scopes
      : [];
  // 授权是预算，队列是执行。active 授权下队列没清空，不允许用 finalize 把“没干”记成“终态”。
  let queueNow: ReturnType<typeof ensureWorkQueue>;
  let appliedPackageNames = new Set<string>();
  if (authNow.exists && isAuthorizationActive(authNow)) {
    const queue = ensureWorkQueue(root);
    queueNow = queue;
    if (queue) {
      const queueStats = queueSummary(queue);
      if (queueStats.remainingBatches > 0 && !options.allowPartial) {
        return {
          ok: false,
          executed: false,
          verdict: 'not-ready',
          reason:
            `授权工作队列还有 ${queueStats.remainingBatches} 个批次 / ${queueStats.remaining} 项未验证：` +
            '先按 quality_work_queue 的 batchId 执行并写回证据，队列清空后再 finalize。'
        };
      }
    }
  }
  const staticCount = Math.max(
    0,
    Number(current.bySource.spotbugs ?? 0) +
      Number(current.bySource.qcsec ?? 0) +
      Number(current.bySource.astgrep ?? 0) -
      informational
  );
  // 静态硬门禁不再用“静态项总数 > 0”一刀切：未授权的静态项属于 awaiting，
  // 不能因为它们存在就要求进入 static_fix。真正的门禁看 scopeCoverage.executableOpen。
  const baselineDigest = readScanBaseline(root);
  const baseline = baselineDigest
    ? {
        at: baselineDigest.generatedAt,
        total: baselineDigest.total,
        bySource: summaryOf(baselineDigest.summary, baselineDigest.total)
      }
    : undefined;

  let delta: FinalizeResult['delta'];
  if (baselineDigest && baseline) {
    const beforeKeys = new Set(baselineDigest.keys);
    const afterKeys = new Set((currentRaw.issues as { source?: string; rule?: string; package?: string; file?: string; line?: number }[]).map((issue) =>
      [issue.source, issue.rule, issue.package ?? '', issue.file ?? '', issue.line ?? 0].join('|')
    ));
    let added = 0;
    for (const key of afterKeys) {
      if (!beforeKeys.has(key)) {
        added += 1;
      }
    }
    let removed = 0;
    for (const key of beforeKeys) {
      if (!afterKeys.has(key)) {
        removed += 1;
      }
    }
    const bySource: Record<string, { before: number; after: number; change: number }> = {};
    const newlyVisible: string[] = [];
    for (const source of SOURCES) {
      const before = baseline.bySource[source] ?? 0;
      const after = current.bySource[source] ?? 0;
      bySource[source] = { before, after, change: after - before };
      if (before === 0 && after > 0) {
        newlyVisible.push(source);
      }
    }
    delta = {
      added,
      removed,
      totalChange: current.total - baseline.total,
      bySource,
      newlyVisible
    };
  }

  let plan: Record<string, unknown> | undefined;
  let remaining: FinalizeResult['remaining'];
  let crossLinePending = 0;
  let crossLineAuthorized = 0;
  let planAwaitingDm = 0;
  let jdkBlocked = 0;
  let unavailableFix: NonNullable<FinalizeResult['remaining']>['unavailableFix'] = [];
  const authorization = loadAuthorization(root);
  const activeAuth = isAuthorizationActive(authorization) ? authorization.value : undefined;
  // 终态报告必须保留“本轮授权清单”用于分账：授权已 consumed 时不能再当成没有授权，
  // 否则重跑 finalize 会把清单外规则族误算成 eligible，并把已消费授权报成 null。
  const authValue = activeAuth ?? (authorization.value?.status === 'consumed' ? authorization.value : undefined);
  try {
    const check = checkUpgradePlan(root);
    const file = readUpgradePlan(root, check.planId);
    plan = {
      planId: check.planId,
      state: check.state,
      applied: check.appliedCount ?? 0,
      total: check.total ?? 0,
      nextGroup: check.nextGroup,
      nextLabel: check.nextGroup ? PLAN_GROUP_LABEL[check.nextGroup] : undefined,
      blocked: check.blocked ?? [],
      groups: []
    };
    // 真实已落盘数从 steps 读，避免用计划候选数猜
    const stepsFile = path.join(root, '.quality-center', 'upgrade', check.planId, 'steps.json');
    const steps = readJson<{ packages?: string[] }[]>(stepsFile) ?? [];
    const appliedNames = new Set(steps.flatMap((step) => step.packages ?? []));
    appliedPackageNames = appliedNames;
    plan.groups = file.groups.map((group) => ({
      name: group.name,
      label: PLAN_GROUP_LABEL[group.name],
      total: group.candidates.length,
      applied: group.candidates.filter((candidate) => appliedNames.has(candidate)).length
    }));
    plan.applied = appliedNames.size;

    const crossLineOpen = file.candidates.filter(
      (item) => item.crossLine === true && !appliedNames.has(item.packageName)
    );
    crossLinePending = crossLineOpen.length;
    crossLineAuthorized = authValue
      ? crossLineOpen.filter((item) => crossLineGranted(authValue, item.packageName, item.to)).length
      : 0;
    planAwaitingDm = countPlanDmAwaiting(
      file.candidates,
      appliedNames,
      authValue !== undefined,
      (pkg) => (authValue ? dependencyManagementGranted(authValue, pkg) : false)
    );
    unavailableFix = selectUnavailableFixes(file.skipped).map((item) => ({
      packageName: item.packageName,
      installedVersion: item.installedVersion,
      fixedVersion: item.fixedVersion,
      cveCount: item.cveCount,
      reason: item.reason
    }));
    jdkBlocked = file.skipped.filter((item) => /需要\s*Java|JDK/i.test(String(item.reason ?? ''))).length;

    const skipped = file.skipped
      .filter((item) => item.decision === 'policy-denied' || /dependencyManagement|策略未授权/.test(item.reason))
      .map((item) => ({
        packageName: item.packageName,
        installedVersion: item.installedVersion,
        fixedVersion: item.fixedVersion,
        cveCount: item.cveCount,
        reason: item.reason
      }));
    const crossLine = file.candidates
      .filter((item) => item.crossLine === true)
      .map((item) => ({
        packageName: item.packageName,
        from: item.from,
        to: item.to,
        cveCount: item.cveCount
      }));
    const bySource = current.bySource;
    const reportOnly: NonNullable<FinalizeResult['remaining']>['reportOnly'] = [];
    const addReport = (source: string, label: string, reason: string, subtract = 0): void => {
      const count = Math.max(0, Number(bySource[source] ?? 0) - subtract);
      if (count > 0) {
        reportOnly.push({ source, label, count, reason });
      }
    };
    addReport('spotbugs', 'SpotBugs 静态缺陷（有效）', '多数是编码/防御性规范（如序列化、编码、空值、资源），不是业务语义；可让 AI 逐条给 diff，确认后改', informational);
    addReport('qcsec', '配置安全', '暴露面、权限模型与凭证策略要按部署环境决定');
    addReport('astgrep', 'AST 语义规则', '权限模型、输入校验、安全设计需要业务判断');
    addReport('checkstyle', '代码质量', '未命中确定性修复清单，需人工复核');
    remaining = {
      policyDenied: skipped,
      crossLine,
      unavailableFix,
      reportOnly,
      secrets: secretCount,
      informational
    };
  } catch {
    plan = undefined;
    remaining = undefined;
  }

  const buildFile = path.join(root, '.quality-center', 'build-result.json');
  const build = readJson<Record<string, unknown>>(buildFile);
  const buildMs = fs.existsSync(buildFile) ? fs.statSync(buildFile).mtimeMs : 0;
  // 生产准入证据必须晚于最后一次源码/依赖变更；构建早于改动时不能拿旧结果证明通过。
  const buildFresh = Boolean(build?.ok === true && buildMs > 0 && (!latestChange || buildMs + 2000 >= latestChange));
  const blocked = [
    ...(state?.blocked.map((item) => item.message) ?? []),
    ...((plan?.blocked as { packageName: string; reason: string }[] | undefined) ?? []).map(
      (item) => `${item.packageName}: ${item.reason}`
    )
  ];
  const risks = mergeRisks(root, options.risks);
  const pendingP0Reason = riskBlockReason(risks);
  const planBlocked = plan ? (plan.blocked as unknown[] | undefined)?.length ?? 0 : 0;
  const planOpen = plan ? Math.max(0, Number(plan.total ?? 0) - Number(plan.applied ?? 0)) : 0;
  // 计划里被策略拒绝的候选不算可执行；跨大版本单独分账：授权内 eligible，未授权 awaiting
  const crossLineAwaiting = Math.max(0, crossLinePending - crossLineAuthorized);
  const planPending = Math.max(0, planOpen - planBlocked - crossLinePending - planAwaitingDm) + crossLineAuthorized;
  const declaredEligible =
    options.eligibleRemaining !== undefined && Number.isFinite(Number(options.eligibleRemaining))
      ? Math.max(0, Math.floor(Number(options.eligibleRemaining)))
      : undefined;
  // 不信任 AI 口头“修完了”：未落盘计划项和未处理的规则族本身就算可执行项；AI 声明的值只能更严格
  const tests = build?.tests as
    | { state?: string; total?: number; failures?: number; errors?: number; skipped?: number }
    | undefined;
  const testState = tests?.state ?? 'unknown';
  const reportOnlyTotal = (remaining?.reportOnly ?? []).reduce((sum, item) => sum + item.count, 0);
  const fixed = Math.max(
    delta?.removed ?? 0,
    Math.max(0, Number(baseline?.total ?? current.total) - current.total),
    verifiedBatchItemCount(root)
  );
  const policyOpenCount = Math.max(remaining ? remaining.policyDenied.length : blocked.length, planBlocked);
  const policyGranted = authValue
    ? (remaining?.policyDenied ?? []).filter((item) => dependencyManagementGranted(authValue, item.packageName)).length
    : 0;
  const policyAwaiting = authValue
    ? Math.max(0, (remaining?.policyDenied.length ?? planBlocked) - policyGranted)
    : 0;
  // 有授权文件时，未列清单的 DM 算等待授权；已列清单但旧计划仍标记 skipped 的，算可执行（需重新 plan）
  const blockedPolicy = authValue ? 0 : policyOpenCount;
  const policyEligible = authValue ? policyGranted : 0;
  const acceptedRisk = risks.filter((item) => item.acceptance.status === 'accepted').length;
  const familyDecisions = readRuleFamilyDecisions(root);
  // 「决定保留」也必须进账：以前只认 accepted/manual，用户说“这族剩下的不动”无处可写，
  // 于是每轮 finalize 都把它重新算成可执行，项目永远 blocked。
  const retention = readRetentionDecisions(root);
  const ruleFamilies = buildRuleFamilies(currentRaw.issues as Issue[], familyDecisions);
  const ruleFamilyBacklog = buildRuleFamilyBacklog(currentRaw.issues as Issue[]);
  const backlogCount = ruleFamilyBacklog.reduce((sum, item) => sum + item.count, 0);
  const authorizedFamilies = ruleFamilies
    .filter((family) => (authValue ? familyGrantFor(authValue, family.id) === 'accepted' : false))
    .map((family) => family.id);
  const ledger = buildLedger({
    issues: currentRaw.issues as Issue[],
    familyDecisions,
    retention,
    authorizedFamilies,
    hasAuthorization: Boolean(authValue)
  });
  const familyBuckets: {
    family: { id: string; label: string; count: number; reason: string };
    status: 'eligible' | 'retained' | 'manual' | 'awaiting-authorization';
    retainedReason?: string;
    retainedAt?: string;
    retainedBy?: string;
  }[] = [];
  for (const row of ledger.families) {
    const reason = row.why;
    if (row.eligible > 0) {
      familyBuckets.push({
        family: { id: row.id, label: row.label, count: row.eligible, reason },
        status: 'eligible'
      });
    }
    if (row.retained > 0) {
      familyBuckets.push({
        family: {
          id: row.id,
          label: row.label,
          count: row.retained,
          reason: row.retainedReason ?? '已决定保留'
        },
        status: 'retained',
        retainedReason: row.retainedReason,
        retainedAt: row.retainedAt,
        retainedBy: row.retainedBy
      });
    }
    if (row.manual > 0) {
      familyBuckets.push({
        family: { id: row.id, label: row.label, count: row.manual, reason },
        status: 'manual'
      });
    }
    if (row.awaiting > 0) {
      familyBuckets.push({
        family: { id: row.id, label: row.label, count: row.awaiting, reason },
        status: 'awaiting-authorization'
      });
    }
  }
  // 每个规则族内部按规则计数：族名对用户没意义，得能说出“这 76 项里 41 项是 REC_CATCH_EXCEPTION”
  const ruleCountByFamily = new Map<string, { rule: string; count: number }[]>();
  {
    const acc = new Map<string, Map<string, number>>();
    for (const issue of currentRaw.issues as Issue[]) {
      const familyId = familyIdOfIssue(issue);
      if (!familyId) {
        continue;
      }
      const rule = issue.rule || '(unknown)';
      const bucket = acc.get(familyId) ?? new Map<string, number>();
      bucket.set(rule, (bucket.get(rule) ?? 0) + 1);
      acc.set(familyId, bucket);
    }
    for (const [familyId, bucket] of acc) {
      ruleCountByFamily.set(
        familyId,
        [...bucket.entries()].map(([rule, count]) => ({ rule, count })).sort((a, b) => b.count - a.count)
      );
    }
  }
  const familyEligible = familyBuckets
    .filter((item) => item.status === 'eligible')
    .reduce((sum, item) => sum + item.family.count, 0);
  const familyManual = familyBuckets
    .filter((item) => item.status === 'manual')
    .reduce((sum, item) => sum + item.family.count, 0);
  const familyRetained = familyBuckets
    .filter((item) => item.status === 'retained')
    .reduce((sum, item) => sum + item.family.count, 0);
  const familyAwaiting = familyBuckets
    .filter((item) => item.status === 'awaiting-authorization')
    .reduce((sum, item) => sum + item.family.count, 0);
  const ledgerEligible = planPending + familyEligible + policyEligible;
  const awaitingAuthorization = crossLineAwaiting + familyAwaiting + policyAwaiting;
  const needsReplan = (remaining?.policyDenied ?? []).filter(
    (item) =>
      authValue &&
      dependencyManagementGranted(authValue, item.packageName) &&
      !appliedPackageNames.has(item.packageName)
  ).length;
  const ledgerQueue = queueNow ?? readWorkQueue(root);
  const batchLedger = {
    queued: ledgerQueue?.batches.filter((batch) => batch.status === 'queued').length ?? 0,
    running: ledgerQueue?.batches.filter((batch) => batch.status === 'running').length ?? 0,
    verificationPending: ledgerQueue?.items.filter((item) => item.status === 'fixed').length ?? 0,
    needsReplan,
    failedBatch: ledgerQueue?.batches.filter((batch) => batch.status === 'failed').length ?? 0
  };
  const declaredExcess = Math.max(0, (declaredEligible ?? 0) - ledgerEligible);
  // 账本口径：计划可执行 + 未决定规则族 + AI 额外声明的可执行项；三者相加与最终分母一致
  const eligibleRemaining = ledgerEligible + declaredExcess;
  const releasePolicy = readReleasePolicy(root);
  const authorizedScopes = scopes.length ? scopes : ['all'];
  const expandedScopes = authorizedScopes.includes('all')
    ? ['upgrade', 'consolidation', 'code', 'secrets', 'static']
    : authorizedScopes.filter((scope) => scope !== 'all');
  const staticTableFamilies = RULE_FAMILY_TABLE.length;
  const staticAcceptedFamilies = authValue?.static?.families.accepted.length ?? 0;
  const staticPhaseRecorded =
    (state?.declaredPhases ?? []).includes('static_fix') ||
    readBatchResults(root).some((record) => record.kind === 'static' && record.status === 'verified');
  const hasScope = (scope: string): boolean =>
    authorizedScopes.includes('all') || authorizedScopes.includes(scope);
  const scopeLevel = (scope: string): 'full' | 'partial' | 'scope-only' | 'none' => {
    if (!authValue || !hasScope(scope)) {
      return 'none';
    }
    if (scope === 'static') {
      if (staticAcceptedFamilies === 0) {
        return 'scope-only';
      }
      return staticAcceptedFamilies >= staticTableFamilies ? 'full' : 'partial';
    }
    if (scope === 'upgrade') {
      return crossLineAwaiting === 0 && planAwaitingDm === 0 && policyAwaiting === 0
        ? 'full'
        : 'partial';
    }
    return 'scope-only';
  };
  const scopeCoverage: NonNullable<FinalizeResult['scopeCoverage']> = expandedScopes.map((scope) => {
    let executableOpen = 0;
    let awaitingCount = 0;
    let manualCount = 0;
    let openCount = 0;
    let phaseEntered = true;
    if (scope === 'upgrade') {
      executableOpen = planPending + policyEligible;
      awaitingCount = crossLineAwaiting + planAwaitingDm + policyAwaiting;
      openCount = executableOpen + awaitingCount;
      phaseEntered = Boolean(plan);
    } else if (scope === 'static') {
      executableOpen = familyEligible;
      awaitingCount = familyAwaiting;
      // 手工项 = 静态总开项 - 授权可执行 - 待授权 - 已决定保留，避免把保留/backlog 当成“人工待办”
      manualCount = Math.max(0, staticCount - executableOpen - awaitingCount - familyRetained);
      openCount = staticCount;
      phaseEntered = staticPhaseRecorded;
    } else if (scope === 'code') {
      manualCount = Number(current.bySource.checkstyle ?? 0);
      openCount = manualCount;
      phaseEntered = (state?.declaredPhases ?? []).includes('fix');
    } else if (scope === 'consolidation') {
      manualCount = consolidationCount;
      openCount = consolidationCount;
    } else if (scope === 'secrets') {
      manualCount = Number(current.bySource.gitleaks ?? 0);
      openCount = manualCount;
    }
    const level = scopeLevel(scope);
    const status: NonNullable<FinalizeResult['scopeCoverage']>[number]['status'] =
      openCount === 0
        ? 'covered'
        : scope === 'secrets'
          ? 'blocked'
          : executableOpen > 0
            ? phaseEntered
              ? 'in-progress'
              : 'not-run'
            : awaitingCount > 0
              ? 'awaiting-authorization'
              : manualCount > 0
                ? 'manual'
                : 'manual';
    return {
      scope,
      label: SCOPE_LABEL[scope] ?? scope,
      authorized: level !== 'none',
      authorizationLevel: level,
      ...(scope === 'static'
        ? { authorizedFamilies: staticAcceptedFamilies, totalFamilies: staticTableFamilies }
        : {}),
      phaseEntered,
      executableOpen,
      awaitingCount,
      manualCount,
      openCount,
      status
    };
  });

  const readiness: ReadinessResult = { level: 'ready', blockers: [], conditions: [], nextActions: [] };
  const completionItems: NonNullable<FinalizeResult['completion']>['items'] = [];
  if (planPending > 0) {
    completionItems.push({
      kind: 'plan',
      id: plan?.planId ? String(plan.planId) : 'current-plan',
      count: planPending,
      status: 'eligible',
      reason: '计划中还有未落盘的候选'
    });
  }
  if (crossLineAwaiting > 0) {
    completionItems.push({
      kind: 'authorization',
      id: 'cross-line',
      count: crossLineAwaiting,
      status: 'awaiting-authorization',
      reason: '跨大版本未在授权清单内，AI 不得自行写；等人在授权里逐包确认'
    });
  }
  if (planAwaitingDm > 0) {
    completionItems.push({
      kind: 'authorization',
      id: 'plan-dependency-management',
      count: planAwaitingDm,
      status: 'awaiting-authorization',
      reason: '计划里的间接依赖不在本轮授权快照内；等新授权后重新生成计划，不得沿用旧授权写穿'
    });
  }
  for (const { family, status, retainedReason, retainedAt, retainedBy } of familyBuckets) {
    if (status === 'retained') {
      completionItems.push({
        kind: 'retained',
        id: family.id,
        count: family.count,
        status,
        reason:
          `已决定不修：${retainedReason ?? family.reason}` +
          (retainedAt ? `（${String(retainedAt).slice(0, 10)} 由 ${retainedBy ?? '用户'} 定案）` : '')
      });
      continue;
    }
    completionItems.push({
      kind: 'rule-family',
      id: family.id,
      count: family.count,
      status,
      reason:
        status === 'manual'
          ? `已转人工：${family.reason}`
          : status === 'awaiting-authorization'
            ? `还没授权，AI 不能自己决定：${family.reason}`
            : `已授权按族批量处理`
    });
  }
  if (backlogCount > 0) {
    completionItems.push({
      kind: 'rule-family',
      id: 'backlog',
      count: backlogCount,
      status: 'manual',
      reason: '这些规则不在批量修复清单里，插件没有对应改法，只能人工逐条判断'
    });
  }
  if (consolidationCount > 0) {
    completionItems.push({
      kind: 'scope',
      id: 'consolidation',
      count: consolidationCount,
      status: 'manual',
      reason: '依赖收敛需要人工确认能力类别、迁移顺序与删除范围，不能自动删依赖'
    });
  }
  if (declaredExcess > 0) {
    completionItems.push({
      kind: 'manual',
      id: 'declared-eligible',
      count: declaredExcess,
      status: 'eligible',
      reason: 'AI 额外声明的可执行项，已并入账本，不能靠口头数字绕过'
    });
  }
  // 「人工判断」= 报告口径里没有被任何规则族覆盖到的项。
  // 之前只减了“人工族”，等于把已授权可批量处理的族又算了一遍人工（本项目上是多算 2197 项），
  // 数字大得没道理，用户也没法核对。这里把族（不论最终状态）与 backlog 都先扣掉，剩下才是真余量。
  const familyCoveredTotal = familyBuckets.reduce((sum, item) => sum + item.family.count, 0);
  const manualRemainder = Math.max(0, reportOnlyTotal - familyCoveredTotal - backlogCount);
  if (manualRemainder > 0) {
    completionItems.push({
      kind: 'manual',
      id: 'static-residual',
      count: manualRemainder,
      status: 'manual',
      reason: '没落进任何规则族的报告项（多为低优先级风格/防御性提示），插件没有对应改法'
    });
  }
  if (unavailableFix.length > 0) {
    completionItems.push({
      kind: 'unavailable-fix',
      id: 'unavailable-fix',
      count: unavailableFix.length,
      status: 'manual',
      reason: `漏洞库修复版本在当前仓库不可解析（${unavailableFix
        .map((item) => item.packageName)
        .join('、')}）；不自动升级，需人工选定可用版本或等待镜像同步`
    });
  }
  if (secretCount > 0) {
    const confirmed = Boolean(authValue?.secrets?.rotationConfirmedBy);
    completionItems.push({
      kind: 'secrets',
      id: 'secrets',
      count: secretCount,
      status: confirmed ? 'manual' : 'blocked',
      reason: confirmed
        ? `密钥轮换已由 ${authValue?.secrets?.rotationConfirmedBy} 确认；历史清理仍需人工跟踪`
        : '密钥泄露必须先轮换并清理历史'
    });
  }
  if (blockedPolicy > 0) {
    completionItems.push({
      kind: 'policy',
      id: 'policy',
      count: blockedPolicy,
      status: 'blocked',
      reason: '间接依赖未授权（未配置授权清单）'
    });
  }
  if (policyEligible > 0) {
    completionItems.push({
      kind: 'policy',
      id: 'dependency-management-granted',
      count: policyEligible,
      status: 'eligible',
      reason: '授权已写穿，但当前计划仍把 DM 项标记为 skipped；重新生成计划后落盘'
    });
  }
  if (policyAwaiting > 0) {
    completionItems.push({
      kind: 'authorization',
      id: 'dependency-management',
      count: policyAwaiting,
      status: 'awaiting-authorization',
      reason: '间接依赖未列入授权清单；写穿后需重新生成计划才会变成可执行项'
    });
  }
  const completion = {
    eligibleRemaining: completionItems
      .filter((item) => item.status === 'eligible')
      .reduce((sum, item) => sum + item.count, 0),
    awaitingAuthorization: completionItems
      .filter((item) => item.status === 'awaiting-authorization')
      .reduce((sum, item) => sum + item.count, 0),
    manual: completionItems
      .filter((item) => item.status === 'manual')
      .reduce((sum, item) => sum + item.count, 0),
    blocked: completionItems
      .filter((item) => item.status === 'blocked')
      .reduce((sum, item) => sum + item.count, 0),
    // 已决定保留：不是未完成，也不是人工待办；单列一档，报告和面板都只读这个数
    retained: completionItems
      .filter((item) => item.status === 'retained')
      .reduce((sum, item) => sum + item.count, 0),
    items: completionItems
  };
  // 把「人工判断 N 项」摊成可核对的构成：类别 + 条数 + 为什么人工 + 具体规则
  const manualBreakdown: NonNullable<FinalizeResult['manualBreakdown']> = completionItems
    .filter((item) => item.status === 'manual')
    .map((item) => {
      const labelOf = (): string => {
        if (item.kind === 'rule-family') {
          if (item.id === 'backlog') {
            return '还没归类的 SpotBugs 规则';
          }
          const family = ruleFamilies.find((candidate) => candidate.id === item.id);
          return family ? family.label : item.id;
        }
        if (item.id === 'consolidation') {
          return '依赖收敛';
        }
        if (item.kind === 'secrets') {
          return '密钥历史清理（已确认轮换后剩下的跟踪项）';
        }
        if (item.kind === 'unavailable-fix') {
          return '漏洞修复版本不可用';
        }
        return item.kind === 'manual' ? '没进规则表的项' : item.id;
      };
      const rules =
        item.kind === 'rule-family'
          ? item.id === 'backlog'
            ? ruleFamilyBacklog
                .flatMap((group) => group.ruleCounts ?? group.rules.map((rule) => ({ rule, count: 0 })))
                .sort((a, b) => b.count - a.count)
            : ruleCountByFamily.get(item.id)
          : undefined;
      return {
        id: item.id,
        label: labelOf(),
        count: item.count,
        why: item.reason,
        ...(rules && rules.length ? { rules: rules.filter((rule) => rule.count > 0).slice(0, 12) } : {}),
        ...(item.kind === 'rule-family' ? { open: 'authorization' as const } : {})
      };
    });
  if (completion.eligibleRemaining > 0) {
    readiness.blockers.push(
      `仍有 ${completion.eligibleRemaining} 个当前策略下可执行项未处理` +
        (completion.retained > 0 ? `（另有 ${completion.retained} 项是你已决定保留的，不再计入）` : '')
    );
  }
  const retainedLines =
    completion.retained > 0
      ? ledger.families
          .filter((row) => row.retained > 0)
          .slice(0, 4)
          .map(
            (row) =>
              `${row.label} ${row.retained} 项${row.retainedReason ? `（${row.retainedReason.slice(0, 60)}）` : ''}`
          )
      : [];
  if (completion.retained > 0) {
    readiness.conditions.push(
      `已决定保留 ${completion.retained} 项，不计入未完成：${retainedLines.join('；')}；` +
        '要改回来先在「去设置 · 已决定保留」里撤销，或直接跟我说撤销哪一族'
    );
  }
  if (pendingP0Reason) {
    readiness.blockers.push(pendingP0Reason);
  }
  // 构建结论必须带证据有效期：pom 变过、构建早于本轮扫描，旧结果不能当作“本轮构建失败”
  const gateAnswers = readGateAnswers(root);
  const buildGateChoice = String(gateAnswers['build-gate']?.optionId ?? '');
  const buildVerification = buildGateChoice === 'uat' || buildGateChoice === 'ci' ? buildGateChoice : '';
  const buildAtMs = Date.parse(String(build?.at ?? ''));
  const buildStale = Boolean(
    build &&
      build.ok !== true &&
      (build.drift === true || (Number.isFinite(buildAtMs) && buildAtMs < (Date.parse(current.at) || 0)))
  );
  if (buildVerification) {
    readiness.conditions.push(
      `构建按你的决定改在${buildVerification === 'uat' ? ' UAT 环境' : ' CI'}验证；本机没有构建证据，` +
        '上线前必须补那份通过记录，报告里不得写成“本机构建通过”'
    );
  } else if (!build || build.ok !== true) {
    readiness.blockers.push(
      build
        ? buildStale
          ? `构建证据已过期（构建于 ${String(build.at ?? '').slice(0, 16).replace('T', ' ')}，之后 pom 或代码又变过），` +
            '需重新 quality_build 才能判断，不能沿用旧结论'
          : `构建未通过（${String(build.gate ?? 'build')}），不能作为可上线结论`
        : '缺少 build-result.json：先完成 quality_build，再收尾'
    );
  }
  if (secretCount > 0) {
    const confirmed = Boolean(authValue?.secrets?.rotationConfirmedBy);
    if (confirmed) {
      readiness.conditions.push(
        `密钥 ${secretCount} 处已由 ${authValue?.secrets?.rotationConfirmedBy} 确认轮换；历史提交清理仍需完成`
      );
    } else {
      readiness.blockers.push(`仍有 ${secretCount} 处密钥未轮换/清理`);
    }
  }
  if (acceptedRisk > 0) {
    readiness.conditions.push(`已接受 ${acceptedRisk} 个风险，必须按风险卡的缓解与验证执行`);
  }
  const incompleteAcceptances = risks.filter(
    (item) => item.acceptance.status === 'accepted' && item.acceptance.incomplete
  );
  if (incompleteAcceptances.length > 0) {
    readiness.conditions.push(
      `有 ${incompleteAcceptances.length} 个已接受风险的签字信息不全（缺缓解措施或到期日）：` +
        `${incompleteAcceptances.map((item) => item.riskId).slice(0, 4).join('、')}；补齐即可，不用重新决定接受与否`
    );
    readiness.nextActions.push(
      '给上面几张风险卡补 mitigation / expiresAt（acceptance 保持 accepted），补完重新 finalize 即可'
    );
  }
  const { expiring } = riskExpiry(risks);
  if (expiring.length > 0) {
    readiness.conditions.push(`有 ${expiring.length} 个已接受风险将在 7 天内到期：${expiring.join(', ')}`);
  }
  if (awaitingAuthorization > 0) {
    readiness.conditions.push(
      `有 ${awaitingAuthorization} 项等待授权（跨大版本/规则族/依赖管理）；${
        authValue?.terminalPolicy === 'report-and-finish' ? '本 run 按终态报告收尾' : '按 stop-at-gates 停在授权闸门'
      }`
    );
  }
  if (remaining?.policyDenied.length && !authValue) {
    readiness.conditions.push(`${remaining.policyDenied.length} 项间接依赖未授权写 dependencyManagement`);
  }
  if (remaining?.crossLine.length && !authValue) {
    readiness.conditions.push(`${remaining.crossLine.length} 项跨大版本未确认兼容性`);
  }
  if (completion.manual > releasePolicy.maxManualItems) {
    readiness.conditions.push(
      `人工判断 ${completion.manual} 项，超过发布策略阈值 ${releasePolicy.maxManualItems}，最高只能到 conditional`
    );
  }
  for (const scope of scopeCoverage) {
    if (scope.executableOpen > 0 && (scope.status === 'not-run' || scope.status === 'in-progress')) {
      readiness.conditions.push(
        `授权范围「${scope.label}」仍有 ${scope.executableOpen} 项可执行未完成${scope.phaseEntered ? '' : '，且未进入执行阶段'}`
      );
    }
    if (scope.authorizationLevel === 'partial' && scope.openCount > 0) {
      readiness.conditions.push(
        `授权范围「${scope.label}」只覆盖部分执行清单` +
          (scope.scope === 'static' && scope.totalFamilies !== undefined
            ? `（规则族 ${scope.authorizedFamilies ?? 0}/${scope.totalFamilies}）`
            : `（${scope.awaitingCount} 项待授权）`)
      );
    }
  }
  if (testState !== 'executed') {
    if (releasePolicy.requireTests) {
      readiness.conditions.push(`测试未实际执行（${testState}），不能证明关键路径可用`);
    }
  } else if (Number(tests?.total ?? 0) < releasePolicy.minExecutedTests) {
    readiness.conditions.push(
      `测试仅 ${Number(tests?.total ?? 0)} 个用例，低于项目发布策略 ${releasePolicy.minExecutedTests}，最高只能到 conditional`
    );
  }
  if (readiness.blockers.length > 0) {
    readiness.level = 'blocked';
  } else if (readiness.conditions.length > 0) {
    readiness.level = 'conditional';
  }
  if (completion.eligibleRemaining > 0) {
    readiness.nextActions.push('继续修可执行项；每轮结束前重新扫描并更新 completion 账本，不能带着未完成项 finalize');
  }
  if (pendingP0Reason) {
    readiness.nextActions.push('补齐 P0 风险卡的影响面/失败表现/回滚/验证，并由用户明确接受或拒绝');
  }
  if (completion.retained > 0) {
    readiness.nextActions.push(
      `已决定保留的 ${completion.retained} 项不要再动；要改回就撤销对应保留决定，再按新授权重跑`
    );
  }
  if (buildVerification) {
    readiness.nextActions.push(
      `按决定在${buildVerification === 'uat' ? ' UAT 环境' : ' CI'}构建并把通过记录补进 build-result.json，不要在本地重复试跑`
    );
  } else if (!build || build.ok !== true) {
    readiness.nextActions.push(
      buildStale
        ? '构建证据已过期：重新 quality_build 后再 finalize；不要把旧日志当本轮结论'
        : '先运行 quality_build，构建通过后重新 finalize；构建失败不得用报告代替'
    );
  }
  if (secretCount > 0) {
    readiness.nextActions.push(
      authValue?.secrets?.rotationConfirmedBy
        ? '密钥轮换已确认：继续清理历史提交与日志中的旧值，并在报告中登记证据'
        : '先轮换密钥并清理历史泄露，再改配置引用；不要打印原值'
    );
  }
  if (acceptedRisk > 0) {
    readiness.nextActions.push('按 accepted-risks.json 的缓解措施上线，并完成风险卡里的上线后验证');
  }
  if (remaining?.policyDenied.length || remaining?.crossLine.length) {
    readiness.nextActions.push(
      awaitingAuthorization > 0
        ? '把等待授权的项补进 authorization.json（人确认）后重跑；未授权项写入终态报告，不要让 AI 自行扩权'
        : '按项授权间接依赖或确认跨大版本；不授权就保留为条件项，不写“已修复”'
    );
  }
  if (reportOnlyTotal > 0) {
    readiness.nextActions.push('静态/安全项按来源和严重度分批处理；本轮不再自动改的，登记为人工条件');
  }
  for (const scope of scopeCoverage) {
    if (scope.executableOpen > 0 && (scope.status === 'not-run' || scope.status === 'in-progress')) {
      readiness.nextActions.push(`先完成「${scope.label}」阶段剩余 ${scope.executableOpen} 项，或在范围决策里明确排除`);
    }
  }
  if (readiness.level === 'ready') {
    readiness.nextActions.push('P0=0、构建通过、测试覆盖达标、无人工条件；可以进入发布评审');
  }

  // 生产准入门禁是独立 opt-in 层：关闭时不计算、不输出、不影响 ok/status/releaseReady。
  let release: ReleaseResult | undefined;
  if (releaseGateConfig.value.enabled) {
    const testsTotal = Number(tests?.total ?? 0);
    const buildGate = typeof build?.gate === 'string' ? build.gate : 'compile';
    const scan = scanFreshness(buildGate, current.scanSources);
    const gateFacts = current.gateFacts;
    const factsValid = Boolean(
      gateFacts &&
        typeof gateFacts.rawTotal === 'number' &&
        gateFacts.rawBySeverity &&
        gateFacts.rawBySource
    );
    const critical = Number(gateFacts?.rawBySeverity?.critical ?? current.bySource.critical ?? 0);
    const high = Number(gateFacts?.rawBySeverity?.high ?? current.bySource.high ?? 0);
    const gateSecrets = Number(gateFacts?.rawBySource?.gitleaks ?? secretCount);
    const trivyMeta = current.scanMeta?.trivy;
    const cveReasons: string[] = [];
    if (!scan.includesTrivy) {
      cveReasons.push('本轮未包含 Trivy 扫描');
    }
    if (!scan.cveEvidenceValid) {
      cveReasons.push('构建未到 package，无法证明 CVE 清零');
    }
    if (!trivyMeta) {
      cveReasons.push('缺少 Trivy 工具与漏洞库事实');
    }
    if (trivyMeta?.usedBuildArtifacts !== true) {
      cveReasons.push('Trivy 未基于构建产物，依赖清单可能不完整');
    }
    if (trivyMeta?.onlyFixed !== false) {
      cveReasons.push('Trivy 仍只统计有修复版本的 CVE，无修复漏洞被隐藏');
    }
    if (trivyMeta?.dbFresh !== true) {
      cveReasons.push('Trivy 漏洞库超过 7 天未更新或缺少下载时间');
    }
    const cveEvidenceValid = cveReasons.length === 0;
    const cveEvidenceDetail = cveReasons.length > 0 ? cveReasons.join('；') : undefined;
    const basis = currentRaw.inputs
      ? {
          finalizedAt: new Date().toISOString(),
          scanAt: current.at,
          buildAt: String(build?.at ?? ''),
          inputs: currentRaw.inputs
        }
      : undefined;
    const evidence: ReleaseEvidence = {
      build: digestEvidence({
        ok: build?.ok === true,
        gate: build?.gate,
        at: build?.at,
        pomHash: build?.pomHash ?? null,
        artifactDigest: build?.artifactDigest ?? null,
        tests: build?.tests ?? null
      }),
      tests: digestEvidence(tests ?? null),
      scan: digestEvidence({
        at: current.at,
        total: current.total,
        bySource: current.bySource,
        sources: current.scanSources ?? 'all',
        facts: gateFacts ?? null,
        trivy: trivyMeta ?? null
      }),
      fixes: digestEvidence(readBatchResults(root))
    };
    release = computeRelease({
      factsValid,
      ...(basis ? { basis } : {}),
      buildOk: Boolean(build?.ok === true),
      buildFresh,
      testState,
      testTotal: testsTotal,
      minTests: releasePolicy.minExecutedTests,
      eligible: completion.eligibleRemaining,
      secrets: gateSecrets,
      critical,
      high,
      awaiting: completion.awaitingAuthorization ?? 0,
      manual: completion.manual,
      unavailableFix: unavailableFix.length,
      acceptedRisk,
      cveEvidenceValid,
      ...(cveEvidenceDetail ? { cveEvidenceDetail } : {}),
      jdkBlocked,
      waivers: releaseGateConfig.value.waivers,
      evidence,
      requireWaiverEvidence: releaseGateConfig.value.schemaVersion === '2'
    });
    release = { ...release, schemaVersion: releaseGateConfig.value.schemaVersion };
    // 台账只记录状态变化；写失败不能改变门禁结论，但要留下可审查痕迹。
    try {
      syncReleaseWaiverLedger(root, releaseGateConfig.value.waivers, release.waiverStates ?? []);
    } catch {
      // 审计写入失败不应把 PASS 变 DENY；报告仍会展示本次 waiverStates。
    }
    // 历史只追加、不覆盖；失败不影响门禁结论，下一次 finalize 仍会尝试写入。
    try {
      appendReleaseGateHistory(root, release);
    } catch {
      // 历史是观测能力，不是放行证据。
    }
  }

  const authEventsFile = path.join(root, '.quality-center', 'authorization-events.jsonl');
  let authorizationAudit: FinalizeResult['authorizationAudit'];
  if (fs.existsSync(authEventsFile)) {
    const events = fs
      .readFileSync(authEventsFile, 'utf8')
      .split(/\r?\n/)
      .filter((line) => line.trim().length > 0)
      .flatMap((line) => {
        try {
          return [JSON.parse(line) as Record<string, unknown>];
        } catch {
          return [];
        }
      });
    const last = events[events.length - 1];
    authorizationAudit = {
      file: '.quality-center/authorization-events.jsonl',
      eventCount: events.length,
      lastEventAt: typeof last?.at === 'string' ? String(last.at) : undefined,
      lastEvent: typeof last?.event === 'string' ? String(last.event) : undefined
    };
  }
  const result: FinalizeResult = {
    ok: readiness.level !== 'blocked',
    status: readiness.level === 'blocked' ? 'blocked' : 'completed',
    runClosed: true,
    releaseReady: readiness.level === 'ready',
    ...(releaseConfigError ? { releaseConfigError } : {}),
    reason: readiness.blockers.length > 0 ? readiness.blockers.join('；') : undefined,
    baseline,
    current,
    delta,
    plan,
    build,
    blocked,
    remaining,
    carryover: sanitizeCarryover(options.carryover),
    counts: {
      fixed,
      eligibleRemaining: completion.eligibleRemaining,
      awaitingAuthorization: completion.awaitingAuthorization,
      blockedPolicy,
      unavailableFix: unavailableFix.length,
      manual: completion.manual,
      acceptedRisk,
      secrets: secretCount,
      retained: completion.retained,
      informational
    },
    batchLedger,
    authorizationAudit,
    ...(authValue
      ? {
          authorization: {
            authorizationId: authValue.authorizationId,
            status: authValue.status,
            runId: authValue.runId ?? undefined,
            terminalPolicy: authValue.terminalPolicy
          }
        }
      : {}),
    ruleFamilies,
    ruleFamilyBacklog,
    completion,
    manualBreakdown,
    scopeCoverage,
    releasePolicy,
    risks,
    readiness,
    verdict: readiness.level === 'ready' ? 'ready' : readiness.level === 'blocked' ? 'blocked' : 'conditional',
    executed: true,
    ledger,
    ...(release ? { release } : {}),
    evidence: [
      '.quality-center/issues.json',
      '.quality-center/scan-baseline.json',
      '.quality-center/scan-digest.json',
      '.quality-center/build-result.json',
      '.quality-center/run-state.json',
      '.quality-center/events.jsonl',
      '.quality-center/mcp-calls.jsonl',
      '.quality-center/fix-result.json',
      '.quality-center/rule-family-decisions.json',
      '.quality-center/retention-decisions.json',
      '.quality-center/ledger.json',
      '.quality-center/release-policy.json',
      ...(releaseGateConfig.value.enabled ? ['.quality-center/release-gate.json', RELEASE_WAIVER_LEDGER] : []),
      ...(authorization.exists ? ['.quality-center/authorization.json', '.quality-center/authorization-events.jsonl'] : []),
      ...(risks.some((item) => item.acceptance.status === 'accepted') ? ['.quality-center/accepted-risks.json', '.quality-center/risk-audit.jsonl'] : []),
      ...(plan ? [`.quality-center/upgrade/${String(plan.planId)}/plan.json`, `.quality-center/upgrade/${String(plan.planId)}/steps.json`] : [])
    ]
  };

  if (risks.some((item) => item.acceptance.status === 'accepted')) {
    writeAcceptedRisks(root, risks);
  }

  const reportFile = path.join(root, '.quality-center', 'final-report.json');
  const markdownFile = path.join(root, '.quality-center', 'final-report.md');
  // 一本账先落盘：面板、正文、下一轮 AI 都读它，避免各自再算一套数字
  try {
    writeLedger(root, ledger);
  } catch {
    // 账本写失败不阻断报告；报告里已内嵌同一份 ledger
  }
  fs.writeFileSync(reportFile, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  fs.writeFileSync(markdownFile, renderMarkdown(result), 'utf8');
  result.reportFile = path.relative(root, reportFile).split(path.sep).join('/');
  result.markdownFile = path.relative(root, markdownFile).split(path.sep).join('/');

  patchRun(
    root,
    { phase: 'finalize', status: result.status === 'blocked' ? 'blocked' : 'done' },
    'final.summary',
    {
      baseline: baseline?.total,
      current: current.total,
      eligibleRemaining,
      readiness: readiness.level,
      planId: plan?.planId,
      state: plan?.state
    }
  );
  if (authorization.exists && isAuthorizationActive(authorization) && authorization.value) {
    try {
      consumeAuthorization(root, authorization.value);
      appendAuthorizationEvent(root, {
        event: 'authorization.consumed',
        authorizationId: authorization.value.authorizationId,
        runId: authorization.value.runId,
        reason: readiness.level,
        eligibleRemaining,
        batchLedger
      });
    } catch {
      // 授权消费失败不阻断报告；下次 next 仍会按 active 处理，人工可 revoke
    }
  }

  return result;
}

function renderMarkdown(result: FinalizeResult): string {
  const conclusion =
    result.status === 'completed'
      ? result.readiness?.level === 'ready'
        ? '本轮收尾完成，且满足发布就绪条件'
        : '本轮收尾完成，但仍有发布前置条件；不是“全部问题已修复”'
      : '本轮收尾被阻塞；不能作为上线依据';
  const lines: string[] = [
    '# 质量中心 · 最终验收',
    '',
    `> 结论：${conclusion}。`,
    `> 收尾状态：${result.status ?? 'unknown'}；发布就绪度：${result.readiness?.level ?? 'unknown'}。`,
    ''
  ];
  if (!result.release && result.releaseConfigError) {
    lines.push(
      '## 生产准入（配置无效）',
      '',
      '> `release-gate.json` 存在但无法解析或版本未知；CLI 会拒绝放行，修复配置后重新 finalize。',
      '',
      `- ${result.releaseConfigError}`
    );
  }
  if (result.release) {
    const releaseLabel: Record<string, string> = {
      PASS: '通过',
      WAIVER: '例外放行',
      DENY: '不通过'
    };
    lines.push(
      `## 生产准入（${releaseLabel[result.release.decision] ?? result.release.decision}）`,
      '',
      '> 该结论只由已启用的 `release-gate.json` 计算；未启用时本节不出现。',
      '',
      '| 检查 | 结果 | 实际 | 阈值 | 说明 |',
      '| --- | --- | --- | --- | --- |'
    );
    const statusLabel: Record<string, string> = { pass: '通过', fail: '失败', waived: '已豁免' };
    for (const check of result.release.checks) {
      lines.push(
        `| ${check.label} | ${statusLabel[check.status] ?? check.status} | ${String(check.actual)} | ${String(
          check.limit ?? '-'
        )} | ${check.detail} |`
      );
    }
    if (result.release.whyNotPass.length > 0) {
      lines.push('', '**为什么不是通过：**');
      for (const item of result.release.whyNotPass) {
        lines.push(`- ${item}`);
      }
    }
    if (result.release.evidence) {
      lines.push(
        '',
        '**证据指纹：**',
        `- 构建 ${evidenceSummary(result.release.evidence.build)} / 测试 ${evidenceSummary(
          result.release.evidence.tests
        )} / 扫描 ${evidenceSummary(result.release.evidence.scan)} / 修复批次 ${evidenceSummary(
          result.release.evidence.fixes
        )}`,
        `- 完整 sha256：\`${result.release.evidence.build}\`、\`${result.release.evidence.tests}\`、\`${result.release.evidence.scan}\`、\`${result.release.evidence.fixes}\``
      );
    }
    if (result.release.waived.length > 0) {
      lines.push('', '**已生效豁免：**');
      for (const waiver of result.release.waived) {
        lines.push(
          `- ${waiver.check}：${waiver.reasonCode}；控制 ${waiver.control}；${waiver.owner} 申请，${waiver.approvedBy} 批准；到期 ${waiver.expiresAt}${
            waiver.evidence ? `；证据 ${evidenceSummary(waiver.evidence)}` : ''
          }`
        );
      }
    }
    lines.push('');
  }
  lines.push('## 修复完成度', '');
  if (result.counts) {
    lines.push(
      '| 分类 | 数量 | 含义 |',
      '| --- | ---: | --- |',
      `| 已消失问题 | ${result.counts.fixed} | 相对基线的消失项，不等于净减少 |`,
      `| 当前可执行项 | ${result.counts.eligibleRemaining} | 授权内还能继续修；必须为 0 才能收尾 |`,
      `| 待授权 | ${result.counts.awaitingAuthorization ?? 0} | 未进授权清单的跨版本/族/DM；写终态报告，不由 AI 扩权 |`,
      `| 策略阻塞 | ${result.counts.blockedPolicy} | 待授权间接依赖 / 跨大版本，需用户决策 |`,
      `| 人工判断 | ${result.counts.manual} | 静态、安全、配置等需人工或分族处理 |`,
      `| 已决定保留 | ${result.counts.retained ?? 0} | 你定的“不再修”，不计入未完成，也不算人工待办 |`,
      `| 已接受风险 | ${result.counts.acceptedRisk} | 已签字接受的高风险变更 |`,
      ''
    );
  }
  if (result.ledger && (result.completion?.retained ?? 0) > 0) {
    const kept = result.ledger.families.filter((row) => row.retained > 0);
    lines.push('', '## 已决定保留（不计入未完成）', '');
    lines.push('> 这一部分不是遗漏：是你定过“不再改”的项。报告只记账，不再要求 AI 重做；撤销入口在「去设置 · 已决定保留」。');
    lines.push('');
    lines.push('| 规则族 | 保留数 | 依据 | 定案时间 |', '| --- | ---: | --- | --- |');
    for (const row of kept) {
      lines.push(
        `| ${row.label} | ${row.retained} | ${row.retainedReason ?? '已决定保留'} | ${(row.retainedAt ?? '').slice(0, 10) || '—'} |`
      );
    }
    lines.push('');
  }
  if (result.completion) {
    lines.push('## 可执行项账本', '');
    lines.push(
      `- 可执行：${result.completion.eligibleRemaining}；待授权：${result.completion.awaitingAuthorization ?? 0}；不可用修复版本：${result.counts?.unavailableFix ?? 0}；人工：${result.completion.manual}；阻断：${result.completion.blocked}`
    );
    if (result.batchLedger) {
      lines.push(
        `- 批次五态：排队 ${result.batchLedger.queued}；执行中 ${result.batchLedger.running}；待验证 ${result.batchLedger.verificationPending}；待重建计划 ${result.batchLedger.needsReplan}；失败批 ${result.batchLedger.failedBatch}`
      );
    }
    if (result.authorizationAudit) {
      lines.push(
        `- 授权审计：${result.authorizationAudit.eventCount} 条事件，最后一条 ${result.authorizationAudit.lastEvent ?? '未知'} @ ${result.authorizationAudit.lastEventAt ?? '未知'}`
      );
    }
    if (result.completion.items.length > 0) {
      lines.push('', '| 类型 | 对象 | 数量 | 状态 | 原因 |', '| --- | --- | ---: | --- | --- |');
      for (const item of result.completion.items) {
        lines.push(`| ${item.kind} | ${item.id} | ${item.count} | ${item.status} | ${item.reason} |`);
      }
    }
    lines.push('');
  }
  if (result.scopeCoverage && result.scopeCoverage.length > 0) {
    lines.push('## 授权范围覆盖', '');
    lines.push(
      '| 范围 | 授权级别 | 授权族 | 已进阶段 | 可执行未完成 | 待授权 | 人工 | 未处理 | 状态 |',
      '| --- | --- | --- | --- | ---: | ---: | ---: | ---: | --- |'
    );
    const levelLabel: Record<string, string> = {
      full: '完整',
      partial: '部分',
      'scope-only': '仅范围',
      none: '未授权'
    };
    const statusLabel: Record<string, string> = {
      covered: '已覆盖',
      'not-run': '未进入阶段',
      'in-progress': '执行中',
      'awaiting-authorization': '待授权',
      manual: '人工/未完成',
      blocked: '阻断'
    };
    for (const scope of result.scopeCoverage) {
      lines.push(
        `| ${scope.label} | ${levelLabel[scope.authorizationLevel] ?? scope.authorizationLevel} | ${
          scope.scope === 'static' && scope.totalFamilies !== undefined
            ? `${scope.authorizedFamilies ?? 0}/${scope.totalFamilies}`
            : '-'
        } | ${scope.phaseEntered ? '是' : '否'} | ${scope.executableOpen} | ${scope.awaitingCount} | ${
          scope.manualCount
        } | ${scope.openCount} | ${statusLabel[scope.status] ?? scope.status} |`
      );
    }
    lines.push('');
  }
  lines.push('## 本次修复结果', '');  if (!result.baseline) {
    lines.push('> 没有基线快照：本轮无法给出修复前/后对比，只能给当前计数。');
  } else {
    lines.push(`- 基线：${result.baseline.total} 条（${result.baseline.at}）`);
    const effective = result.current?.effectiveTotal;
    const informational = result.current?.informational ?? 0;
    lines.push(
      `- 当前：${result.current?.total ?? 0} 条（${result.current?.at ?? ''}）` +
        (informational > 0 ? `；有效 ${effective ?? 0} 条，信息项 ${informational} 条` : '')
  );
    if (result.delta) {
      lines.push(`- 变化：${result.delta.totalChange >= 0 ? '+' : ''}${result.delta.totalChange}（新增 ${result.delta.added} / 消失 ${result.delta.removed}）`);
      if (result.delta.newlyVisible.length > 0) {
        lines.push(`- 首次可见（不是回归）：${result.delta.newlyVisible.join(', ')}`);
      }
    }
  }
  if (result.delta) {
    lines.push('', '| 来源 | 基线 | 当前 | 变化 |', '| --- | --- | --- | --- |');
    for (const [source, item] of Object.entries(result.delta.bySource)) {
      lines.push(`| ${source} | ${item.before} | ${item.after} | ${item.change >= 0 ? '+' : ''}${item.change} |`);
    }
  }
  if (result.plan) {
    lines.push('', '## 升级计划', '', `- 计划：${String(result.plan.planId)}（${String(result.plan.state)}）`);
    lines.push(`- 落盘：${String(result.plan.applied)}/${String(result.plan.total)}，下一组 ${String(result.plan.nextLabel ?? '无')}`);
    const groups = result.plan.groups as { label: string; total: number; applied: number }[] | undefined;
    if (groups && groups.length > 0) {
      lines.push('', '分组进度：');
      for (const group of groups) {
        lines.push(`- ${group.label}：${group.applied}/${group.total} 已落盘`);
      }
    }
  }
  if (result.ruleFamilies && result.ruleFamilies.length > 0) {
    lines.push('', '## 静态规则族（影子模式）', '');
    lines.push('> 第一轮只分类和 dry-run，不自动写；连续 2 个 run 分类准确率达标后才允许 batch-auto 族自动改。');
    lines.push('');
    lines.push('| 规则族 | 数量 | 处理方式 | 用户决定 | 为什么 |', '| --- | ---: | --- | --- | --- |');
    for (const family of result.ruleFamilies) {
      const actionLabel: Record<string, string> = {
        informational: '信息项',
        'batch-auto': '可批量 auto',
        'batch-confirm': '批量出 diff 后确认',
        'group-auto-manual': '分组，部分自动',
        manual: '人工判断',
        backlog: 'backlog'
      };
      lines.push(
        `| ${family.label}（${family.id}） | ${family.count} | ${actionLabel[family.action] ?? family.action} | ${family.decision?.status ?? '未决定'} | ${family.reason} |`
      );
    }
    if (result.ruleFamilyBacklog && result.ruleFamilyBacklog.length > 0) {
      const backlogCount = result.ruleFamilyBacklog.reduce((sum, item) => sum + item.count, 0);
      lines.push('', `- 规则表外 backlog：${backlogCount} 项，按来源/规则单列，不硬塞进已知族。`);
    }
    lines.push('');
  }
  if (result.risks && result.risks.length > 0) {
    lines.push('', '## 高风险变更与风险接受', '');
    lines.push('> P0 未接受不得上线；P1/P2 接受也必须留下缓解、回滚和验证。');
    lines.push('');
    for (const risk of result.risks) {
      const statusLabel =
        risk.acceptance.status === 'accepted'
          ? '已接受'
          : risk.acceptance.status === 'rejected'
            ? '已拒绝'
            : '待接受';
      lines.push(`### ${risk.level} · ${risk.title}（${risk.riskId}，${statusLabel}）`, '');
      lines.push(`- 实际改动：${risk.change}`);
      if (risk.impact.length > 0) {
        lines.push(`- 影响面：${risk.impact.join('；')}`);
      }
      if (risk.evidence.length > 0) {
        lines.push(`- 证据：${risk.evidence.join('；')}`);
      }
      lines.push(`- 不处理的失败表现：${risk.failureMode}`);
      if (risk.options.length > 0) {
        lines.push('- 可选方案：');
        for (const option of risk.options) {
          lines.push(`  - ${option}`);
        }
      }
      if (risk.recommended) {
        lines.push(`- 推荐：${risk.recommended}`);
      }
      if (risk.rollback) {
        lines.push(`- 回滚边界：${risk.rollback}`);
      }
      if (risk.verification.length > 0) {
        lines.push(`- 验证：${risk.verification.join('；')}`);
      }
      if (risk.acceptance.status === 'accepted') {
        lines.push(
          `- 接受记录：${risk.acceptance.acceptedBy ?? '?'} / ${risk.acceptance.acceptedAt ?? '?'}` +
            `${risk.acceptance.expiresAt ? ` / 到期 ${risk.acceptance.expiresAt}` : ''}`
        );
        if (risk.acceptance.mitigation) {
          lines.push(`- 缓解措施：${risk.acceptance.mitigation}`);
        }
        if (risk.acceptance.verification) {
          lines.push(`- 接受后验证：${risk.acceptance.verification}`);
        }
      } else {
        lines.push('- 接受记录：未签字；默认不执行该改动，保持现状。');
      }
      lines.push('');
    }
  }
  if (result.readiness) {
    lines.push('', '## 发布就绪度', '');
    const label =
      result.readiness.level === 'ready' ? '绿 · ready' : result.readiness.level === 'conditional' ? '黄 · conditional' : '红 · blocked';
    lines.push(`- 结论：${label}`);
    lines.push(`- 阻断项：${result.readiness.blockers.length > 0 ? result.readiness.blockers.join('；') : '无'}`);
    lines.push(`- 条件项：${result.readiness.conditions.length > 0 ? result.readiness.conditions.join('；') : '无'}`);
    if (result.readiness.nextActions.length > 0) {
      lines.push('- 待处置：');
      for (const action of result.readiness.nextActions) {
        lines.push(`  - ${action}`);
      }
    }
  }
  if (result.carryover && result.carryover.length > 0) {
    const kindLabel: Record<CarryoverKind, string> = {
      failed: '失败未落盘',
      quarantined: '已隔离（禁止原样重试）',
      unfinished: '未完成',
      manual: '待人工决策'
    };
    lines.push('', '## 中途失败与待处置', '');
    lines.push('> 由 AI 在收尾时登记；下一轮启动会先复盘这里，不依赖聊天记录。', '');
    for (const kind of CARRYOVER_KINDS) {
      const items = result.carryover.filter((item) => item.kind === kind);
      if (items.length === 0) {
        continue;
      }
      lines.push(`### ${kindLabel[kind]}（${items.length} 项）`, '');
      for (const item of items) {
        lines.push(`- \`${item.target}\`：${item.reason}${item.action ? `；处置：${item.action}` : ''}${item.evidence ? `（证据：${item.evidence}）` : ''}`);
      }
      lines.push('');
    }
  }
  if (result.remaining) {
    const remaining = result.remaining;
    lines.push('', '## 剩余项', '');
    if (remaining.policyDenied.length > 0) {
      lines.push('### 待授权间接依赖（' + remaining.policyDenied.length + ' 项）', '');
      lines.push('> 由其他依赖带入，需要写 dependencyManagement 锁版本；当前策略未授权，AI 默认不写。');
      lines.push('> 授权方式：面板「授权覆盖」按项勾选，写入 upgrade-policy.json 后重新生成计划；不直接改 pom。');
      lines.push('', '| 包 | 当前版本 | 修复版本 | CVE | 原因 |', '| --- | --- | --- | --- | --- |');
      for (const item of remaining.policyDenied) {
        lines.push(
          '| ' + item.packageName + ' | ' + (item.installedVersion ?? '?') + ' | ' +
          (item.fixedVersion ?? '?') + ' | ' + (item.cveCount ?? 0) + ' | ' + (item.reason ?? '') + ' |'
        );
      }
      lines.push('');
    }
    if (remaining.crossLine.length > 0) {
      lines.push('### 跨大版本（' + remaining.crossLine.length + ' 项）', '');
      lines.push('> 会改变 API、驱动协议或依赖基线；默认不写，确认兼容性后才允许 --allow-cross-line。');
      lines.push('', '| 包 | 当前版本 | 目标版本 | CVE |', '| --- | --- | --- | --- |');
      for (const item of remaining.crossLine) {
        lines.push(
          '| ' + item.packageName + ' | ' + (item.from ?? '?') + ' | ' + item.to + ' | ' + (item.cveCount ?? 0) + ' |'
        );
      }
      lines.push('');
    }
    if (remaining.reportOnly.length > 0) {
      let reportOnlyTotal = 0;
      for (const item of remaining.reportOnly) {
        reportOnlyTotal += item.count;
      }
      lines.push('### 只报告、需人工判断（' + reportOnlyTotal + ' 项，其中真正要人看的见下表）', '');
      lines.push('| 来源 | 数量 | 为什么没自动改 |', '| --- | --- | --- |');
      for (const item of remaining.reportOnly) {
        lines.push('| ' + item.label + ' | ' + item.count + ' | ' + item.reason + ' |');
      }
      lines.push('');
    }
    if (result.manualBreakdown && result.manualBreakdown.length > 0) {
      lines.push('### 人工判断项构成（' + result.completion?.manual + ' 项 = 下列各类之和）', '');
      lines.push('| 类别 | 数量 | 为什么人工 | 具体规则 |', '| --- | --- | --- | --- |');
      for (const item of result.manualBreakdown) {
        const rules = (item.rules ?? []).slice(0, 5).map((rule) => '`' + rule.rule + '` ' + rule.count).join('，');
        lines.push('| ' + item.label + ' | ' + item.count + ' | ' + item.why + ' | ' + (rules || '—') + ' |');
      }
      lines.push('');
    }
    if (Number(remaining.informational ?? 0) > 0) {
      lines.push(
        '### 信息项（' + Number(remaining.informational) + ' 条，不进入待修分母）',
        '',
        '- `SPRING_ENDPOINT` 是 Spring 端点识别标记，不是缺陷；SpotBugs 原始计数与有效计数已在上面分开显示。',
        ''
      );
    }
  }
  const secretTotal = Number(result.counts?.secrets ?? result.remaining?.secrets ?? 0);
  if (secretTotal > 0) {
    lines.push('### 密钥（' + secretTotal + ' 处）', '', '- 不读取、不打印原值；先轮换并清理历史，再改配置引用。', '');
  }
  if (result.build) {
    const tests = result.build.tests as
      | { state?: string; total?: number; failures?: number; errors?: number; skipped?: number }
      | undefined;
    const testState = tests?.state ?? 'unknown';
    const testDetail = testState === 'executed'
      ? `（${tests?.total ?? 0} 个，失败 ${tests?.failures ?? 0}，错误 ${tests?.errors ?? 0}，跳过 ${tests?.skipped ?? 0}）`
      : testState === 'skipped' ? '（构建成功不代表测试通过）' : '';
    lines.push('', '## 构建与测试', '', `- 构建结果：${result.build.ok === true ? '成功' : '失败'}`);
    lines.push(`- 发布含义：构建${result.build.ok === true ? '成功' : '失败'}不等于发布就绪，必须同时看上面的阻断/条件项。`);
    lines.push(`- 测试：${testState}${testDetail}`);
    if (result.build.gate) {
      lines.push(`- 门禁：${String(result.build.gate)}`);
    }
    if (result.build.seconds !== undefined) {
      lines.push(`- 耗时：${String(result.build.seconds)} 秒`);
    }
    lines.push(`- pom drift：${result.build.drift === true ? '是（结果不可验收）' : '否'}`);
  }
  if (result.blocked && result.blocked.length > 0) {
    lines.push('', '## 阻塞', '', ...result.blocked.map((item) => `- ${item}`));
  }
  lines.push('', '## 证据', '', ...(result.evidence ?? []).map((item) => `- ${item}`));
  return `${lines.join('\n')}\n`;
}
