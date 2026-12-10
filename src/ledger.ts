/**
 * 一本账：把「每个问题现在处在哪一档」算一次，全流程共用。
 *
 * 为什么必须集中算：以前 finalize 自己算可执行/人工、work-queue 自己算批次、面板自己算卡片、
 * 复制给 AI 的正文再算一遍，四处口径靠人肉对齐。只要有一处漏了「已决定保留」，下一轮就把它
 * 重新算成“可执行未处理”——项目于是永远 blocked（nfdh 那 1010 项就是这么卡住的 30 轮）。
 *
 * 设计约束：
 * 1. 分类只在这里做一次（`resolveDisposition`），其他地方只能读结果，不许再写 if/else 补丁；
 * 2. 「保留」是一等公民，而不是“没做完”：决定带依据、决定人、时间和复核期限，能撤销；
 * 3. 每个 issue 必落唯一一档，档与档之间不重叠，合计等于扫描条数（含信息项）。
 */
import * as fs from 'fs';
import * as path from 'path';
import type { Issue } from './model';
import { buildRuleFamilyBacklog, familyIdOfIssue, RULE_FAMILY_TABLE } from './ruleFamilies';
import type { RuleFamilyDecision } from './ruleFamilyState';

export type Disposition =
  | 'informational'
  | 'retained'
  | 'manual'
  | 'awaiting-authorization'
  | 'eligible'
  /** 不在静态账本里：密钥、依赖 CVE 等各有独立流程，不能混进“人工判断” */
  | 'external';

export type RetentionScope = 'family' | 'rule' | 'location';

export interface RetentionDecision {
  id: string;
  scope: RetentionScope;
  /** family=规则族 id；rule=规则名；location=source|rule|file|line */
  target: string;
  /** 登记时该对象还有多少条；只用于账本对账，不参与计算 */
  count: number;
  reason: string;
  decidedBy: string;
  decidedAt: string;
  /** 复核期限；到期后该项自动回到可执行，除非重新登记 */
  reviewBy?: string;
  status: 'active' | 'revoked';
  revokedAt?: string;
  revokedBy?: string;
}

interface RetentionFile {
  schemaVersion?: string;
  updatedAt?: string;
  decisions?: unknown[];
}

const REL = path.join('.quality-center', 'retention-decisions.json');
const SCOPES: RetentionScope[] = ['family', 'rule', 'location'];
const MAX_REASON = 300;

function clean(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

export function retentionFile(root: string): string {
  return path.join(root, REL);
}

function selfDecisions(decisions: RetentionDecision[]): RetentionDecision[] {
  return decisions.filter((item) => item.scope === 'family' && item.target === 'self');
}

export function readRetentionDecisions(root: string): RetentionDecision[] {
  try {
    const raw = JSON.parse(fs.readFileSync(retentionFile(root), 'utf8')) as RetentionFile;
    const list = Array.isArray(raw.decisions) ? raw.decisions : [];
    return list
      .map((value) => sanitizeRetention(value))
      .filter((item): item is RetentionDecision => Boolean(item));
  } catch {
    return [];
  }
}

function sanitizeRetention(value: unknown): RetentionDecision | undefined {
  if (!value || typeof value !== 'object') {
    return undefined;
  }
  const raw = value as Record<string, unknown>;
  const scope = clean(raw.scope, 20) as RetentionScope;
  if (!SCOPES.includes(scope)) {
    return undefined;
  }
  const target = clean(raw.target, 200);
  if (!target) {
    return undefined;
  }
  const status = clean(raw.status, 10) === 'revoked' ? 'revoked' : 'active';
  return {
    id: clean(raw.id, 60) || `ret-${scope}-${target}`.slice(0, 60),
    scope,
    target,
    count: Math.max(0, Math.floor(Number(raw.count ?? 0))),
    reason: clean(raw.reason, MAX_REASON),
    decidedBy: clean(raw.decidedBy, 80) || 'unknown',
    decidedAt: clean(raw.decidedAt, 40) || new Date().toISOString(),
    ...(clean(raw.reviewBy, 40) ? { reviewBy: clean(raw.reviewBy, 40) } : {}),
    status,
    ...(clean(raw.revokedAt, 40) ? { revokedAt: clean(raw.revokedAt, 40) } : {}),
    ...(clean(raw.revokedBy, 80) ? { revokedBy: clean(raw.revokedBy, 80) } : {})
  };
}

function writeRetentionDecisions(root: string, decisions: RetentionDecision[]): void {
  const file = retentionFile(root);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(
    tmp,
    `${JSON.stringify({ schemaVersion: '1', updatedAt: new Date().toISOString(), decisions }, null, 2)}\n`,
    'utf8'
  );
  fs.renameSync(tmp, file);
}

/** 位置键必须和基线对比用同一套，避免“保留登记了但下一轮又冒出来” */
export function locationKeyOf(issue: Issue): string {
  return [issue.source, issue.rule ?? '', issue.packageName ?? '', issue.file ?? '', issue.line ?? 0].join('|');
}

export interface AddRetentionInput {
  scope: RetentionScope;
  target: string;
  count?: number;
  reason: string;
  decidedBy: string;
  reviewBy?: string;
  /** 决策依据来源：gate=决策页 / authorization=授权 / agent=AI 代登记（必须说明依据） */
  source?: 'gate' | 'authorization' | 'agent';
}

export interface AddRetentionResult {
  ok: boolean;
  error?: string;
  decision?: RetentionDecision;
  decisions: RetentionDecision[];
}

export function addRetentionDecision(root: string, input: AddRetentionInput): AddRetentionResult {
  const decisions = readRetentionDecisions(root);
  const scope = input.scope;
  if (!SCOPES.includes(scope)) {
    return { ok: false, error: 'scope 只能是 family/rule/location', decisions };
  }
  const target = clean(input.target, 200);
  if (!target) {
    return { ok: false, error: 'target 必填', decisions };
  }
  const reason = clean(input.reason, MAX_REASON);
  // 「决定保留」不是敷衍按钮：没有依据的保留等于把问题藏起来
  if (reason.length < 6) {
    return {
      ok: false,
      error: '必须写清保留依据（至少 6 个字）：为什么这一类不再修、谁认定的',
      decisions
    };
  }
  if (scope === 'family' && !RULE_FAMILY_TABLE.some((family) => family.id === target)) {
    return {
      ok: false,
      error: `未知规则族：${target}；只能是 ${RULE_FAMILY_TABLE.map((item) => item.id).join('/')}`,
      decisions
    };
  }
  if (scope === 'rule' && !/^[A-Z][A-Z0-9_]*$/.test(target)) {
    return { ok: false, error: 'rule 必须是规则代码（大写字母数字下划线），不是中文描述', decisions };
  }
  const by = clean(input.decidedBy, 80) || 'unknown';
  const reviewBy = clean(input.reviewBy ?? '', 40) || defaultReviewBy();
  const entry: RetentionDecision = {
    id: `ret-${scope}-${target.replace(/[^A-Za-z0-9_-]+/g, '-')}`.slice(0, 60),
    scope,
    target,
    count: Math.max(0, Math.floor(Number(input.count ?? 0))),
    reason,
    decidedBy: by,
    decidedAt: new Date().toISOString(),
    reviewBy,
    status: 'active'
  };
  // 同 scope+target 只保留一条有效决定，避免账本里躺着互相矛盾的两条
  const kept = decisions.filter(
    (item) => !(item.scope === entry.scope && item.target === entry.target && item.status === 'active')
  );
  const next = [...kept, entry];
  writeRetentionDecisions(root, next);
  return { ok: true, decision: entry, decisions: next };
}

function defaultReviewBy(): string {
  const date = new Date();
  date.setMonth(date.getMonth() + 6);
  return date.toISOString();
}

export function revokeRetentionDecision(
  root: string,
  input: { id?: string; scope?: RetentionScope; target?: string; decidedBy: string }
): { ok: boolean; error?: string; decisions: RetentionDecision[] } {
  const decisions = readRetentionDecisions(root);
  const id = clean(input.id, 60);
  const scope = input.scope;
  const target = clean(input.target ?? '', 200);
  if (!id && !(scope && target)) {
    return { ok: false, error: '撤销要给出 id，或 scope+target', decisions };
  }
  const at = new Date().toISOString();
  let hit = 0;
  const next = decisions.map((item) => {
    const matched = id ? item.id === id : item.scope === scope && item.target === target;
    if (!matched || item.status === 'revoked') {
      return item;
    }
    hit += 1;
    return { ...item, status: 'revoked' as const, revokedAt: at, revokedBy: clean(input.decidedBy, 80) || 'unknown' };
  });
  if (hit === 0) {
    return { ok: false, error: '没有匹配的有效保留决定（可能已撤销）', decisions };
  }
  writeRetentionDecisions(root, next);
  return { ok: true, decisions: next };
}

export interface LedgerFamilyRow {
  id: string;
  label: string;
  count: number;
  eligible: number;
  retained: number;
  manual: number;
  awaiting: number;
  /** 该族为什么这样分：人话，直接可展示 */
  why: string;
  retainedReason?: string;
  retainedAt?: string;
  retainedBy?: string;
}

export interface LedgerInput {
  issues: Issue[];
  familyDecisions?: Record<string, RuleFamilyDecision>;
  retention?: RetentionDecision[];
  /** 授权快照里被放行的族；undefined 表示本轮没有可用授权 */
  authorizedFamilies?: string[];
  hasAuthorization?: boolean;
}

export interface LedgerRuleRow {
  family: string;
  rule: string;
  count: number;
  disposition: Disposition;
}

export interface Ledger {
  schemaVersion: '1';
  at: string;
  totals: Record<Disposition, number> & { informational: number };
  families: LedgerFamilyRow[];
  /** 规则级明细：让“部分保留”看得见是哪条规则、多少条 */
  rules: LedgerRuleRow[];
  backlog: { source: string; count: number; rules: { rule: string; count: number }[] }[];
  retention: { active: number; revoked: number; expiringSoon: string[] };
}

function activeRetention(decisions: RetentionDecision[]): RetentionDecision[] {
  const now = Date.now();
  return decisions.filter((item) => {
    if (item.status !== 'active') {
      return false;
    }
    const until = item.reviewBy ? Date.parse(item.reviewBy) : NaN;
    // 复核期限到了就自动回到未处理：保留不能变成永久豁免
    if (Number.isFinite(until) && until < now) {
      return false;
    }
    return true;
  });
}

/**
 * 唯一分类处：先信息项，再逐级匹配保留（location > rule > family），
 * 然后人工族，最后才按授权决定 eligible / awaiting。
 */
export function resolveDisposition(
  issue: Issue,
  input: {
    familyDecisions?: Record<string, RuleFamilyDecision>;
    retention?: RetentionDecision[];
    authorizedFamilies?: string[];
    hasAuthorization?: boolean;
  }
): { disposition: Disposition; familyId?: string; why: string } {
  const familyId = familyIdOfIssue(issue);
  const decision = familyId ? input.familyDecisions?.[familyId] : undefined;
  const family = RULE_FAMILY_TABLE.find((item) => item.id === familyId);
  if (family?.action === 'informational') {
    return { disposition: 'informational', familyId, why: family.reason };
  }
  const retention = input.retention ?? [];
  const rule = String(issue.rule ?? '').toUpperCase();
  const hitLocation = retention.find((item) => item.scope === 'location' && item.target === locationKeyOf(issue));
  if (hitLocation) {
    return { disposition: 'retained', familyId, why: hitLocation.reason };
  }
  const hitRule = retention.find((item) => item.scope === 'rule' && item.target === rule);
  if (hitRule) {
    return { disposition: 'retained', familyId, why: hitRule.reason };
  }
  const hitFamily = retention.find((item) => item.scope === 'family' && item.target === familyId);
  if (hitFamily) {
    return { disposition: 'retained', familyId, why: hitFamily.reason };
  }
  // 整族“不做”等同于决定保留：以前被算成人工，凭空把人工数抬上去
  if (decision?.status === 'rejected') {
    return { disposition: 'retained', familyId, why: '整族已决定不做（' + (decision.note ?? '用户决定') + '）' };
  }
  if (family?.action === 'manual' || decision?.status === 'manual') {
    return { disposition: 'manual', familyId, why: family?.reason ?? '已登记为人工' };
  }
  if (!familyId) {
    const isStatic = ['spotbugs', 'qcsec', 'astgrep', 'checkstyle'].includes(String(issue.source));
    if (!isStatic) {
      return {
        disposition: 'external',
        familyId,
        why: '密钥/CVE 走独立流程，不进静态待修分母'
      };
    }
    return { disposition: 'manual', familyId, why: '不在批量修复清单里，插件没有对应改法' };
  }
  if (input.hasAuthorization && !(input.authorizedFamilies ?? []).includes(familyId)) {
    return {
      disposition: 'awaiting-authorization',
      familyId,
      why: '这一族不在本轮授权清单里，AI 不能自己决定'
    };
  }
  return {
    disposition: 'eligible',
    familyId,
    why: decision?.status === 'accepted' ? '已授权按族批量处理' : '当前策略下可执行'
  };
}

export function buildLedger(input: LedgerInput): Ledger {
  const retention = instructions(input.retention);
  const decisions = input.familyDecisions ?? {};
  const totals: Record<Disposition, number> = {
    informational: 0,
    retained: 0,
    manual: 0,
    'awaiting-authorization': 0,
    eligible: 0,
    external: 0
  };
  const familyRows = new Map<string, LedgerFamilyRow>();
  const ruleRows = new Map<string, LedgerRuleRow>();
  for (const issue of input.issues) {
    const resolved = resolveDisposition(issue, {
      familyDecisions: decisions,
      retention,
      authorizedFamilies: input.authorizedFamilies,
      hasAuthorization: input.hasAuthorization
    });
    totals[resolved.disposition] += 1;
    if (!resolved.familyId) {
      continue;
    }
    const family = RULE_FAMILY_TABLE.find((item) => item.id === resolved.familyId);
    const row =
      familyRows.get(resolved.familyId) ?? {
        id: resolved.familyId,
        label: family?.label ?? resolved.familyId,
        count: 0,
        eligible: 0,
        retained: 0,
        manual: 0,
        awaiting: 0,
        why: resolved.why
      };
    row.count += 1;
    if (resolved.disposition === 'eligible') {
      row.eligible += 1;
    } else if (resolved.disposition === 'retained') {
      row.retained += 1;
      const hit =
        retention.find((item) => item.scope === 'family' && item.target === resolved.familyId) ??
        retention.find((item) => item.scope === 'rule' && item.target === String(issue.rule ?? '').toUpperCase());
      if (hit && !row.retainedReason) {
        row.retainedReason = hit.reason;
        row.retainedAt = hit.decidedAt;
        row.retainedBy = hit.decidedBy;
      } else if (!row.retainedReason && resolved.why) {
        // 整族拒绝这类没有 retention 记录，依据直接用人话的 why，别写成空的“已决定保留”
        row.retainedReason = resolved.why;
      }
    } else if (resolved.disposition === 'manual') {
      row.manual += 1;
    } else if (resolved.disposition === 'awaiting-authorization') {
      row.awaiting += 1;
    }
    familyRows.set(resolved.familyId, row);
    const ruleKey = `${resolved.familyId}|${String(issue.rule ?? '')}`;
    const ruleRow = ruleRows.get(ruleKey) ?? {
      family: resolved.familyId,
      rule: String(issue.rule ?? '(unknown)'),
      count: 0,
      disposition: resolved.disposition
    };
    ruleRow.count += 1;
    // 同一规则若被分成两档（部分按位置保留），取更严格那档，避免低估
    if (severityOrder(resolved.disposition) < severityOrder(ruleRow.disposition)) {
      ruleRow.disposition = resolved.disposition;
    }
    ruleRows.set(ruleKey, ruleRow);
  }
  const expiringSoon = retention
    .filter((item) => {
      const until = item.reviewBy ? Date.parse(item.reviewBy) : NaN;
      return Number.isFinite(until) && until - Date.now() < 30 * 86400_000;
    })
    .map((item) => `${item.scope}:${item.target}（${item.reviewBy?.slice(0, 10)} 到期）`);
  return {
    schemaVersion: '1',
    at: new Date().toISOString(),
    totals,
    families: [...familyRows.values()].sort((a, b) => b.count - a.count),
    rules: [...ruleRows.values()].sort((a, b) => b.count - a.count),
    backlog: buildRuleFamilyBacklog(input.issues).map((item) => ({
      source: item.source,
      count: item.count,
      rules: item.ruleCounts
    })),
    retention: {
      active: retention.length,
      revoked: (input.retention ?? []).filter((item) => item.status === 'revoked').length,
      expiringSoon
    }
  };
}

/** 越小越严格：用于规则级“部分保留”时取最坏档 */
function severityOrder(disposition: Disposition): number {
  switch (disposition) {
    case 'eligible':
      return 0;
    case 'awaiting-authorization':
      return 1;
    case 'manual':
      return 2;
    case 'retained':
      return 3;
    default:
      return 4;
  }
}

function instructions(retention: RetentionDecision[] | undefined): RetentionDecision[] {
  return activeRetention(retention ?? []);
}

export function writeLedger(root: string, ledger: Ledger): string {
  const file = path.join(root, '.quality-center', 'ledger.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(ledger, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, file);
  return path.relative(root, file).split(path.sep).join('/');
}

/** 面板/正文只认这一份：账本比现场旧就明确说旧，不许拿旧数字充当前账 */
export function readLedgerFreshness(
  root: string,
  scanAt: string
): { at: string; stale: boolean; reason?: string } | undefined {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(root, '.quality-center', 'ledger.json'), 'utf8')) as {
      at?: string;
    };
    const at = String(raw.at ?? '');
    if (!at) {
      return undefined;
    }
    const scanMs = Date.parse(scanAt);
    const atMs = Date.parse(at);
    if (Number.isFinite(scanMs) && Number.isFinite(atMs) && scanMs > atMs + 2000) {
      return { at, stale: true, reason: '账本早于最新扫描：等下一次 finalize 刷新' };
    }
    return { at, stale: false };
  } catch {
    return undefined;
  }
}

export function retentionFamilyIds(decisions: RetentionDecision[]): string[] {
  return decisions.filter((item) => item.scope === 'family' && item.status === 'active').map((item) => item.target);
}

/**
 * 给 AI / 面板用的摘要：一句话说清“还欠多少、欠在哪个族、哪些是你已经定过的”。
 *
 * 以前 `quality_next` 只给一句 blockers 文案，AI 只能自己拿 3078 去减，减错的直接后果是
 * 每轮把已决定保留的 1132 项重新算成“可执行未处理”，项目于是永远 blocked。
 */
export interface LedgerBriefFamily {
  id: string;
  label: string;
  count: number;
  eligible: number;
  awaiting: number;
  manual: number;
  retained: number;
}

export interface LedgerBrief {
  at: string;
  totals: Ledger['totals'];
  /** 当前授权下能直接动手的条数（= totals.eligible） */
  actionable: number;
  /** 还等授权的条数：不是“不能做”，是“没有签字不能做” */
  awaiting: number;
  /** 需要人判断的条数 */
  manual: number;
  /** 已经决定保留、本轮不再动的条数：必须单独报，不能混进未完成 */
  retained: number;
  informational: number;
  external: number;
  /** 只列还有可执行/待授权/人工的族，避免把 12 个空族铺给 AI */
  byFamily: LedgerBriefFamily[];
  /** 已决定保留的族：给依据和复核期限，方便“改主意就撤销” */
  retainedFamilies: { id: string; label: string; count: number; reason?: string; reviewBy?: string }[];
  /** 借书的“超额”部分：还有规则没进规则族表，只能逐条处理 */
  backlog: { source: string; count: number }[];
}

export function briefLedger(ledger: Ledger, options: { top?: number; retention?: RetentionDecision[] } = {}): LedgerBrief {
  const top = Math.max(1, options.top ?? 10);
  const active = activeRetention(options.retention ?? []);
  const byFamily = ledger.families
    .filter((row) => row.eligible + row.awaiting + row.manual > 0)
    .slice(0, top)
    .map((row) => ({
      id: row.id,
      label: row.label,
      count: row.count,
      eligible: row.eligible,
      awaiting: row.awaiting,
      manual: row.manual,
      retained: row.retained
    }));
  const retainedFamilies = ledger.families
    .filter((row) => row.retained > 0)
    .slice(0, top)
    .map((row) => {
      const hit = active.find((item) => item.scope === 'family' && item.target === row.id);
      return {
        id: row.id,
        label: row.label,
        count: row.retained,
        ...(row.retainedReason || hit?.reason ? { reason: row.retainedReason ?? hit?.reason } : {}),
        ...(hit?.reviewBy ? { reviewBy: hit.reviewBy } : {})
      };
    });
  return {
    at: ledger.at,
    totals: ledger.totals,
    actionable: ledger.totals.eligible,
    awaiting: ledger.totals['awaiting-authorization'],
    manual: ledger.totals.manual,
    retained: ledger.totals.retained,
    informational: ledger.totals.informational,
    external: ledger.totals.external,
    byFamily,
    retainedFamilies,
    backlog: ledger.backlog.map((item) => ({ source: item.source, count: item.count }))
  };
}

/** 读盘上的账本；损坏就当没有，绝不拿半份账本当当前账 */
export function readLedger(root: string): Ledger | undefined {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(root, '.quality-center', 'ledger.json'), 'utf8')) as Ledger;
    return raw && raw.totals && Array.isArray(raw.families) ? raw : undefined;
  } catch {
    return undefined;
  }
}

export function readLedgerBrief(
  root: string,
  options: { top?: number } = {}
): (LedgerBrief & { stale?: boolean; staleReason?: string }) | undefined {
  const ledger = readLedger(root);
  if (!ledger) {
    return undefined;
  }
  let stale: { stale: boolean; reason?: string } | undefined;
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(root, '.quality-center', 'final-report.json'), 'utf8')) as {
      scanAt?: string;
    };
    stale = raw.scanAt ? readLedgerFreshness(root, String(raw.scanAt)) : undefined;
  } catch {
    stale = undefined;
  }
  return {
    ...briefLedger(ledger, { top: options.top, retention: readRetentionDecisions(root) }),
    ...(stale?.stale ? { stale: true, staleReason: stale.reason } : {})
  };
}

export const __testing = { selfDecisions, sanitizeRetention };
