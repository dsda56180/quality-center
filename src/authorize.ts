/**
 * 人类授权入口的落盘逻辑（CLI / 面板共用）。
 *
 * 这里是唯一写 `authorization.json` 的地方；MCP 不导入本模块，避免 AI 自授权。
 * 写入顺序：校验 → 写穿 policy/族/风险 → 重算指纹 → 写授权 → 追加审计事件。
 */
import * as fs from 'fs';
import * as path from 'path';
import {
  AUTHORIZATION_REL,
  PROPOSAL_REL,
  AuthorizationV1,
  RiskAcceptanceGrant,
  loadAuthorization,
  policyFingerprint,
  readAuthorization,
  validateAuthorization,
  writeAuthorization
} from './authorization';
import { readCompatEvidence } from './compatibility';
import { ensureRun, readRunState } from './runState';
import { buildSampleDiffs, sampleDiffMarkdown, writeSampleDiffFiles, type FamilySample } from './sampleDiff';
import { defaultPolicyDocument } from './upgradePolicy';
import { readReleasePolicy } from './releasePolicy';
import { applyRuleFamilyDecision } from './ruleFamilyState';
import { RULE_FAMILY_TABLE } from './ruleFamilies';

const EVENTS_REL = path.join('.quality-center', 'authorization-events.jsonl');
const RISK_AUDIT_REL = path.join('.quality-center', 'risk-audit.jsonl');
const ACCEPTED_RISKS_REL = path.join('.quality-center', 'accepted-risks.json');

interface RiskCard {
  riskId: string;
  level?: string;
  title: string;
  change: string;
  failureMode: string;
  evidence?: string[];
  impact?: string[];
  options?: string[];
  recommended?: string;
  rollback?: string;
  verification?: string[];
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}

function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, file);
}

/** 风险卡：允许放在 .quality-center/risk-cards 或 docs/risk-cards，扩展名 json/md 同名 */
export function readRiskCards(root: string): RiskCard[] {
  const dirs = [path.join(root, '.quality-center', 'risk-cards'), path.join(root, 'docs', 'risk-cards')];
  const cards: RiskCard[] = [];
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) {
      continue;
    }
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith('.json')) {
        continue;
      }
      const raw = readJson(path.join(dir, name));
      if (!raw || typeof raw !== 'object') {
        continue;
      }
      const obj = raw as Record<string, unknown>;
      const riskId = typeof obj.riskId === 'string' ? obj.riskId.trim() : '';
      const title = typeof obj.title === 'string' ? obj.title.trim() : '';
      const change = typeof obj.change === 'string' ? obj.change.trim() : '';
      const failureMode = typeof obj.failureMode === 'string' ? obj.failureMode.trim() : '';
      if (!riskId || !title || !change || !failureMode) {
        continue;
      }
      const list = (value: unknown): string[] =>
        Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string').slice(0, 30) : [];
      cards.push({
        riskId,
        level: typeof obj.level === 'string' ? obj.level : 'P0',
        title,
        change,
        failureMode,
        evidence: list(obj.evidence),
        impact: list(obj.impact),
        options: list(obj.options),
        recommended: typeof obj.recommended === 'string' ? obj.recommended : undefined,
        rollback: typeof obj.rollback === 'string' ? obj.rollback : undefined,
        verification: list(obj.verification)
      });
    }
  }
  return cards;
}

export function readProposal(root: string): unknown {
  return readJson(path.join(root, PROPOSAL_REL));
}

export interface ApplyAuthorizationResult {
  ok: boolean;
  value?: AuthorizationV1;
  errors: string[];
  warnings: string[];
  writtenFiles: string[];
  samples?: FamilySample[];
}

function upgradePolicyWrite(root: string, value: AuthorizationV1, written: string[]): void {
  const file = path.join(root, '.quality-center', 'upgrade-policy.json');
  let document: Record<string, unknown>;
  if (fs.existsSync(file)) {
    const raw = readJson(file);
    document = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : (defaultPolicyDocument(root) as unknown as Record<string, unknown>);
  } else {
    document = defaultPolicyDocument(root) as unknown as Record<string, unknown>;
  }
  document.schemaVersion = document.schemaVersion ?? '1';
  if (value.upgrade.runTests !== undefined) {
    document.runTests = value.upgrade.runTests;
  }
  if (value.upgrade.buildGate !== undefined) {
    document.buildGate = value.upgrade.buildGate;
  }
  const existing = Array.isArray(document.dependencyManagementAllowlist)
    ? document.dependencyManagementAllowlist.filter((item): item is string => typeof item === 'string')
    : [];
  const granted = value.upgrade.dependencyManagement.packages.map((item) => item.packageName);
  if (granted.length) {
    document.dependencyManagementAllowlist = Array.from(new Set([...existing, ...granted])).sort();
  }
  // 全局开关永远保持 false：授权只按包放行，不允许“一次授权打开整类”
  document.allowDependencyManagement = false;
  writeJson(file, document);
  written.push('.quality-center/upgrade-policy.json');
}

function releasePolicyWrite(root: string, value: AuthorizationV1, written: string[]): void {
  if (!value.release) {
    return;
  }
  const file = path.join(root, '.quality-center', 'release-policy.json');
  const current = readReleasePolicy(root);
  const document: Record<string, unknown> = { ...current, schemaVersion: '1' };
  if (value.release.maxManualItems !== undefined) {
    document.maxManualItems = value.release.maxManualItems;
  }
  if (value.release.requireTests !== undefined) {
    document.requireTests = value.release.requireTests;
  }
  writeJson(file, document);
  written.push('.quality-center/release-policy.json');
}

function familiesWrite(root: string, value: AuthorizationV1, written: string[]): void {
  const families = value.static?.families;
  if (!families) {
    return;
  }
  const counts = families.accepted.length + families.rejected.length + families.manual.length;
  const maxBatch = value.static?.maxBatch ?? 50;
  if (counts > maxBatch) {
    throw new Error(`规则族授权 ${counts} 条，超过 maxBatch=${maxBatch}；请分多批授权`);
  }
  let changed = false;
  for (const [status, ids] of [
    ['accepted', families.accepted],
    ['rejected', families.rejected],
    ['manual', families.manual]
  ] as const) {
    for (const familyId of ids) {
      const outcome = applyRuleFamilyDecision(root, familyId, status, {
        decidedBy: value.grantedBy,
        note: `由授权 ${value.authorizationId} 批量写入`
      });
      if (!outcome.ok) {
        throw new Error(outcome.error);
      }
      changed = true;
    }
  }
  if (changed) {
    written.push('.quality-center/rule-family-decisions.json');
  }
}

function risksWrite(root: string, value: AuthorizationV1, cards: RiskCard[], written: string[]): void {
  const grants = value.risks?.accepted ?? [];
  if (!grants.length) {
    return;
  }
  const file = path.join(root, ACCEPTED_RISKS_REL);
  const raw = readJson(file) as { risks?: Record<string, unknown>[] } | undefined;
  const previous = Array.isArray(raw?.risks) ? raw!.risks! : [];
  const byId = new Map(previous.map((item) => [String(item.riskId), item]));
  const audit: Record<string, unknown>[] = [];
  for (const grant of grants) {
    const card = cards.find((item) => item.riskId === grant.riskId);
    if (!card) {
      throw new Error(`风险 ${grant.riskId} 没有风险卡，不能预接受；先落卡再授权`);
    }
    if (grant.expiresAt && Date.parse(grant.expiresAt) <= Date.now()) {
      throw new Error(`风险 ${grant.riskId} 的 expiresAt 已过期`);
    }
    const doc = {
      riskId: card.riskId,
      level: card.level ?? 'P0',
      title: card.title,
      change: card.change,
      evidence: card.evidence ?? [],
      impact: card.impact ?? [],
      failureMode: card.failureMode,
      options: card.options ?? [],
      recommended: card.recommended,
      rollback: card.rollback,
      verification: card.verification ?? [],
      acceptance: {
        status: 'accepted',
        acceptedBy: value.grantedBy,
        acceptedAt: value.grantedAt,
        mitigation: grant.mitigation,
        verification: card.verification ?? [],
        expiresAt: grant.expiresAt
      }
    };
    byId.set(card.riskId, doc);
    audit.push({
      at: new Date().toISOString(),
      event: 'accepted',
      via: value.authorizationId,
      riskId: card.riskId,
      level: card.level ?? 'P0',
      acceptedBy: value.grantedBy,
      expiresAt: grant.expiresAt,
      mitigation: grant.mitigation
    });
  }
  writeJson(file, { schemaVersion: '1', updatedAt: new Date().toISOString(), risks: [...byId.values()] });
  if (audit.length) {
    fs.mkdirSync(path.dirname(path.join(root, RISK_AUDIT_REL)), { recursive: true });
    fs.appendFileSync(path.join(root, RISK_AUDIT_REL), audit.map((item) => JSON.stringify(item)).join('\n') + '\n', 'utf8');
  }
  written.push('.quality-center/accepted-risks.json', '.quality-center/risk-audit.jsonl');
}

function appendEvent(root: string, event: Record<string, unknown>): void {
  const file = path.join(root, EVENTS_REL);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), ...event })}\n`, 'utf8');
}

export interface PreviewAuthorizationResult {
  ok: boolean;
  value?: AuthorizationV1;
  errors: string[];
  warnings: string[];
  samples?: FamilySample[];
}

/** 只校验不写：CLI 必须先展示摘要、确认后才调用 applyAuthorization */
export function previewAuthorization(root: string, raw: unknown, options: { now?: Date } = {}): PreviewAuthorizationResult {
  const cards = readRiskCards(root);
  const validation = validateAuthorization(raw, {
    now: options.now,
    strictRiskCards: true,
    knownRiskIds: cards.map((item) => item.riskId)
  });
  if (!validation.ok || !validation.value) {
    return { ok: false, errors: validation.errors, warnings: validation.warnings };
  }
  if (validation.value.status !== 'active') {
    return { ok: false, errors: ['新授权 status 必须是 active'], warnings: validation.warnings };
  }
  const value = validation.value;
  const preflight: string[] = [];
  const families = value.static?.families;
  const familyCount = families ? families.accepted.length + families.rejected.length + families.manual.length : 0;
  const maxBatch = value.static?.maxBatch ?? 50;
  if (familyCount > maxBatch) {
    preflight.push(`规则族授权 ${familyCount} 条，超过 maxBatch=${maxBatch}；请分多批授权`);
  }
  for (const grant of value.risks?.accepted ?? []) {
    const card = cards.find((item) => item.riskId === grant.riskId);
    if (!card) {
      preflight.push(`风险 ${grant.riskId} 没有风险卡，不能预接受；先落卡再授权`);
    } else if (!card.title || !card.change || !card.failureMode) {
      preflight.push(`风险卡 ${grant.riskId} 缺 title/change/failureMode，不能写入 accepted-risks`);
    }
  }
  // 策略文件必须是合法 JSON，避免写到一半才发现要覆盖坏文件
  for (const rel of ['.quality-center/upgrade-policy.json', '.quality-center/release-policy.json']) {
    const file = path.join(root, rel);
    if (!fs.existsSync(file)) {
      continue;
    }
    const raw = readJson(file);
    if (!raw || typeof raw !== 'object') {
      preflight.push(`${rel} 不是合法 JSON 对象，先修复再授权`);
    }
  }
  if (preflight.length) {
    return { ok: false, errors: preflight, warnings: validation.warnings };
  }
  const samples = buildSampleDiffs(root, value.static?.families.accepted ?? []);
  return { ok: true, value, errors: [], warnings: validation.warnings, samples };
}

/**
 * 人确认后落盘：严格校验 + 风险卡存在性 + 写穿 + 指纹。
 * 任一步失败即抛错，调用方必须把错误原样展示给人，不允许“部分成功继续跑”。
 */
export function applyAuthorization(
  root: string,
  raw: unknown,
  options: { now?: Date; sampleAck?: boolean } = {}
): ApplyAuthorizationResult {
  const cards = readRiskCards(root);
  const preview = previewAuthorization(root, raw, options);
  if (!preview.ok || !preview.value) {
    return { ok: false, errors: preview.errors, warnings: preview.warnings, writtenFiles: [] };
  }
  const value = preview.value;
  if (value.static?.sampleDiffRequired && !options.sampleAck && !value.static.sampleDiffAckAt) {
    return {
      ok: false,
      errors: ['授权要求样本 diff 确认：请先审阅样本，再显式加 --sample-ack（或由面板确认样本页）'],
      warnings: preview.warnings,
      writtenFiles: []
    };
  }
  const evidenceErrors: string[] = [];
  for (const grant of value.upgrade.crossLine.packages) {
    if (!grant.evidenceId) {
      evidenceErrors.push(
        `${grant.packageName}@${grant.to} 缺少 evidenceId：先运行 quality-center upgrade compat ${grant.packageName}@${grant.to} --evidence "依赖树差异/API 清单/冒烟结果" 生成证据`
      );
      continue;
    }
    const evidence = readCompatEvidence(root, grant.evidenceId);
    if (!evidence) {
      evidenceErrors.push(`${grant.evidenceId} 证据文件不存在或损坏`);
    } else if (evidence.packageName !== grant.packageName || evidence.to !== grant.to) {
      evidenceErrors.push(
        `${grant.evidenceId} 对应 ${evidence.packageName}@${evidence.to}，与授权 ${grant.packageName}@${grant.to} 不一致`
      );
    }
  }
  if (evidenceErrors.length > 0) {
    return {
      ok: false,
      errors: evidenceErrors,
      warnings: preview.warnings,
      writtenFiles: []
    };
  }
  // 一授权一 run：先做冲突预检，避免写穿一半才拒绝
  const existingRunId = value.oneRunOnly ? readRunState(root)?.runId : undefined;
  if (value.oneRunOnly && value.runId && existingRunId && value.runId !== existingRunId) {
    return {
      ok: false,
      errors: [`授权已绑定 run ${value.runId}，当前 run 是 ${existingRunId}；一授权一 run，请重新授权`],
      warnings: preview.warnings,
      writtenFiles: []
    };
  }
  const written: string[] = [];
  const recordedSamples = preview.samples ?? [];
  try {
    written.push(...writeSampleDiffFiles(root, recordedSamples));
    upgradePolicyWrite(root, value, written);
    releasePolicyWrite(root, value, written);
    familiesWrite(root, value, written);
    risksWrite(root, value, cards, written);
  } catch (error) {
    return {
      ok: false,
      errors: [error instanceof Error ? error.message : String(error)],
      warnings: preview.warnings,
      writtenFiles: written
    };
  }
  // 写穿后再取指纹：授权只对“此刻这套策略”有效
  // 一授权一 run：授权写入时即绑定 run，避免“授权后没落盘”导致 runId 为空、无法证明归属
  const runId = value.runId ?? (value.oneRunOnly ? ensureRun(root, { kind: 'cli', tool: 'authorize' }).runId : null);
  const stamped: AuthorizationV1 = {
    ...value,
    runId,
    static:
      value.static && value.static.sampleDiffRequired && options.sampleAck
        ? { ...value.static, sampleDiffAckAt: (options.now ?? new Date()).toISOString() }
        : value.static,
    binding: { ...value.binding, policyFingerprint: policyFingerprint(root) }
  };
  writeAuthorization(root, stamped);
  written.push('.quality-center/authorization.json');
  appendEvent(root, {
    event: 'authorization.granted',
    authorizationId: stamped.authorizationId,
    runId: stamped.runId,
    grantedBy: stamped.grantedBy,
    terminalPolicy: stamped.terminalPolicy,
    scopes: stamped.scopes,
    crossLine: stamped.upgrade.crossLine.packages.map((item) => `${item.packageName}@${item.to}`),
    dependencyManagement: stamped.upgrade.dependencyManagement.packages.map((item) => item.packageName),
    families:
      (stamped.static?.families.accepted.length ?? 0) +
      (stamped.static?.families.rejected.length ?? 0) +
      (stamped.static?.families.manual.length ?? 0),
    risks: stamped.risks?.accepted.length ?? 0,
    fingerprint: stamped.binding.policyFingerprint
  });
  if (stamped.runId) {
    appendEvent(root, {
      event: 'authorization.bound',
      authorizationId: stamped.authorizationId,
      runId: stamped.runId,
      oneRunOnly: stamped.oneRunOnly,
      grantedBy: stamped.grantedBy
    });
  }
  written.push('.quality-center/authorization-events.jsonl');
  return { ok: true, value: stamped, errors: [], warnings: preview.warnings, writtenFiles: written, samples: recordedSamples };
}

/** 撤销：只改授权状态；已接受风险不会自动撤回，必须显式 revoke（避免审计静默消失） */
export function revokeAuthorization(root: string, by: string): { ok: boolean; error?: string; value?: AuthorizationV1 } {
  const loaded = loadAuthorization(root);
  if (!loaded.exists) {
    return { ok: false, error: '没有授权文件可撤销' };
  }
  if (!loaded.value) {
    return { ok: false, error: '授权文件无效，不能撤销；先修复或删除' };
  }
  if (!by.trim()) {
    return { ok: false, error: '撤销必须记录操作人' };
  }
  const next: AuthorizationV1 = { ...loaded.value, status: 'revoked' };
  writeAuthorization(root, next);
  appendEvent(root, { event: 'authorization.revoked', authorizationId: next.authorizationId, revokedBy: by.trim() });
  return { ok: true, value: next };
}

export function authorizationSummary(value: AuthorizationV1, samples: FamilySample[] = []): string {
  const crossLine = value.upgrade.crossLine.packages.map((item) => `${item.packageName}@${item.to}`).join(', ') || '无';
  const dm = value.upgrade.dependencyManagement.packages.map((item) => item.packageName).join(', ') || '无';
  const families =
    [
      value.static?.families.accepted.length ? `接受 ${value.static.families.accepted.length}` : '',
      value.static?.families.rejected.length ? `拒绝 ${value.static.families.rejected.length}` : '',
      value.static?.families.manual.length ? `人工 ${value.static.families.manual.length}` : ''
    ]
      .filter(Boolean)
      .join(' / ') || '无';
  const lines = [
    `授权 ${value.authorizationId}（${value.grantedBy}，到期 ${value.expiresAt}）`,
    `终态策略：${value.terminalPolicy}；范围：${value.scopes.join(', ')}`,
    `范围覆盖：静态族 ${value.static?.families.accepted.length ?? 0}/${RULE_FAMILY_TABLE.length}；` +
      `dependencyManagement ${value.upgrade.dependencyManagement.packages.length} 个；` +
      `跨大版本 ${value.upgrade.crossLine.packages.length} 个（未列项终态记待授权，不会自动执行）`,
    `跨大版本：${crossLine}`,
    `dependencyManagement：${dm}`,
    `规则族：${families}`,
    `人工阈值：${value.release?.maxManualItems ?? 0}；测试要求：${value.release?.requireTests ?? true}`,
    `密钥：${value.secrets?.rotationConfirmedBy ? '已确认轮换' : '仅报告'}；P0 预接受：${value.risks?.accepted.length ?? 0}`
  ];
  if (samples.length > 0) {
    lines.push('', sampleDiffMarkdown(samples));
  }
  return lines.join('\n');
}
