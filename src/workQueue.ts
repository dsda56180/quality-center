/**
 * 一次性授权 → 可执行工作队列。
 *
 * 授权只回答“允许做什么”；真正做完没有由 eligible 计数回答。这里把授权范围内
 * 的静态族与已授权 DM 拆成有 batchId 的批次，next 每次只推一个批次；批次结果
 * 必须带证据写回，只有 verified 才从队列扣除。
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { AuthorizationV1, dependencyManagementGranted, isAuthorizationActive, loadAuthorization } from './authorization';
import { Issue } from './model';
import { RULE_FAMILY_TABLE, buildRuleFamilies } from './ruleFamilies';
import { readRuleFamilyDecisions } from './ruleFamilyState';
import { readIssues, readUpgradePlan } from './upgradePlanFile';

export const WORK_QUEUE_REL = path.join('.quality-center', 'work-queue.json');
export const BATCH_RESULTS_REL = path.join('.quality-center', 'batch-results.jsonl');
const AUTH_EVENTS_REL = path.join('.quality-center', 'authorization-events.jsonl');

export type WorkItemStatus = 'queued' | 'running' | 'fixed' | 'verified' | 'failed' | 'skipped';
export type WorkBatchStatus = 'queued' | 'running' | 'verified' | 'failed';

export interface WorkItem {
  id: string;
  kind: 'static' | 'dependency-management' | 'upgrade';
  family?: string;
  packageName?: string;
  from?: string;
  to?: string;
  file?: string;
  line?: number;
  rule?: string;
  message?: string;
  status: WorkItemStatus;
  attempts: number;
  evidence: string[];
}

export interface WorkBatch {
  batchId: string;
  kind: WorkItem['kind'];
  family?: string;
  label: string;
  sampleDiffId?: string;
  itemIds: string[];
  size: number;
  status: WorkBatchStatus;
  attempts: number;
  startedAt?: string;
  evidence: string[];
}

export interface WorkQueue {
  schemaVersion: '1';
  authorizationId: string;
  runId: string | null;
  generatedAt: string;
  batches: WorkBatch[];
  items: WorkItem[];
}

export interface BatchResultInput {
  status: 'verified' | 'failed' | 'fixed';
  evidence?: string[];
  items?: { id: string; status?: WorkItemStatus; evidence?: string[] }[];
}

function fileOf(root: string, issue: Issue): string | undefined {
  if (!issue.file) {
    return undefined;
  }
  const relative = path.relative(root, issue.file);
  return relative.startsWith('..') ? issue.file : relative;
}

function itemId(kind: string, parts: (string | number | undefined)[]): string {
  const text = [kind, ...parts].map((part) => String(part ?? '')).join('|');
  return `${kind === 'static' ? 's' : kind === 'dependency-management' ? 'dm' : 'up'}-${crypto
    .createHash('sha256')
    .update(text)
    .digest('hex')
    .slice(0, 10)}`;
}

function staticItems(root: string, issues: Issue[], value: AuthorizationV1): WorkItem[] {
  const accepted = new Set(value.static?.families.accepted ?? []);
  if (accepted.size === 0) {
    return [];
  }
  const summaries = buildRuleFamilies(issues, readRuleFamilyDecisions(root));
  const items: WorkItem[] = [];
  for (const family of RULE_FAMILY_TABLE) {
    if (!accepted.has(family.id)) {
      continue;
    }
    // 定义本身要求纯人工的族，即使授权里误列 accepted 也不得入队
    if (!['batch-auto', 'batch-confirm', 'group-auto-manual'].includes(family.action)) {
      continue;
    }
    const summary = summaries.find((item) => item.id === family.id);
    if (!summary || summary.count === 0) {
      continue;
    }
    const matched = issues.filter(
      (issue) => issue.source === family.source && family.rules.includes(issue.rule)
    );
    for (const issue of matched) {
      const id = itemId('static', [issue.source, issue.file, issue.line, issue.rule, issue.message]);
      if (items.some((item) => item.id === id)) {
        // 同一问题可能命中多个族的规则；只入队一次，避免账本重复计数
        continue;
      }
      items.push({
        id,
        kind: 'static',
        family: family.id,
        file: fileOf(root, issue),
        line: issue.line,
        rule: issue.rule,
        message: issue.message.slice(0, 160),
        status: 'queued',
        attempts: 0,
        evidence: []
      });
    }
  }
  return items;
}

function dmItems(root: string, value: AuthorizationV1): WorkItem[] {
  let plan;
  try {
    plan = readUpgradePlan(root);
  } catch {
    return [];
  }
  return (plan.skipped ?? [])
    .filter(
      (item) =>
        item.decision === 'policy-denied' && dependencyManagementGranted(value, item.packageName)
    )
    .map((item) => ({
      id: itemId('dependency-management', [item.packageName, item.fixedVersion]),
      kind: 'dependency-management' as const,
      packageName: item.packageName,
      from: item.installedVersion,
      to: item.fixedVersion,
      status: 'queued' as const,
      attempts: 0,
      evidence: []
    }));
}

function chunk<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }
  return chunks;
}

/** 纯构建：不写文件。只覆盖当前授权真正允许、且尚未验证的项。 */
export function buildWorkQueue(root: string): WorkQueue | undefined {
  const authorization = loadAuthorization(root);
  if (!authorization.exists || !isAuthorizationActive(authorization) || !authorization.value) {
    return undefined;
  }
  const value = authorization.value;
  const scopes = new Set(value.scopes);
  const wantsStatic = scopes.has('all') || scopes.has('static');
  const wantsUpgrade = scopes.has('all') || scopes.has('upgrade');
  const issues = readIssues(root);
  const maxBatch = Math.max(1, value.static?.maxBatch ?? 50);
  const items = [
    ...(wantsStatic ? staticItems(root, issues, value) : []),
    ...(wantsUpgrade ? dmItems(root, value) : [])
  ];
  const batches: WorkBatch[] = [];

  for (const family of RULE_FAMILY_TABLE) {
    const familyItems = items.filter((item) => item.kind === 'static' && item.family === family.id);
    for (const [index, part] of chunk(familyItems, maxBatch).entries()) {
      batches.push({
        batchId: `b-static-${family.id}-${String(index + 1).padStart(2, '0')}`,
        kind: 'static',
        family: family.id,
        label: `${family.label}（${part.length} 项）`,
        sampleDiffId: `sample-${family.id}`,
        itemIds: part.map((item) => item.id),
        size: part.length,
        status: 'queued',
        attempts: 0,
        evidence: []
      });
    }
  }

  const dependencyItems = items.filter((item) => item.kind === 'dependency-management');
  if (dependencyItems.length > 0) {
    batches.push({
      batchId: 'b-dependency-management-01',
      kind: 'dependency-management',
      label: `dependencyManagement 版本锁定（${dependencyItems.length} 项）`,
      itemIds: dependencyItems.map((item) => item.id),
      size: dependencyItems.length,
      status: 'queued',
      attempts: 0,
      evidence: []
    });
  }

  return {
    schemaVersion: '1',
    authorizationId: value.authorizationId,
    runId: value.runId ?? null,
    generatedAt: new Date().toISOString(),
    batches,
    items
  };
}

export function readWorkQueue(root: string): WorkQueue | undefined {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(root, WORK_QUEUE_REL), 'utf8')) as WorkQueue;
    if (parsed.schemaVersion !== '1' || !Array.isArray(parsed.batches) || !Array.isArray(parsed.items)) {
      return undefined;
    }
    return parsed;
  } catch {
    return undefined;
  }
}

export function writeWorkQueue(root: string, queue: WorkQueue): string {
  const file = path.join(root, WORK_QUEUE_REL);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(queue, null, 2)}\n`, 'utf8');
  return file;
}

/**
 * 同一授权/同一 run 复用已有队列，保留批次进度；授权变化则重建。
 * next/CLI 都可调用，幂等。
 */
export function ensureWorkQueue(root: string): WorkQueue | undefined {
  const fresh = buildWorkQueue(root);
  if (!fresh) {
    return undefined;
  }
  const existing = readWorkQueue(root);
  if (existing && existing.authorizationId === fresh.authorizationId && existing.runId === fresh.runId) {
    // 同一授权/run 内复扫会改变项集合：按 id 保留已执行进度，不能整表重置
    for (const item of fresh.items) {
      const previous = existing.items.find((entry) => entry.id === item.id);
      if (previous) {
        item.status = previous.status;
        item.attempts = previous.attempts;
        item.evidence = previous.evidence;
      }
    }
    for (const batch of fresh.batches) {
      const previous = existing.batches.find((entry) => entry.batchId === batch.batchId);
      if (previous) {
        batch.status = previous.status;
        batch.attempts = previous.attempts;
        batch.startedAt = previous.startedAt;
        batch.evidence = previous.evidence;
      }
    }
    const same =
      existing.items.length === fresh.items.length &&
      existing.items.every((item, index) => item.id === fresh.items[index].id) &&
      existing.batches.length === fresh.batches.length &&
      existing.batches.every((batch, index) => batch.batchId === fresh.batches[index].batchId);
    if (same) {
      return existing;
    }
    writeWorkQueue(root, fresh);
    return fresh;
  }
  writeWorkQueue(root, fresh);
  return fresh;
}

export function nextBatch(queue: WorkQueue): WorkBatch | undefined {
  return queue.batches.find((batch) => batch.status === 'queued' || batch.status === 'running');
}

export function failedBatch(queue: WorkQueue): WorkBatch | undefined {
  return queue.batches.find((batch) => batch.status === 'failed');
}

export function queueSummary(queue: WorkQueue): {
  total: number;
  verified: number;
  failed: number;
  remaining: number;
  batches: number;
  remainingBatches: number;
} {
  const verified = queue.items.filter((item) => item.status === 'verified' || item.status === 'skipped').length;
  const failed = queue.items.filter((item) => item.status === 'failed').length;
  return {
    total: queue.items.length,
    verified,
    failed,
    remaining: queue.items.length - verified - failed,
    batches: queue.batches.length,
    remainingBatches: queue.batches.filter((batch) => batch.status !== 'verified').length
  };
}

export function appendBatchResultRecord(
  root: string,
  record: Record<string, unknown>
): void {
  const file = path.join(root, BATCH_RESULTS_REL);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), ...record })}\n`, 'utf8');
}

export function appendAuthorizationEvent(root: string, payload: Record<string, unknown>): void {
  const file = path.join(root, AUTH_EVENTS_REL);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), ...payload })}\n`, 'utf8');
}

/** 只读批次历史；queue 重建后仍保留“哪批做过、证据是什么”。 */
export function readBatchResults(root: string): Record<string, unknown>[] {
  const file = path.join(root, BATCH_RESULTS_REL);
  if (!fs.existsSync(file)) {
    return [];
  }
  return fs
    .readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as Record<string, unknown>];
      } catch {
        return [];
      }
    });
}

/** 已验证批次的项数（同一 batchId 取最后一次 verified），用于终态 fixed 账本。 */
export function verifiedBatchItemCount(root: string): number {
  const byBatch = new Map<string, number>();
  for (const record of readBatchResults(root)) {
    if (record.status !== 'verified' || typeof record.batchId !== 'string') {
      continue;
    }
    byBatch.set(record.batchId, Number(record.itemCount ?? 0));
  }
  return [...byBatch.values()].reduce((sum, count) => sum + count, 0);
}

/** 批次第一次被 next 推出时记 running + batch-start，避免“做了但事件流里没有”。 */
export function recordBatchStart(root: string, batchId: string): boolean {
  const queue = readWorkQueue(root);
  if (!queue) {
    return false;
  }
  const batch = queue.batches.find((item) => item.batchId === batchId);
  if (!batch || batch.status === 'verified' || batch.status === 'failed') {
    return false;
  }
  if (batch.status === 'running' && batch.startedAt) {
    return false;
  }
  batch.status = 'running';
  batch.startedAt = new Date().toISOString();
  queue.generatedAt = batch.startedAt;
  writeWorkQueue(root, queue);
  appendAuthorizationEvent(root, {
    event: 'authorization.batch-start',
    authorizationId: queue.authorizationId,
    runId: queue.runId,
    batchId,
    kind: batch.kind,
    family: batch.family,
    itemCount: batch.size
  });
  return true;
}

export function recordBatchResult(
  root: string,
  batchId: string,
  input: BatchResultInput
): { ok: boolean; error?: string; queue?: WorkQueue } {
  const queue = readWorkQueue(root);
  if (!queue) {
    return { ok: false, error: '没有工作队列；先运行 quality_work_queue 生成' };
  }
  const batch = queue.batches.find((item) => item.batchId === batchId);
  if (!batch) {
    return { ok: false, error: `未知批次 ${batchId}` };
  }
  if (batch.status === 'verified') {
    return { ok: false, error: `批次 ${batchId} 已验证，不能重复写结果` };
  }
  const evidence = (input.evidence ?? []).filter((item) => item.trim().length > 0);
  if (input.status === 'verified' && evidence.length === 0) {
    return { ok: false, error: 'verified 必须带证据（构建/复扫/文件清单），不能只写“修好了”' };
  }
  batch.status = input.status === 'fixed' ? 'running' : input.status;
  batch.attempts += 1;
  batch.evidence.push(...evidence);
  const overrides = new Map((input.items ?? []).map((item) => [item.id, item]));
  for (const id of batch.itemIds) {
    const item = queue.items.find((entry) => entry.id === id);
    if (!item) {
      continue;
    }
    const override = overrides.get(id);
    item.status =
      override?.status ??
      (input.status === 'verified' ? 'verified' : input.status === 'failed' ? 'failed' : 'fixed');
    item.attempts += 1;
    item.evidence.push(...evidence, ...(override?.evidence ?? []));
  }
  if (input.status === 'verified') {
    const unresolved = queue.items.filter(
      (item) => batch.itemIds.includes(item.id) && item.status !== 'verified' && item.status !== 'skipped'
    );
    if (unresolved.length > 0) {
      batch.status = 'failed';
      batch.evidence.push(`整批结论被降级为 failed：仍有 ${unresolved.length} 项未 verified`);
    }
  }
  queue.generatedAt = new Date().toISOString();
  writeWorkQueue(root, queue);
  appendBatchResultRecord(root, {
    event: 'batch.result',
    authorizationId: queue.authorizationId,
    runId: queue.runId,
    batchId,
    kind: batch.kind,
    family: batch.family,
    status: input.status,
    batchStatus: batch.status,
    itemCount: batch.size,
    itemIds: batch.itemIds,
    evidence
  });
  appendAuthorizationEvent(root, {
    event: 'authorization.batch-result',
    authorizationId: queue.authorizationId,
    runId: queue.runId,
    batchId,
    status: input.status,
    itemCount: batch.size,
    evidenceCount: evidence.length
  });
  return { ok: true, queue };
}

export function workQueueMarkdown(queue: WorkQueue): string {
  const summary = queueSummary(queue);
  const lines = [
    `授权 ${queue.authorizationId} / run ${queue.runId ?? '未绑定'}`,
    `批次 ${summary.batches} 个，剩余 ${summary.remainingBatches} 个；项 ${summary.total} 条，已验证 ${summary.verified}，失败 ${summary.failed}`
  ];
  for (const batch of queue.batches) {
    lines.push(`- [${batch.status}] ${batch.batchId} ${batch.label}`);
  }
  return lines.join('\n');
}
