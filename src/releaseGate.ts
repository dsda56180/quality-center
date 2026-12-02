import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import type { ScanInputs } from './model';

/** 生产准入是项目级 opt-in 门禁：默认关闭；关闭时 finalize 不生成 release 字段。 */
export const RELEASE_GATE_FILE = path.join('.quality-center', 'release-gate.json');
export const RELEASE_WAIVER_LEDGER = path.join('.quality-center', 'release-waiver-ledger.jsonl');

export const RELEASE_WAIVER_REASONS = [
  'PLATFORM_BLOCKED',
  'NO_FIX_AVAILABLE',
  'REPO_UNAVAILABLE',
  'OPERATIONAL_WINDOW',
  'FALSE_POSITIVE',
  'TEST_ONLY',
  'REVOKED'
] as const;

export const RELEASE_WAIVER_CONTROLS = [
  'FEATURE_DISABLED',
  'NETWORK_ISOLATION',
  'WAF_RULE',
  'LEAST_PRIVILEGE',
  'RUNTIME_MONITOR',
  'BACKPORT_PATCH',
  'DEPENDENCY_EXCLUSION'
] as const;

export type ReleaseDecision = 'PASS' | 'WAIVER' | 'DENY';

export interface ReleaseEvidence {
  /** build-result.json 的稳定摘要 */
  build: string;
  /** 测试摘要 */
  tests: string;
  /** 扫描摘要与扫描来源 */
  scan: string;
  /** 修复批次历史摘要 */
  fixes: string;
}

export interface ReleaseWaiver {
  check: string;
  /** 同一风险可覆盖的重叠检查（如 high + jdk-blocked）；硬检查永远不会被覆盖。 */
  covers?: string[];
  maxCount: number;
  reasonCode: string;
  control: string;
  owner: string;
  approvedBy: string;
  expiresAt: string;
  /** v2 起绑定本次构建/测试/扫描/修复证据；证据变化后原豁免自动失效。 */
  evidence?: ReleaseEvidence;
}

export interface ReleaseGateConfig {
  schemaVersion: '1' | '2';
  enabled: boolean;
  waivers: ReleaseWaiver[];
  updatedAt?: string;
  updatedBy?: string;
}

export interface ReleaseCheck {
  id: string;
  label: string;
  status: 'pass' | 'fail' | 'waived';
  actual: number | boolean | string;
  limit?: number | string;
  detail: string;
  waivable: boolean;
}

export interface AppliedReleaseWaiver {
  check: string;
  reasonCode: string;
  control: string;
  owner: string;
  approvedBy: string;
  expiresAt: string;
  maxCount: number;
  evidence?: ReleaseEvidence;
}

export interface ReleaseWaiverState {
  id: string;
  check: string;
  status: 'applied' | 'invalid' | 'unused';
  reason?: string;
}

export interface ReleaseBasis {
  finalizedAt: string;
  scanAt: string;
  buildAt: string;
  /** 扫描时登记的 pom/git 指纹；旧结果缺失时 CLI 必须拒绝当作当前结论 */
  inputs?: ScanInputs;
}

export interface ReleaseResult {
  decision: ReleaseDecision;
  checks: ReleaseCheck[];
  whyNotPass: string[];
  waived: AppliedReleaseWaiver[];
  /** 本次生产准入使用的四类证据指纹，供豁免绑定与审计复现。 */
  evidence?: ReleaseEvidence;
  /** 当前配置里每一条豁免的判定状态，用于豁免台账。 */
  waiverStates?: ReleaseWaiverState[];
  /** 该次结论使用的配置版本；v1 是兼容旧配置的明确提示。 */
  schemaVersion?: '1' | '2';
  /** 结论绑定的事实基线；CLI 用它与当前工作区比对，避免旧报告继续 PASS */
  basis?: ReleaseBasis;
}

export interface ReleaseGateInput {
  /** 扫描事实是否来自未静音/未基线化的原始计数；旧结果不满足 */
  factsValid: boolean;
  /** 结论绑定的事实基线；CLI 用它与当前工作区比对 */
  basis?: ReleaseBasis;
  buildOk: boolean;
  /** 构建是否晚于最后一次源码/依赖变更；没有构建时按 false。 */
  buildFresh: boolean;
  testState: string;
  testTotal: number;
  minTests: number;
  eligible: number;
  secrets: number;
  critical: number;
  high: number;
  awaiting: number;
  manual: number;
  unavailableFix: number;
  acceptedRisk: number;
  /** Trivy 证据是否覆盖当前构建；扫描未包含 trivy 或构建仅 compile 时为 false。 */
  cveEvidenceValid: boolean;
  cveEvidenceDetail?: string;
  /** 因目标版本要求更高 JDK 而无法落盘的独立分类。 */
  jdkBlocked: number;
  waivers: ReleaseWaiver[];
  /** 当前证据指纹；v2 豁免必须与之逐项一致。 */
  evidence?: ReleaseEvidence;
  /** schemaVersion=2 时要求每条豁免都带 evidence。 */
  requireWaiverEvidence?: boolean;
}

function defaultConfig(): ReleaseGateConfig {
  return { schemaVersion: '2', enabled: false, waivers: [] };
}

function text(value: unknown, max = 256): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function count(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : 0;
}

function sanitizeEvidence(raw: unknown): ReleaseEvidence | undefined {
  if (!raw || typeof raw !== 'object') {
    return undefined;
  }
  const item = raw as Record<string, unknown>;
  const build = text(item.build, 128);
  const tests = text(item.tests, 128);
  const scan = text(item.scan, 128);
  const fixes = text(item.fixes, 128);
  if (!build || !tests || !scan || !fixes) {
    return undefined;
  }
  return { build, tests, scan, fixes };
}

function sanitizeWaiver(raw: unknown): ReleaseWaiver | undefined {
  if (!raw || typeof raw !== 'object') {
    return undefined;
  }
  const item = raw as Record<string, unknown>;
  const check = text(item.check, 64);
  if (!check) {
    return undefined;
  }
  const covers = Array.isArray(item.covers)
    ? Array.from(
        new Set(
          item.covers
            .filter((value): value is string => typeof value === 'string')
            .map((value) => value.trim().slice(0, 64))
            .filter((value) => Boolean(value) && value !== check)
        )
      )
    : [];
  return {
    check,
    ...(covers.length > 0 ? { covers } : {}),
    maxCount: count(item.maxCount),
    reasonCode: text(item.reasonCode, 64),
    control: text(item.control, 64),
    owner: text(item.owner, 128),
    approvedBy: text(item.approvedBy, 128),
    expiresAt: text(item.expiresAt, 64),
    ...(sanitizeEvidence(item.evidence) ? { evidence: sanitizeEvidence(item.evidence) } : {})
  };
}

export function readReleaseGateConfig(root: string): {
  exists: boolean;
  value: ReleaseGateConfig;
  errors: string[];
} {
  const file = path.join(root, RELEASE_GATE_FILE);
  if (!fs.existsSync(file)) {
    return { exists: false, value: defaultConfig(), errors: [] };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    const errors: string[] = [];
    if (raw.schemaVersion !== undefined && raw.schemaVersion !== '1' && raw.schemaVersion !== '2') {
      errors.push('schemaVersion 不是 1 或 2，按关闭处理');
    }
    const enabled = raw.enabled === true;
    const waivers = Array.isArray(raw.waivers)
      ? raw.waivers.map(sanitizeWaiver).filter((item): item is ReleaseWaiver => Boolean(item))
      : [];
    return {
      exists: true,
      value: {
        schemaVersion: raw.schemaVersion === '1' ? '1' : '2',
        enabled: errors.length > 0 ? false : enabled,
        waivers,
        updatedAt: text(raw.updatedAt, 64) || undefined,
        updatedBy: text(raw.updatedBy, 128) || undefined
      },
      errors
    };
  } catch (error) {
    return {
      exists: true,
      value: defaultConfig(),
      errors: [`release-gate.json 无法解析：${error instanceof Error ? error.message : String(error)}`]
    };
  }
}

export function writeReleaseGateConfig(root: string, value: ReleaseGateConfig): void {
  const file = path.join(root, RELEASE_GATE_FILE);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    `${JSON.stringify(
      {
        schemaVersion: value.schemaVersion,
        enabled: value.enabled,
        waivers: value.waivers,
        updatedAt: new Date().toISOString(),
        updatedBy: value.updatedBy ?? 'human'
      },
      null,
      2
    )}\n`,
    'utf8'
  );
}

export function setReleaseGateEnabled(root: string, enabled: boolean, updatedBy = 'human'): ReleaseGateConfig {
  const current = readReleaseGateConfig(root).value;
  const next: ReleaseGateConfig = {
    ...current,
    enabled,
    updatedBy
  };
  writeReleaseGateConfig(root, next);
  return next;
}

function waiverId(waiver: ReleaseWaiver): string {
  return crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        check: waiver.check,
        ...(waiver.covers && waiver.covers.length > 0 ? { covers: waiver.covers } : {}),
        maxCount: waiver.maxCount,
        reasonCode: waiver.reasonCode,
        control: waiver.control,
        owner: waiver.owner,
        approvedBy: waiver.approvedBy,
        expiresAt: waiver.expiresAt,
        evidence: waiver.evidence ?? null
      })
    )
    .digest('hex');
}

/** 主 check + covers，去重并保持主 check 在第一位。 */
export function releaseWaiverChecks(waiver: ReleaseWaiver): string[] {
  const covers = Array.isArray(waiver.covers) ? waiver.covers : [];
  return Array.from(new Set([waiver.check, ...covers].filter(Boolean)));
}

/**
 * 单 check 的历史 ID 保持不变；covers 的附加 check 用派生 ID，
 * 这样已有台账不会因为升级 covers 而全部重写 granted/revoked。
 */
export function releaseWaiverStateId(waiver: ReleaseWaiver, check: string): string {
  if (check === waiver.check) {
    return waiverId(waiver);
  }
  return crypto
    .createHash('sha256')
    .update(`${waiverId(waiver)}|cover|${check}`)
    .digest('hex');
}

function evidenceMismatch(actual: ReleaseEvidence | undefined, expected: ReleaseEvidence): string | undefined {
  if (!actual) {
    return '当前 finalize 没有证据指纹';
  }
  for (const key of ['build', 'tests', 'scan', 'fixes'] as const) {
    if (actual[key] !== expected[key]) {
      return `${key} 证据不匹配`;
    }
  }
  return undefined;
}

function waiverInvalidReason(
  waiver: ReleaseWaiver,
  actual: number,
  nowMs: number,
  currentEvidence: ReleaseEvidence | undefined,
  requireEvidence: boolean
): string | undefined {
  if (!waiver.check) {
    return '缺少 check';
  }
  if (waiver.maxCount < actual) {
    return `maxCount ${waiver.maxCount} 小于实际 ${actual}`;
  }
  if (!(RELEASE_WAIVER_REASONS as readonly string[]).includes(waiver.reasonCode)) {
    return `reasonCode ${waiver.reasonCode || '(空)'} 不合法`;
  }
  if (!(RELEASE_WAIVER_CONTROLS as readonly string[]).includes(waiver.control)) {
    return `control ${waiver.control || '(空)'} 不合法`;
  }
  if (!waiver.owner || !waiver.approvedBy) {
    return 'owner 与 approvedBy 必填';
  }
  if (waiver.owner === waiver.approvedBy) {
    return 'owner 与 approvedBy 必须是不同的人';
  }
  const expires = Date.parse(waiver.expiresAt);
  if (!Number.isFinite(expires) || expires <= nowMs) {
    return `expiresAt ${waiver.expiresAt || '(空)'} 已过期或不可解析`;
  }
  if (waiver.evidence) {
    const mismatch = evidenceMismatch(currentEvidence, waiver.evidence);
    if (mismatch) {
      return `豁免绑定的证据已变化：${mismatch}`;
    }
  } else if (requireEvidence) {
    return 'schemaVersion=2 的豁免必须带 evidence 指纹';
  }
  return undefined;
}

/**
 * 只计算生产准入，不改变 readiness/run 门禁。
 * 默认由 finalize 根据 release-gate.json 决定是否调用。
 */
export function computeRelease(input: ReleaseGateInput, now: Date = new Date()): ReleaseResult {
  const nowMs = now.getTime();
  const checks: ReleaseCheck[] = [];
  const whyNotPass: string[] = [];
  const waived: AppliedReleaseWaiver[] = [];
  const waiverStates: ReleaseWaiverState[] = input.waivers.flatMap((waiver) =>
    releaseWaiverChecks(waiver).map((check) => ({
      id: releaseWaiverStateId(waiver, check),
      check,
      status: 'unused' as const
    }))
  );

  const add = (check: Omit<ReleaseCheck, 'status'> & { pass: boolean }): void => {
    const { pass, ...rest } = check;
    checks.push({ ...rest, status: pass ? 'pass' : 'fail' });
    if (!pass) {
      whyNotPass.push(`${rest.label}：${rest.detail}`);
    }
  };

  add({
    id: 'facts',
    label: '计数事实源',
    actual: input.factsValid,
    limit: '未静音、未基线化的扫描原始计数',
    detail: input.factsValid
      ? 'critical/high/密钥来自未过滤的扫描原始事实'
      : '缺少 gateFacts：当前计数可能经过静音、基线或聚合，不能作为生产准入结论',
    waivable: false,
    pass: input.factsValid
  });
  add({
    id: 'build',
    label: '构建',
    actual: input.buildOk,
    limit: '必须通过',
    detail: input.buildOk ? '构建通过' : '构建未通过或缺少 build-result.json',
    waivable: false,
    pass: input.buildOk
  });
  add({
    id: 'build-fresh',
    label: '构建新鲜度',
    actual: input.buildFresh,
    limit: '晚于最后一次源码/依赖变更',
    detail: input.buildFresh ? '构建晚于最后一次源码/依赖变更' : '构建早于最后一次源码/依赖变更，不能作为准入证据',
    waivable: false,
    pass: input.buildFresh
  });
  add({
    id: 'tests',
    label: '测试',
    actual: `${input.testState}/${input.testTotal}`,
    limit: input.minTests,
    detail:
      input.testState === 'executed'
        ? `已执行 ${input.testTotal} 个用例，要求至少 ${input.minTests}`
        : `测试状态为 ${input.testState}，要求实际执行且至少 ${input.minTests} 个用例`,
    waivable: false,
    pass: input.testState === 'executed' && input.testTotal >= input.minTests
  });
  add({
    id: 'eligible',
    label: '可执行未完成',
    actual: input.eligible,
    limit: 0,
    detail: `授权内仍有 ${input.eligible} 项可执行未完成`,
    waivable: false,
    pass: input.eligible === 0
  });
  add({
    id: 'secrets',
    label: '密钥',
    actual: input.secrets,
    limit: 0,
    detail: `仍有 ${input.secrets} 处密钥未清零`,
    waivable: false,
    pass: input.secrets === 0
  });
  add({
    id: 'critical',
    label: 'Critical 漏洞',
    actual: input.critical,
    limit: 0,
    detail: `仍有 ${input.critical} 个 critical 问题`,
    waivable: false,
    pass: input.critical === 0
  });
  add({
    id: 'cve-fresh',
    label: 'CVE 证据新鲜度',
    actual: input.cveEvidenceValid,
    limit: '全量 CVE + 构建产物 + 7 天内漏洞库',
    detail: input.cveEvidenceValid
      ? input.cveEvidenceDetail ?? 'Trivy 覆盖当前构建产物，漏洞库在 7 天内更新，可作为 CVE 验收证据'
      : input.cveEvidenceDetail ??
        'Trivy 证据不足：必须扫描构建产物、关闭 onlyFixed、漏洞库 7 天内更新，且构建至少到 package',
    waivable: false,
    pass: input.cveEvidenceValid
  });

  const addWaivable = (
    id: string,
    label: string,
    actual: number,
    detail: string
  ): void => {
    if (actual === 0) {
      checks.push({ id, label, status: 'pass', actual, limit: 0, detail, waivable: true });
      return;
    }
    const matching = input.waivers.filter((waiver) => releaseWaiverChecks(waiver).includes(id));
    if (matching.length === 0) {
      checks.push({ id, label, status: 'fail', actual, limit: 0, detail, waivable: true });
      whyNotPass.push(`${label}：${detail}；没有找到对应豁免`);
      return;
    }
    const checked = matching.map((waiver) => ({
      waiver,
      stateId: releaseWaiverStateId(waiver, id),
      reason: waiverInvalidReason(
        waiver,
        actual,
        nowMs,
        input.evidence,
        input.requireWaiverEvidence === true
      )
    }));
    const invalid = checked.find((item) => item.reason !== undefined);
    if (invalid) {
      for (const item of checked) {
        const state = waiverStates.find((stateItem) => stateItem.id === item.stateId);
        if (state) {
          state.status = 'invalid';
          state.reason = item.reason;
        }
      }
      checks.push({ id, label, status: 'fail', actual, limit: 0, detail, waivable: true });
      whyNotPass.push(`${label}：${detail}；豁免无效：${invalid.reason}`);
      return;
    }
    const chosen = checked
      .slice()
      .sort((a, b) => b.waiver.maxCount - a.waiver.maxCount)[0];
    const chosenState = waiverStates.find((stateItem) => stateItem.id === chosen.stateId);
    if (chosenState) {
      chosenState.status = 'applied';
    }
    checks.push({ id, label, status: 'waived', actual, limit: 0, detail, waivable: true });
    waived.push({
      check: id,
      reasonCode: chosen.waiver.reasonCode,
      control: chosen.waiver.control,
      owner: chosen.waiver.owner,
      approvedBy: chosen.waiver.approvedBy,
      expiresAt: chosen.waiver.expiresAt,
      maxCount: chosen.waiver.maxCount,
      ...(chosen.waiver.evidence ? { evidence: chosen.waiver.evidence } : {})
    });
  };

  addWaivable('high', 'High 漏洞', input.high, `仍有 ${input.high} 个 high 问题`);
  addWaivable(
    'awaiting',
    '待授权',
    input.awaiting,
    `仍有 ${input.awaiting} 项等待授权`
  );
  addWaivable('manual', '人工判断', input.manual, `仍有 ${input.manual} 项人工判断`);
  addWaivable(
    'unavailable-fix',
    '不可用修复版本',
    input.unavailableFix,
    `仍有 ${input.unavailableFix} 个漏洞修复版本不可解析`
  );
  addWaivable(
    'accepted-risk',
    '已接受风险',
    input.acceptedRisk,
    `仍有 ${input.acceptedRisk} 个已接受风险`
  );
  addWaivable(
    'jdk-blocked',
    'JDK 阻断',
    input.jdkBlocked,
    `仍有 ${input.jdkBlocked} 个候选需要更高 JDK 才能落盘`
  );

  const failed = checks.filter((check) => check.status === 'fail');
  const decision: ReleaseDecision =
    failed.length === 0 ? (waived.length > 0 ? 'WAIVER' : 'PASS') : 'DENY';
  return {
    decision,
    checks,
    whyNotPass,
    waived,
    ...(input.evidence ? { evidence: input.evidence } : {}),
    ...(input.basis ? { basis: input.basis } : {}),
    waiverStates
  };
}

export interface ReleaseWaiverLedgerEvent {
  at: string;
  event: 'granted' | 'invalid' | 'invalidated' | 'revoked';
  waiverId: string;
  check: string;
  reasonCode: string;
  control: string;
  owner: string;
  approvedBy: string;
  expiresAt: string;
  reason?: string;
  evidence?: ReleaseEvidence;
}

function readLastWaiverStatuses(
  root: string
): Map<string, { last: string; granted: boolean; details?: Partial<ReleaseWaiverLedgerEvent> }> {
  const file = path.join(root, RELEASE_WAIVER_LEDGER);
  const statuses = new Map<string, { last: string; granted: boolean; details?: Partial<ReleaseWaiverLedgerEvent> }>();
  if (!fs.existsSync(file)) {
    return statuses;
  }
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (!line.trim()) {
      continue;
    }
    try {
      const event = JSON.parse(line) as Partial<ReleaseWaiverLedgerEvent>;
      if (event.waiverId && event.event) {
        const id = String(event.waiverId);
        const current = statuses.get(id);
        statuses.set(id, {
          last: String(event.event),
          granted: current?.granted === true || event.event === 'granted',
          details: event
        });
      }
    } catch {
      // 坏行不影响后续审计
    }
  }
  return statuses;
}

/**
 * 只追加状态变化，不重复写同一状态。
 * - 首次有效并生效：granted
 * - 已生效后证据/到期/计数失效：invalidated
 * - 已生效后从配置移除：revoked
 */
export function syncReleaseWaiverLedger(
  root: string,
  waivers: ReleaseWaiver[],
  states: ReleaseWaiverState[],
  now: Date = new Date()
): ReleaseWaiverLedgerEvent[] {
  const last = readLastWaiverStatuses(root);
  const activeIds = new Set(states.map((state) => state.id));
  const events: ReleaseWaiverLedgerEvent[] = [];
  const byId = new Map<string, { waiver: ReleaseWaiver; check: string }>();
  for (const waiver of waivers) {
    for (const check of releaseWaiverChecks(waiver)) {
      byId.set(releaseWaiverStateId(waiver, check), { waiver, check });
    }
  }

  for (const state of states) {
    const previous = last.get(state.id)?.last;
    const bound = byId.get(state.id);
    if (!bound) {
      continue;
    }
    const { waiver } = bound;
    const check = state.check || bound.check;
    if (state.status === 'invalid' && previous !== 'invalid' && previous !== 'invalidated') {
      events.push({
        at: now.toISOString(),
        event: previous === 'granted' ? 'invalidated' : 'invalid',
        waiverId: state.id,
        check,
        reasonCode: waiver.reasonCode,
        control: waiver.control,
        owner: waiver.owner,
        approvedBy: waiver.approvedBy,
        expiresAt: waiver.expiresAt,
        reason: state.reason,
        ...(waiver.evidence ? { evidence: waiver.evidence } : {})
      });
    }
    if (state.status === 'applied' && previous !== 'granted') {
      events.push({
        at: now.toISOString(),
        event: 'granted',
        waiverId: state.id,
        check,
        reasonCode: waiver.reasonCode,
        control: waiver.control,
        owner: waiver.owner,
        approvedBy: waiver.approvedBy,
        expiresAt: waiver.expiresAt,
        ...(waiver.evidence ? { evidence: waiver.evidence } : {})
      });
    }
  }

  for (const [id, status] of last) {
    if (activeIds.has(id) || !status.granted || status.last === 'revoked') {
      continue;
    }
    const waiver = byId.get(id)?.waiver;
    const previous = status.details;
    const priorEvidence = waiver?.evidence ?? previous?.evidence;
    events.push({
      at: now.toISOString(),
      event: 'revoked',
      waiverId: id,
      check: waiver?.check ?? previous?.check ?? 'unknown',
      reasonCode: waiver?.reasonCode ?? previous?.reasonCode ?? '',
      control: waiver?.control ?? previous?.control ?? '',
      owner: waiver?.owner ?? previous?.owner ?? 'unknown',
      approvedBy: waiver?.approvedBy ?? previous?.approvedBy ?? 'unknown',
      expiresAt: waiver?.expiresAt ?? previous?.expiresAt ?? '',
      reason: '配置里已移除该豁免',
      ...(priorEvidence ? { evidence: priorEvidence } : {})
    });
  }

  if (events.length > 0) {
    const file = path.join(root, RELEASE_WAIVER_LEDGER);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${events.map((event) => JSON.stringify(event)).join('\n')}\n`, 'utf8');
  }
  return events;
}
