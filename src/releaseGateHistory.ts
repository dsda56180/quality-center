/**
 * 门禁决策历史：final-report.json 只保留最后一次结论，团队无法回答
 * “上次为什么过、这次为什么不过”。这里只追加不可变小记录，不替代当前报告。
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import type { ReleaseResult } from './releaseGate';

export const RELEASE_GATE_HISTORY = path.join('.quality-center', 'release-gate-history.jsonl');
/** 只提示、不自动删除：历史是审计证据，裁剪必须由人显式决定。 */
export const RELEASE_GATE_HISTORY_WARN_AT = 500;

export interface ReleaseGateHistoryEntry {
  id: string;
  at: string;
  decision: ReleaseResult['decision'];
  freshness: 'current' | 'stale';
  checkSummary: { pass: number; fail: number; waived: number; total: number };
  whyNotPass: string[];
  waived: number;
  basis: {
    finalizedAt?: string;
    commit?: string;
    gitStatusHash?: string;
    pomHash?: string;
  };
  evidence?: Record<string, string>;
}

function entryId(release: ReleaseResult): string {
  return crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        decision: release.decision,
        basis: release.basis?.inputs ?? null,
        evidence: release.evidence ?? null
      })
    )
    .digest('hex');
}

export function readReleaseGateHistory(root: string, limit = 20): ReleaseGateHistoryEntry[] {
  const file = path.join(root, RELEASE_GATE_HISTORY);
  if (!fs.existsSync(file)) {
    return [];
  }
  const entries: ReleaseGateHistoryEntry[] = [];
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (!line.trim()) {
      continue;
    }
    try {
      const parsed = JSON.parse(line) as ReleaseGateHistoryEntry;
      if (parsed && typeof parsed.id === 'string' && parsed.decision) {
        entries.push(parsed);
      }
    } catch {
      // 坏行不影响后续记录；历史只用于展示，不作为放行证据
    }
  }
  const safeLimit = Number.isFinite(limit) && limit > 0 ? Math.min(500, Math.floor(limit)) : 20;
  return entries.slice(-safeLimit).reverse();
}

export interface ReleaseGateHistoryStats {
  count: number;
  warnAt: number;
  warning?: string;
}

/**
 * 统计全部可解析记录，而不是只数本次 show 的最近 N 条。
 * 超阈值只给出裁剪提示，不自动删文件，避免破坏 append-only 审计链。
 */
export function releaseGateHistoryStats(root: string): ReleaseGateHistoryStats {
  const file = path.join(root, RELEASE_GATE_HISTORY);
  if (!fs.existsSync(file)) {
    return { count: 0, warnAt: RELEASE_GATE_HISTORY_WARN_AT };
  }
  let count = 0;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (!line.trim()) {
      continue;
    }
    try {
      const parsed = JSON.parse(line) as ReleaseGateHistoryEntry;
      if (parsed && typeof parsed.id === 'string' && parsed.decision) {
        count += 1;
      }
    } catch {
      // 坏行不计数；读取时同样忽略
    }
  }
  return {
    count,
    warnAt: RELEASE_GATE_HISTORY_WARN_AT,
    ...(count >= RELEASE_GATE_HISTORY_WARN_AT
      ? {
          warning: `门禁历史已有 ${count} 条（阈值 ${RELEASE_GATE_HISTORY_WARN_AT}）；只提示不自动删除，请由人决定归档或裁剪`
        }
      : {})
  };
}

export function appendReleaseGateHistory(
  root: string,
  release: ReleaseResult,
  now: Date = new Date()
): ReleaseGateHistoryEntry | undefined {
  const id = entryId(release);
  const last = readReleaseGateHistory(root, 50);
  if (last.some((item) => item.id === id)) {
    return undefined;
  }
  const checks = Array.isArray(release.checks) ? release.checks : [];
  const entry: ReleaseGateHistoryEntry = {
    id,
    at: now.toISOString(),
    decision: release.decision,
    freshness: 'current',
    checkSummary: {
      pass: checks.filter((item) => item.status === 'pass').length,
      fail: checks.filter((item) => item.status === 'fail').length,
      waived: checks.filter((item) => item.status === 'waived').length,
      total: checks.length
    },
    whyNotPass: Array.isArray(release.whyNotPass) ? release.whyNotPass.map(String) : [],
    waived: Array.isArray(release.waived) ? release.waived.length : 0,
    basis: {
      ...(release.basis?.finalizedAt ? { finalizedAt: release.basis.finalizedAt } : {}),
      ...(release.basis?.inputs?.gitHead ? { commit: release.basis.inputs.gitHead } : {}),
      ...(release.basis?.inputs?.gitStatusHash
        ? { gitStatusHash: release.basis.inputs.gitStatusHash }
        : {}),
      ...(release.basis?.inputs?.pomHash ? { pomHash: release.basis.inputs.pomHash } : {})
    },
    ...(release.evidence
      ? {
          evidence: {
            build: release.evidence.build,
            tests: release.evidence.tests,
            scan: release.evidence.scan,
            fixes: release.evidence.fixes
          }
        }
      : {})
  };
  const file = path.join(root, RELEASE_GATE_HISTORY);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify(entry)}\n`, 'utf8');
  return entry;
}
