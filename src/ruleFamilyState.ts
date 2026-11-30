import * as fs from 'fs';
import * as path from 'path';
import { isRuleFamilyId, ruleFamilyIds } from './ruleFamilies';

export type RuleFamilyDecisionStatus = 'accepted' | 'rejected' | 'manual';

export interface RuleFamilyDecision {
  status: RuleFamilyDecisionStatus;
  decidedBy?: string;
  decidedAt?: string;
  note?: string;
}

interface RuleFamilyDecisionFile {
  schemaVersion?: string;
  families?: Record<string, RuleFamilyDecision>;
}

const REL = path.join('.quality-center', 'rule-family-decisions.json');
const STATUSES: RuleFamilyDecisionStatus[] = ['accepted', 'rejected', 'manual'];

function clean(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

export function readRuleFamilyDecisions(root: string): Record<string, RuleFamilyDecision> {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(root, REL), 'utf8')) as RuleFamilyDecisionFile;
    const result: Record<string, RuleFamilyDecision> = {};
    for (const [familyId, value] of Object.entries(raw.families ?? {})) {
      if (!value || !STATUSES.includes(value.status as RuleFamilyDecisionStatus)) {
        continue;
      }
      result[familyId] = {
        status: value.status,
        decidedBy: clean(value.decidedBy, 80) || undefined,
        decidedAt: clean(value.decidedAt, 40) || undefined,
        note: clean(value.note, 300) || undefined
      };
    }
    return result;
  } catch {
    return {};
  }
}

export function writeRuleFamilyDecision(
  root: string,
  familyId: string,
  status: RuleFamilyDecisionStatus,
  options: { decidedBy?: string; note?: string } = {}
): Record<string, RuleFamilyDecision> {
  const current = readRuleFamilyDecisions(root);
  current[familyId] = {
    status,
    decidedBy: clean(options.decidedBy, 80) || undefined,
    decidedAt: new Date().toISOString(),
    note: clean(options.note, 300) || undefined
  };
  const file = path.join(root, REL);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(
    tmp,
    `${JSON.stringify({ schemaVersion: '1', updatedAt: new Date().toISOString(), families: current }, null, 2)}\n`,
    'utf8'
  );
  fs.renameSync(tmp, file);
  return current;
}

/**
 * 校验并写入族决定：只接受当前规则表里的 familyId，未知 ID（含 backlog 规则名）不落盘。
 * 返回结构给 MCP 直接映射成 isError，便于调用方区分“写失败”与“写成功但覆盖旧决定”。
 */
export function applyRuleFamilyDecision(
  root: string,
  familyId: string,
  status: RuleFamilyDecisionStatus,
  options: { decidedBy?: string; note?: string } = {}
):
  | { ok: true; decisions: Record<string, RuleFamilyDecision> }
  | { ok: false; error: string; validFamilyIds: string[]; decisions: Record<string, RuleFamilyDecision> } {
  const decisions = readRuleFamilyDecisions(root);
  if (!STATUSES.includes(status)) {
    return { ok: false, error: 'status 只能是 accepted/rejected/manual', validFamilyIds: ruleFamilyIds(), decisions };
  }
  if (!familyId) {
    return { ok: false, error: 'familyId 必填', validFamilyIds: ruleFamilyIds(), decisions };
  }
  if (!isRuleFamilyId(familyId)) {
    return {
      ok: false,
      error: `未知 familyId：${familyId}。未命中规则表的规则属于 backlog，不能登记成族决定`,
      validFamilyIds: ruleFamilyIds(),
      decisions
    };
  }
  return { ok: true, decisions: writeRuleFamilyDecision(root, familyId, status, options) };
}
