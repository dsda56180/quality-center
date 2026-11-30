import * as fs from 'fs';
import * as path from 'path';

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
