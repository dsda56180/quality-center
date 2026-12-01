/**
 * 一次性授权清单（QCAuthorization v1）。
 *
 * 边界：
 * - 本模块只做解析、校验、状态判定与查询；写授权文件只能由人触发的入口（CLI/面板）调用。
 * - MCP 永远不提供写授权工具，只能读取本模块的结果，用于门禁与报告。
 * - 授权写穿到既有 policy/族/风险文件；运行期门禁仍读原文件，本文件只负责“例外、终态策略、审计、失效”。
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { isRuleFamilyId } from './ruleFamilies';

export const AUTHORIZATION_REL = path.join('.quality-center', 'authorization.json');
export const PROPOSAL_REL = path.join('.quality-center', 'authorization-proposal.json');
export const MAX_EXPIRY_DAYS = 30;
export const DEFAULT_EXPIRY_DAYS = 7;

export type TerminalPolicy = 'stop-at-gates' | 'report-and-finish';
export type AuthorizationStatus = 'active' | 'expired' | 'revoked' | 'consumed' | 'invalid';
export type AuthorizationScope = 'upgrade' | 'code' | 'static' | 'secrets' | 'all';

export interface CrossLineGrant {
  packageName: string;
  to: string;
  riskId: string;
  compatEvidence: string;
  /** 授权前由 quality upgrade compat 生成的证据文件 id */
  evidenceId?: string;
}

export interface DependencyManagementGrant {
  packageName: string;
  reason: string;
}

export interface StaticFamilyGrant {
  accepted: string[];
  rejected: string[];
  manual: string[];
}

export interface RiskAcceptanceGrant {
  riskId: string;
  mitigation: string;
  expiresAt: string;
  acceptedVia?: string;
}

export interface AuthorizationV1 {
  schemaVersion: '1';
  authorizationId: string;
  status: 'active' | 'revoked' | 'consumed';
  grantedAt: string;
  grantedBy: string;
  expiresAt: string;
  runId: string | null;
  oneRunOnly: boolean;
  terminalPolicy: TerminalPolicy;
  scopes: AuthorizationScope[];
  upgrade: {
    runTests?: boolean;
    buildGate?: 'compile' | 'package' | 'test';
    crossLine: { mode: 'allow-list'; packages: CrossLineGrant[] };
    dependencyManagement: { mode: 'allow-list'; packages: DependencyManagementGrant[] };
  };
  static?: {
    families: StaticFamilyGrant;
    maxBatch?: number;
    sampleDiffRequired?: boolean;
    /** 人查看样本 diff 后确认的时间；applyAuthorization 生成样本时写入 */
    sampleDiffAckAt?: string;
  };
  release?: {
    maxManualItems?: number;
    requireTests?: boolean;
  };
  secrets?: {
    mode: 'report-only';
    rotationConfirmedBy: string | null;
    rotationConfirmedAt: string | null;
  };
  risks?: { accepted: RiskAcceptanceGrant[] };
  binding: {
    baseCommit?: string;
    policyFingerprint?: string;
  };
}

export interface AuthorizationValidation {
  ok: boolean;
  value?: AuthorizationV1;
  errors: string[];
  warnings: string[];
}

export interface LoadedAuthorization {
  path: string;
  exists: boolean;
  status: AuthorizationStatus;
  value?: AuthorizationV1;
  errors: string[];
  warnings: string[];
  /** 指纹不符时单独标记，便于 next 给出“策略被外部改动”的提示 */
  fingerprintMismatch: boolean;
}

const SCOPES: AuthorizationScope[] = ['upgrade', 'code', 'static', 'secrets', 'all'];
const TERMINAL_POLICIES: TerminalPolicy[] = ['stop-at-gates', 'report-and-finish'];
const BUILD_GATES = ['compile', 'package', 'test'] as const;

function text(value: unknown, max = 500): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isIsoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !value.trim()) {
    return false;
  }
  return Number.isFinite(Date.parse(value));
}

function uniqueStrings(value: unknown, max = 200): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return [...new Set(value.filter((item): item is string => typeof item === 'string').map((item) => item.trim()).filter(Boolean))].slice(0, max);
}

function isPackageCoordinate(value: string): boolean {
  return /^[A-Za-z0-9_.-]+:[A-Za-z0-9_.-]+$/.test(value);
}

/** 只写“构建通过”的兼容证据不算证据：必须落到依赖树/API 差异/测试/冒烟之一 */
export function isWeakCompatEvidence(value: string): boolean {
  const normalized = value.replace(/\s+/g, ' ').trim().toLowerCase();
  if (normalized.length < 8) {
    return true;
  }
  const weakOnly =
    /^(mvn\s+.*?(package|install|compile)\s*(通过|成功)?|构建通过|编译通过|打包通过|package 通过|build (ok|passed|success))\s*$/;
  return weakOnly.test(normalized);
}

function validateCrossLine(value: unknown, errors: string[], warnings: string[]): { mode: 'allow-list'; packages: CrossLineGrant[] } {
  const empty = { mode: 'allow-list' as const, packages: [] as CrossLineGrant[] };
  if (value === undefined) {
    return empty;
  }
  if (!isObject(value)) {
    errors.push('upgrade.crossLine 必须是对象');
    return empty;
  }
  if (value.mode !== 'allow-list') {
    errors.push('upgrade.crossLine.mode 只允许 allow-list');
    return empty;
  }
  const packages: CrossLineGrant[] = [];
  if (!Array.isArray(value.packages)) {
    errors.push('upgrade.crossLine.packages 必须是数组');
    return empty;
  }
  for (const [index, item] of value.packages.entries()) {
    if (!isObject(item)) {
      errors.push(`crossLine[${index}] 必须是对象`);
      continue;
    }
    const packageName = text(item.packageName, 200);
    const to = text(item.to, 60);
    const riskId = text(item.riskId, 80);
    const compatEvidence = text(item.compatEvidence, 2000);
    const evidenceId = text(item.evidenceId, 80);
    if (!isPackageCoordinate(packageName)) {
      errors.push(`crossLine[${index}].packageName 必须是 group:artifact`);
    }
    if (!to) {
      errors.push(`crossLine[${index}].to 不能为空`);
    }
    if (!riskId) {
      errors.push(`crossLine[${index}].riskId 不能为空`);
    }
    if (!compatEvidence) {
      errors.push(`crossLine[${index}].compatEvidence 不能为空`);
    } else if (isWeakCompatEvidence(compatEvidence)) {
      errors.push(
        `crossLine[${index}].compatEvidence 只写了构建通过；至少需要依赖树差异、受影响 API 清单或命中路径的测试之一`
      );
    }
    if (packageName && to && riskId && compatEvidence && !isWeakCompatEvidence(compatEvidence)) {
      packages.push({
        packageName,
        to,
        riskId,
        compatEvidence,
        ...(evidenceId ? { evidenceId } : {})
      });
    }
  }
  const seen = new Set<string>();
  for (const item of packages) {
    const key = `${item.packageName}@${item.to}`;
    if (seen.has(key)) {
      warnings.push(`crossLine 重复条目 ${key}，以第一条为准`);
    }
    seen.add(key);
  }
  return { mode: 'allow-list', packages: [...new Map(packages.map((item) => [`${item.packageName}@${item.to}`, item])).values()] };
}

function validateDependencyManagement(
  value: unknown,
  errors: string[],
  warnings: string[]
): { mode: 'allow-list'; packages: DependencyManagementGrant[] } {
  const empty = { mode: 'allow-list' as const, packages: [] as DependencyManagementGrant[] };
  if (value === undefined) {
    return empty;
  }
  if (!isObject(value)) {
    errors.push('upgrade.dependencyManagement 必须是对象');
    return empty;
  }
  if (value.mode !== 'allow-list') {
    errors.push('upgrade.dependencyManagement.mode 只允许 allow-list（全局开关保持 false）');
  }
  if (!Array.isArray(value.packages)) {
    errors.push('upgrade.dependencyManagement.packages 必须是数组');
    return empty;
  }
  const packages: DependencyManagementGrant[] = [];
  for (const [index, item] of value.packages.entries()) {
    if (!isObject(item)) {
      errors.push(`dependencyManagement[${index}] 必须是对象`);
      continue;
    }
    const packageName = text(item.packageName, 200);
    const reason = text(item.reason, 500);
    if (!isPackageCoordinate(packageName)) {
      errors.push(`dependencyManagement[${index}].packageName 必须是 group:artifact`);
    }
    if (!reason || reason.length < 4) {
      errors.push(`dependencyManagement[${index}].reason 必须说明为什么需要锁定该包`);
    }
    if (packageName && reason && reason.length >= 4) {
      packages.push({ packageName, reason });
    }
  }
  return { mode: 'allow-list', packages: [...new Set(packages.map((item) => item.packageName))].map((name) => packages.find((item) => item.packageName === name)!) };
}

function validateFamilies(value: unknown, errors: string[], warnings: string[]): StaticFamilyGrant {
  const result: StaticFamilyGrant = { accepted: [], rejected: [], manual: [] };
  if (value === undefined) {
    return result;
  }
  if (!isObject(value)) {
    errors.push('static.families 必须是对象');
    return result;
  }
  const buckets: Array<[keyof StaticFamilyGrant, unknown]> = [
    ['accepted', value.accepted],
    ['rejected', value.rejected],
    ['manual', value.manual]
  ];
  const seen = new Map<string, keyof StaticFamilyGrant>();
  for (const [status, raw] of buckets) {
    for (const familyId of uniqueStrings(raw, 100)) {
      if (!isRuleFamilyId(familyId)) {
        errors.push(`static.families.${status} 含未知族 ${familyId}；未命中规则表的规则不能当族授权`);
        continue;
      }
      const previous = seen.get(familyId);
      if (previous && previous !== status) {
        errors.push(`族 ${familyId} 同时出现在 ${previous} 与 ${status}`);
        continue;
      }
      seen.set(familyId, status);
      result[status].push(familyId);
    }
  }
  if (seen.size === 0) {
    warnings.push('static.families 为空，规则族仍逐族确认');
  }
  return result;
}

function validateRisks(value: unknown, now: Date, errors: string[], warnings: string[]): RiskAcceptanceGrant[] {
  if (value === undefined) {
    return [];
  }
  if (!isObject(value) || !Array.isArray(value.accepted)) {
    errors.push('risks.accepted 必须是数组');
    return [];
  }
  const accepted: RiskAcceptanceGrant[] = [];
  const seen = new Set<string>();
  for (const [index, item] of value.accepted.entries()) {
    if (!isObject(item)) {
      errors.push(`risks.accepted[${index}] 必须是对象`);
      continue;
    }
    const riskId = text(item.riskId, 80);
    const mitigation = text(item.mitigation, 1000);
    const expiresAt = text(item.expiresAt, 40);
    if (!riskId) {
      errors.push(`risks.accepted[${index}].riskId 不能为空`);
    }
    if (!mitigation || mitigation.length < 4) {
      errors.push(`risks.accepted[${index}].mitigation 必须写明缓解动作`);
    }
    if (!isIsoDate(expiresAt)) {
      errors.push(`risks.accepted[${index}].expiresAt 必须是可解析的日期`);
    } else {
      const expiry = Date.parse(expiresAt);
      const max = now.getTime() + MAX_EXPIRY_DAYS * 24 * 3600 * 1000;
      if (expiry <= now.getTime()) {
        errors.push(`risks.accepted[${index}].expiresAt 必须晚于当前时间`);
      } else if (expiry > max) {
        errors.push(`risks.accepted[${index}].expiresAt 超过 ${MAX_EXPIRY_DAYS} 天上限`);
      }
    }
    if (seen.has(riskId)) {
      errors.push(`risks.accepted 重复 riskId ${riskId}`);
    }
    seen.add(riskId);
    if (riskId && mitigation && mitigation.length >= 4 && isIsoDate(expiresAt)) {
      accepted.push({ riskId, mitigation, expiresAt, acceptedVia: text(item.acceptedVia, 80) || undefined });
    }
  }
  if (accepted.length) {
    warnings.push(`${accepted.length} 条 P0 风险随授权预接受；密钥/credential 类 P0 不得走此通道`);
  }
  return accepted;
}

/**
 * 严格校验授权文件。options.strictRiskCards=true 时要求调用方提供已知风险卡集合，
 * 未命中的 riskId 直接拒绝（写授权入口必须开启）。
 */
export function validateAuthorization(
  raw: unknown,
  options: { now?: Date; knownRiskIds?: string[]; strictRiskCards?: boolean } = {}
): AuthorizationValidation {
  const now = options.now ?? new Date();
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!isObject(raw)) {
    return { ok: false, errors: ['授权文件必须是 JSON 对象'], warnings };
  }
  if (raw.schemaVersion !== '1') {
    errors.push('schemaVersion 必须是 "1"');
  }
  const authorizationId = text(raw.authorizationId, 80);
  if (!/^auth-[A-Za-z0-9._-]+$/.test(authorizationId)) {
    errors.push('authorizationId 必须形如 auth-YYYYMMDD-xxxx');
  }
  const status = text(raw.status, 20);
  if (!['active', 'revoked', 'consumed'].includes(status)) {
    errors.push('status 只能是 active/revoked/consumed（expired 由 expiresAt 推导）');
  }
  const grantedBy = text(raw.grantedBy, 80);
  if (!grantedBy) {
    errors.push('grantedBy 不能为空，必须记录到具体人');
  }
  const grantedAt = text(raw.grantedAt, 40);
  if (!isIsoDate(grantedAt)) {
    errors.push('grantedAt 必须是可解析的日期');
  }
  const expiresAt = text(raw.expiresAt, 40);
  if (!isIsoDate(expiresAt)) {
    errors.push('expiresAt 必须显式填写且可解析，不允许为空');
  } else if (isIsoDate(grantedAt)) {
    const span = Date.parse(expiresAt) - Date.parse(grantedAt);
    if (span <= 0) {
      errors.push('expiresAt 必须晚于 grantedAt');
    } else if (span > MAX_EXPIRY_DAYS * 24 * 3600 * 1000) {
      errors.push(`授权有效期不得超过 ${MAX_EXPIRY_DAYS} 天`);
    }
  }
  if (Date.parse(expiresAt) <= now.getTime() && status === 'active') {
    warnings.push('授权已过期，使用时按 expired 处理');
  }
  const runIdRaw = raw.runId;
  const runId = runIdRaw === null || runIdRaw === undefined ? null : text(runIdRaw, 120);
  if (runIdRaw !== null && runIdRaw !== undefined && !runId) {
    errors.push('runId 只能是字符串或 null');
  }
  let oneRunOnly = true;
  if (raw.oneRunOnly !== undefined) {
    if (typeof raw.oneRunOnly !== 'boolean') {
      errors.push('oneRunOnly 必须是布尔值');
    } else {
      oneRunOnly = raw.oneRunOnly;
    }
  }
  const terminalPolicy = text(raw.terminalPolicy, 30) as TerminalPolicy;
  if (!TERMINAL_POLICIES.includes(terminalPolicy)) {
    errors.push('terminalPolicy 只能是 stop-at-gates 或 report-and-finish');
  }
  const scopes = uniqueStrings(raw.scopes, 10) as AuthorizationScope[];
  if (!scopes.length) {
    errors.push('scopes 不能为空');
  }
  for (const scope of scopes) {
    if (!SCOPES.includes(scope)) {
      errors.push(`scopes 含未知范围 ${scope}`);
    }
  }
  if (scopes.includes('all') && scopes.length > 1) {
    warnings.push('scopes 同时含 all 与其他范围，按全选处理');
  }

  if (!isObject(raw.upgrade)) {
    errors.push('upgrade 必须是对象');
  }
  const upgradeRaw = isObject(raw.upgrade) ? raw.upgrade : {};
  let runTests: boolean | undefined;
  if (upgradeRaw.runTests !== undefined) {
    if (typeof upgradeRaw.runTests !== 'boolean') {
      errors.push('upgrade.runTests 必须是布尔值');
    } else {
      runTests = upgradeRaw.runTests;
    }
  }
  let buildGate: 'compile' | 'package' | 'test' | undefined;
  if (upgradeRaw.buildGate !== undefined) {
    if (!BUILD_GATES.includes(upgradeRaw.buildGate as (typeof BUILD_GATES)[number])) {
      errors.push('upgrade.buildGate 只能是 compile/package/test');
    } else {
      buildGate = upgradeRaw.buildGate as 'compile' | 'package' | 'test';
    }
  }
  const crossLine = validateCrossLine(upgradeRaw.crossLine, errors, warnings);
  const dependencyManagement = validateDependencyManagement(upgradeRaw.dependencyManagement, errors, warnings);

  let staticGrant: AuthorizationV1['static'];
  if (raw.static !== undefined) {
    if (!isObject(raw.static)) {
      errors.push('static 必须是对象');
    } else {
      const maxBatchRaw = raw.static.maxBatch;
      let maxBatch = 50;
      if (maxBatchRaw !== undefined) {
        if (typeof maxBatchRaw !== 'number' || !Number.isInteger(maxBatchRaw) || maxBatchRaw < 1 || maxBatchRaw > 200) {
          errors.push('static.maxBatch 必须是 1–200 的整数');
        } else {
          maxBatch = maxBatchRaw;
        }
      }
      let sampleDiffRequired = true;
      if (raw.static.sampleDiffRequired !== undefined) {
        if (typeof raw.static.sampleDiffRequired !== 'boolean') {
          errors.push('static.sampleDiffRequired 必须是布尔值');
        } else {
          sampleDiffRequired = raw.static.sampleDiffRequired;
        }
      }
      let sampleDiffAckAt: string | undefined;
      if (raw.static.sampleDiffAckAt !== undefined) {
        if (
          typeof raw.static.sampleDiffAckAt !== 'string' ||
          !Number.isFinite(Date.parse(raw.static.sampleDiffAckAt))
        ) {
          errors.push('static.sampleDiffAckAt 必须是 ISO 时间');
        } else {
          sampleDiffAckAt = raw.static.sampleDiffAckAt;
        }
      }
      staticGrant = {
        families: validateFamilies(raw.static.families, errors, warnings),
        maxBatch,
        sampleDiffRequired,
        sampleDiffAckAt
      };
    }
  }

  let release: AuthorizationV1['release'];
  if (raw.release !== undefined) {
    if (!isObject(raw.release)) {
      errors.push('release 必须是对象');
    } else {
      const maxManualItemsRaw = raw.release.maxManualItems;
      let maxManualItems = 0;
      if (maxManualItemsRaw !== undefined) {
        if (typeof maxManualItemsRaw !== 'number' || !Number.isInteger(maxManualItemsRaw) || maxManualItemsRaw < 0 || maxManualItemsRaw > 100000) {
          errors.push('release.maxManualItems 必须是 0–100000 的整数');
        } else {
          maxManualItems = maxManualItemsRaw;
        }
      }
      const requireTests = raw.release.requireTests;
      if (requireTests !== undefined && typeof requireTests !== 'boolean') {
        errors.push('release.requireTests 必须是布尔值');
      }
      release = { maxManualItems, requireTests: requireTests as boolean | undefined };
    }
  }

  let secrets: AuthorizationV1['secrets'];
  if (raw.secrets !== undefined) {
    if (!isObject(raw.secrets)) {
      errors.push('secrets 必须是对象');
    } else {
      if (raw.secrets.mode !== 'report-only') {
        errors.push('secrets.mode 只能是 report-only，不允许授权自动跳过密钥');
      }
      const by = raw.secrets.rotationConfirmedBy;
      const at = raw.secrets.rotationConfirmedAt;
      let confirmedBy: string | null = null;
      let confirmedAt: string | null = null;
      if (by !== undefined && by !== null) {
        if (typeof by !== 'string' || !by.trim()) {
          errors.push('secrets.rotationConfirmedBy 必须是非空字符串或 null');
        } else {
          confirmedBy = by.trim();
        }
      }
      if (at !== undefined && at !== null) {
        if (!isIsoDate(at)) {
          errors.push('secrets.rotationConfirmedAt 必须是可解析的日期或 null');
        } else {
          confirmedAt = at;
        }
      }
      if ((confirmedBy && !confirmedAt) || (!confirmedBy && confirmedAt)) {
        errors.push('secrets.rotationConfirmedBy 与 rotationConfirmedAt 必须同时填写或同时为空');
      }
      secrets = { mode: 'report-only', rotationConfirmedBy: confirmedBy, rotationConfirmedAt: confirmedAt };
    }
  }

  const acceptedRisks = validateRisks(raw.risks, now, errors, warnings);
  if (acceptedRisks.length && options.strictRiskCards) {
    const known = new Set(options.knownRiskIds ?? []);
    for (const item of acceptedRisks) {
      if (!known.has(item.riskId)) {
        errors.push(`risks.accepted 含未落卡的风险 ${item.riskId}；先有风险卡再预接受`);
      }
    }
  }

  if (raw.binding !== undefined && !isObject(raw.binding)) {
    errors.push('binding 必须是对象');
  }
  const bindingRaw = isObject(raw.binding) ? raw.binding : {};
  const baseCommit = text(bindingRaw.baseCommit, 80) || undefined;
  if (bindingRaw.baseCommit !== undefined && !/^[0-9a-f]{7,40}$/i.test(baseCommit ?? '')) {
    errors.push('binding.baseCommit 必须是 7–40 位十六进制提交号');
  }
  const policyFingerprint = text(bindingRaw.policyFingerprint, 100) || undefined;
  if (policyFingerprint && !/^sha256:[0-9a-f]{64}$/i.test(policyFingerprint)) {
    errors.push('binding.policyFingerprint 必须形如 sha256:<64位十六进制>');
  }

  if (errors.length) {
    return { ok: false, errors, warnings };
  }
  const value: AuthorizationV1 = {
    schemaVersion: '1',
    authorizationId,
    status: status as AuthorizationV1['status'],
    grantedAt,
    grantedBy,
    expiresAt,
    runId,
    oneRunOnly,
    terminalPolicy,
    scopes,
    upgrade: { runTests, buildGate, crossLine, dependencyManagement },
    static: staticGrant,
    release,
    secrets,
    risks: { accepted: acceptedRisks },
    binding: { baseCommit, policyFingerprint }
  };
  return { ok: true, value, errors: [], warnings };
}

/** 策略文件集合的指纹：任一文件变化即授权失效，避免“文件说不行、清单说行” */
export function policyFingerprint(root: string): string {
  const files = [
    path.join('.quality-center', 'upgrade-policy.json'),
    path.join('.quality-center', 'release-policy.json'),
    path.join('.quality-center', 'rule-family-decisions.json'),
    path.join('.quality-center', 'accepted-risks.json')
  ];
  const hash = crypto.createHash('sha256');
  for (const rel of files) {
    const file = path.join(root, rel);
    hash.update(rel);
    hash.update('\0');
    try {
      hash.update(fs.readFileSync(file, 'utf8'));
    } catch {
      hash.update('<missing>');
    }
    hash.update('\0');
  }
  return `sha256:${hash.digest('hex')}`;
}

export function readAuthorization(root: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, AUTHORIZATION_REL), 'utf8'));
  } catch {
    return undefined;
  }
}

/** 读并判定状态：invalid > revoked/consumed > expired > active；指纹不符单独标记 */
export function loadAuthorization(
  root: string,
  options: { now?: Date; knownRiskIds?: string[]; strictRiskCards?: boolean } = {}
): LoadedAuthorization {
  const file = path.join(root, AUTHORIZATION_REL);
  if (!fs.existsSync(file)) {
    return { path: file, exists: false, status: 'invalid', errors: [], warnings: [], fingerprintMismatch: false };
  }
  const raw = readAuthorization(root);
  const validation = validateAuthorization(raw, options);
  if (!validation.ok || !validation.value) {
    return {
      path: file,
      exists: true,
      status: 'invalid',
      errors: validation.errors,
      warnings: validation.warnings,
      fingerprintMismatch: false
    };
  }
  const value = validation.value;
  const now = options.now ?? new Date();
  let status: AuthorizationStatus = value.status;
  if (status === 'active' && Date.parse(value.expiresAt) <= now.getTime()) {
    status = 'expired';
  }
  let fingerprintMismatch = false;
  if (status === 'active' && value.binding.policyFingerprint) {
    const current = policyFingerprint(root);
    fingerprintMismatch = current !== value.binding.policyFingerprint;
    if (fingerprintMismatch) {
      status = 'invalid';
    }
  }
  return { path: file, exists: true, status, value, errors: [], warnings: validation.warnings, fingerprintMismatch };
}

/** 授权是否可用于运行期门禁（有效 active，且过期/撤销/信号不符时为 false） */
export function isAuthorizationActive(loaded: LoadedAuthorization): loaded is LoadedAuthorization & { value: AuthorizationV1 } {
  return loaded.status === 'active' && Boolean(loaded.value);
}

export function crossLineGranted(value: AuthorizationV1, packageName: string, to: string): boolean {
  return value.upgrade.crossLine.packages.some((item) => item.packageName === packageName && item.to === to);
}

export function crossLineGrantFor(value: AuthorizationV1, packageName: string, to: string): CrossLineGrant | undefined {
  return value.upgrade.crossLine.packages.find((item) => item.packageName === packageName && item.to === to);
}

export function dependencyManagementGranted(value: AuthorizationV1, packageName: string): boolean {
  return value.upgrade.dependencyManagement.packages.some((item) => item.packageName === packageName);
}

export function familyGrantFor(
  value: AuthorizationV1,
  familyId: string
): 'accepted' | 'rejected' | 'manual' | undefined {
  const families = value.static?.families;
  if (!families) {
    return undefined;
  }
  if (families.accepted.includes(familyId)) return 'accepted';
  if (families.rejected.includes(familyId)) return 'rejected';
  if (families.manual.includes(familyId)) return 'manual';
  return undefined;
}

export function riskAcceptanceFor(value: AuthorizationV1, riskId: string): RiskAcceptanceGrant | undefined {
  return value.risks?.accepted.find((item) => item.riskId === riskId);
}

/** 原子写授权文件；写前必须已通过 validateAuthorization + 指纹校验（由人类入口负责） */
export function writeAuthorization(root: string, value: AuthorizationV1): void {
  const file = path.join(root, AUTHORIZATION_REL);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, file);
}

/** 首次使用时绑定 runId；已绑定其他 run 时拒绝，保证一授权一 run */
export function bindAuthorizationRun(root: string, value: AuthorizationV1, runId: string): { ok: boolean; value?: AuthorizationV1; error?: string } {
  if (!value.oneRunOnly) {
    return { ok: true, value };
  }
  if (value.runId && value.runId !== runId) {
    return { ok: false, error: `授权已绑定 run ${value.runId}，不能再用于 ${runId}` };
  }
  if (value.runId === runId) {
    return { ok: true, value };
  }
  const next = { ...value, runId };
  writeAuthorization(root, next);
  return { ok: true, value: next };
}

/** run 收尾即消费；后续 next 不再据此自动执行 */
export function consumeAuthorization(root: string, value: AuthorizationV1): AuthorizationV1 {
  const next: AuthorizationV1 = { ...value, status: 'consumed' };
  writeAuthorization(root, next);
  return next;
}
