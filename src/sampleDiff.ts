/**
 * 静态规则族样本 diff：批量授权前先看 3 条真实位置，避免“整族盲批”。
 * 这里不生成自动改法；只把问题与建议呈现给人确认，具体修改仍由 AI 按批执行。
 */
import * as fs from 'fs';
import * as path from 'path';
import { readIssues } from './upgradePlanFile';
import { RULE_FAMILY_TABLE } from './ruleFamilies';

export interface SampleIssue {
  file?: string;
  line?: number;
  rule: string;
  message: string;
}

export interface FamilySample {
  familyId: string;
  label: string;
  count: number;
  sampleSize: number;
  items: SampleIssue[];
}

export function buildSampleDiffs(root: string, accepted: string[]): FamilySample[] {
  const issues = readIssues(root);
  const out: FamilySample[] = [];
  for (const family of RULE_FAMILY_TABLE) {
    if (!accepted.includes(family.id)) {
      continue;
    }
    const matched = issues.filter((issue) => issue.source === family.source && family.rules.includes(issue.rule));
    if (matched.length === 0) {
      continue;
    }
    out.push({
      familyId: family.id,
      label: family.label,
      count: matched.length,
      sampleSize: Math.min(3, matched.length),
      items: matched.slice(0, 3).map((issue) => ({
        file: issue.file ? path.relative(root, issue.file) : undefined,
        line: issue.line,
        rule: issue.rule,
        message: issue.message.slice(0, 160)
      }))
    });
  }
  return out;
}

/** 写 .quality-center/sample-diff/<family>.json；返回相对路径 */
export function writeSampleDiffFiles(root: string, samples: FamilySample[]): string[] {
  const written: string[] = [];
  const dir = path.join(root, '.quality-center', 'sample-diff');
  fs.mkdirSync(dir, { recursive: true });
  for (const sample of samples) {
    const file = path.join(dir, `${sample.familyId}.json`);
    fs.writeFileSync(
      file,
      `${JSON.stringify({ generatedAt: new Date().toISOString(), ...sample }, null, 2)}\n`,
      'utf8'
    );
    written.push(path.relative(root, file));
  }
  return written;
}

export function sampleDiffMarkdown(samples: FamilySample[]): string {
  if (samples.length === 0) {
    return '样本 diff：无（未接受任何有问题的规则族）';
  }
  const lines = [`样本 diff：${samples.length} 个族，每族最多 3 条`];
  for (const sample of samples) {
    lines.push(`- ${sample.familyId}（${sample.label}，共 ${sample.count} 项）`);
    for (const item of sample.items) {
      lines.push(`  ${item.file ?? '(无文件)'}:${item.line ?? '?'} ${item.rule} ${item.message}`);
    }
  }
  return lines.join('\n');
}
