import * as fs from 'fs';
import * as path from 'path';

/** 生产准入是项目级 opt-in 门禁：默认关闭；关闭时 finalize 不生成 release 字段。 */
export const RELEASE_GATE_FILE = path.join('.quality-center', 'release-gate.json');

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

export interface ReleaseWaiver {
  check: string;
  maxCount: number;
  reasonCode: string;
  control: string;
  owner: string;
  approvedBy: string;
  expiresAt: string;
}

export interface ReleaseGateConfig {
  schemaVersion: '1';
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
}

export interface ReleaseResult {
  decision: ReleaseDecision;
  checks: ReleaseCheck[];
  whyNotPass: string[];
  waived: AppliedReleaseWaiver[];
}

export interface ReleaseGateInput {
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
  waivers: ReleaseWaiver[];
}

function defaultConfig(): ReleaseGateConfig {
  return { schemaVersion: '1', enabled: false, waivers: [] };
}

function text(value: unknown, max = 256): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function count(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : 0;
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
  return {
    check,
    maxCount: count(item.maxCount),
    reasonCode: text(item.reasonCode, 64),
    control: text(item.control, 64),
    owner: text(item.owner, 128),
    approvedBy: text(item.approvedBy, 128),
    expiresAt: text(item.expiresAt, 64)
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
    if (raw.schemaVersion !== undefined && raw.schemaVersion !== '1') {
      errors.push('schemaVersion 不是 1，按关闭处理');
    }
    const enabled = raw.enabled === true;
    const waivers = Array.isArray(raw.waivers)
      ? raw.waivers.map(sanitizeWaiver).filter((item): item is ReleaseWaiver => Boolean(item))
      : [];
    return {
      exists: true,
      value: {
        schemaVersion: '1',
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
        schemaVersion: '1',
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

function waiverInvalidReason(waiver: ReleaseWaiver, actual: number, nowMs: number): string | undefined {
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

  const add = (check: Omit<ReleaseCheck, 'status'> & { pass: boolean }): void => {
    const { pass, ...rest } = check;
    checks.push({ ...rest, status: pass ? 'pass' : 'fail' });
    if (!pass) {
      whyNotPass.push(`${rest.label}：${rest.detail}`);
    }
  };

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
    const matching = input.waivers.filter((waiver) => waiver.check === id);
    if (matching.length === 0) {
      checks.push({ id, label, status: 'fail', actual, limit: 0, detail, waivable: true });
      whyNotPass.push(`${label}：${detail}；没有找到对应豁免`);
      return;
    }
    const invalid = matching
      .map((waiver) => ({ waiver, reason: waiverInvalidReason(waiver, actual, nowMs) }))
      .find((item) => item.reason !== undefined);
    if (invalid) {
      checks.push({ id, label, status: 'fail', actual, limit: 0, detail, waivable: true });
      whyNotPass.push(`${label}：${detail}；豁免无效：${invalid.reason}`);
      return;
    }
    const chosen = matching
      .slice()
      .sort((a, b) => b.maxCount - a.maxCount)[0];
    checks.push({ id, label, status: 'waived', actual, limit: 0, detail, waivable: true });
    waived.push({
      check: id,
      reasonCode: chosen.reasonCode,
      control: chosen.control,
      owner: chosen.owner,
      approvedBy: chosen.approvedBy,
      expiresAt: chosen.expiresAt,
      maxCount: chosen.maxCount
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

  const failed = checks.filter((check) => check.status === 'fail');
  const decision: ReleaseDecision =
    failed.length === 0 ? (waived.length > 0 ? 'WAIVER' : 'PASS') : 'DENY';
  return { decision, checks, whyNotPass, waived };
}
