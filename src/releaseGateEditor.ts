/**
 * 面板结构化豁免编辑器的服务端实现。
 *
 * 面板只负责收集字段和展示 diff；合法性、证据绑定、covers 去重与最终写盘
 * 都由这里用与 CLI `release-gate validate` 相同的校验器完成，避免出现第二套口径。
 */
import * as fs from 'fs';
import * as path from 'path';
import {
  readReleaseGateConfig,
  RELEASE_GATE_FILE,
  RELEASE_WAIVER_CONTROLS,
  RELEASE_WAIVER_REASONS,
  writeReleaseGateConfig,
  type ReleaseCheck,
  type ReleaseEvidence,
  type ReleaseGateConfig,
  type ReleaseWaiver
} from './releaseGate';
import {
  RELEASE_WAIVABLE_CHECKS,
  validateReleaseGateDocument,
  type GateSetupIssue
} from './releaseGateSetup';

const CHECK_LABELS: Record<string, string> = {
  high: 'High 漏洞',
  awaiting: '待授权',
  manual: '人工判断',
  'unavailable-fix': '不可用修复版本',
  'accepted-risk': '已接受风险',
  'jdk-blocked': 'JDK 阻断'
};

const HARD_CHECKS: Array<{ id: string; label: string }> = [
  { id: 'facts', label: '计数事实源' },
  { id: 'build', label: '构建' },
  { id: 'build-fresh', label: '构建新鲜度' },
  { id: 'tests', label: '测试' },
  { id: 'eligible', label: '可执行未完成' },
  { id: 'secrets', label: '密钥' },
  { id: 'critical', label: 'Critical 漏洞' },
  { id: 'cve-fresh', label: 'CVE 证据新鲜度' }
];

export interface ReleaseWaiverEditorCheck {
  id: string;
  label: string;
  status: ReleaseCheck['status'];
  actual: ReleaseCheck['actual'];
  limit?: ReleaseCheck['limit'];
  detail: string;
  waivable: boolean;
}

export interface ReleaseWaiverEditorState {
  file: string;
  exists: boolean;
  enabled: boolean;
  schemaVersion: '1' | '2';
  errors: string[];
  waivers: ReleaseWaiver[];
  evidence?: ReleaseEvidence;
  evidenceSource?: 'final-report' | 'config';
  checks: ReleaseWaiverEditorCheck[];
  hardChecks: Array<{ id: string; label: string }>;
  waivableChecks: string[];
  reasons: string[];
  controls: string[];
}

export interface ReleaseWaiverDraftInput {
  /** 0-based 现有 waiver 下标；不传表示新增。 */
  index?: number;
  waiver: ReleaseWaiver;
}

export interface ReleaseWaiverPreviewResult {
  ok: boolean;
  saved: boolean;
  errors: string[];
  warnings: string[];
  diff: string[];
  waiver?: ReleaseWaiver;
}

function readFinalRelease(root: string): {
  checks?: ReleaseCheck[];
  evidence?: ReleaseEvidence;
} {
  const file = path.join(root, '.quality-center', 'final-report.json');
  if (!fs.existsSync(file)) {
    return {};
  }
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    const release = raw.release as Record<string, unknown> | undefined;
    if (!release || typeof release !== 'object') {
      return {};
    }
    const checks = Array.isArray(release.checks)
      ? (release.checks as ReleaseCheck[]).filter(
          (item) =>
            item &&
            typeof item.id === 'string' &&
            typeof item.status === 'string' &&
            'actual' in item
        )
      : undefined;
    const evidence = release.evidence as ReleaseEvidence | undefined;
    if (
      evidence &&
      typeof evidence.build === 'string' &&
      typeof evidence.tests === 'string' &&
      typeof evidence.scan === 'string' &&
      typeof evidence.fixes === 'string'
    ) {
      return { checks, evidence };
    }
    return { checks };
  } catch {
    return {};
  }
}

function checkList(finalChecks?: ReleaseCheck[]): ReleaseWaiverEditorCheck[] {
  return RELEASE_WAIVABLE_CHECKS.map((id) => {
    const existing = finalChecks?.find((item) => item.id === id);
    return {
      id,
      label: existing?.label ?? CHECK_LABELS[id] ?? id,
      status: existing?.status ?? 'fail',
      actual: existing?.actual ?? 0,
      ...(existing?.limit !== undefined ? { limit: existing.limit } : {}),
      detail: existing?.detail ?? '',
      waivable: true
    };
  });
}

export function readReleaseWaiverEditor(root: string): ReleaseWaiverEditorState {
  const config = readReleaseGateConfig(root);
  const final = readFinalRelease(root);
  const lastEvidence = config.value.waivers.find((item) => item.evidence)?.evidence;
  return {
    file: path.join(root, RELEASE_GATE_FILE),
    exists: config.exists,
    enabled: config.value.enabled,
    schemaVersion: config.value.schemaVersion,
    errors: config.errors,
    waivers: config.value.waivers,
    ...(final.evidence
      ? { evidence: final.evidence, evidenceSource: 'final-report' as const }
      : lastEvidence
        ? { evidence: lastEvidence, evidenceSource: 'config' as const }
        : {}),
    checks: checkList(final.checks),
    hardChecks: HARD_CHECKS,
    waivableChecks: [...RELEASE_WAIVABLE_CHECKS],
    reasons: [...RELEASE_WAIVER_REASONS],
    controls: [...RELEASE_WAIVER_CONTROLS]
  };
}

function describeIssue(item: GateSetupIssue): string {
  return item.fix ? `${item.code}: ${item.message}（${item.fix}）` : `${item.code}: ${item.message}`;
}

function normalizeDate(value: string): string {
  const text = String(value ?? '').trim();
  if (!text) {
    return '';
  }
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : text;
}

function normalizeWaiver(input: ReleaseWaiver): ReleaseWaiver {
  const check = String(input.check ?? '').trim();
  const covers = Array.isArray(input.covers)
    ? Array.from(
        new Set(
          input.covers
            .map((item) => String(item ?? '').trim())
            .filter((item) => item && item !== check)
        )
      )
    : [];
  const evidence =
    input.evidence &&
    typeof input.evidence.build === 'string' &&
    typeof input.evidence.tests === 'string' &&
    typeof input.evidence.scan === 'string' &&
    typeof input.evidence.fixes === 'string'
      ? {
          build: input.evidence.build,
          tests: input.evidence.tests,
          scan: input.evidence.scan,
          fixes: input.evidence.fixes
        }
      : undefined;
  return {
    check,
    ...(covers.length > 0 ? { covers } : {}),
    maxCount: Number(input.maxCount),
    reasonCode: String(input.reasonCode ?? '').trim(),
    control: String(input.control ?? '').trim(),
    owner: String(input.owner ?? '').trim(),
    approvedBy: String(input.approvedBy ?? '').trim(),
    expiresAt: normalizeDate(String(input.expiresAt ?? '')),
    ...(evidence ? { evidence } : {})
  };
}

function baseConfig(root: string): { value: ReleaseGateConfig; errors: string[] } {
  const config = readReleaseGateConfig(root);
  if (config.errors.length > 0) {
    return { value: config.value, errors: config.errors };
  }
  if (config.exists) {
    return { value: config.value, errors: [] };
  }
  return {
    value: { schemaVersion: '2', enabled: false, waivers: [] },
    errors: []
  };
}

function configJson(value: ReleaseGateConfig): string {
  return `${JSON.stringify(
    {
      schemaVersion: value.schemaVersion,
      enabled: value.enabled,
      waivers: value.waivers
    },
    null,
    2
  )}\n`;
}

/** 小而稳定的行级 diff：配置通常不超过百行，不需要引入依赖。 */
function lineDiff(before: string, after: string): string[] {
  const a = before.split(/\r?\n/);
  const b = after.split(/\r?\n/);
  const dp: number[][] = Array.from({ length: a.length + 1 }, () =>
    Array<number>(b.length + 1).fill(0)
  );
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const lines: string[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      lines.push(`  ${a[i]}`);
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      lines.push(`- ${a[i]}`);
      i += 1;
    } else {
      lines.push(`+ ${b[j]}`);
      j += 1;
    }
  }
  while (i < a.length) {
    lines.push(`- ${a[i]}`);
    i += 1;
  }
  while (j < b.length) {
    lines.push(`+ ${b[j]}`);
    j += 1;
  }
  return lines;
}

function beforeJson(root: string, config: ReleaseGateConfig): string {
  const file = path.join(root, RELEASE_GATE_FILE);
  if (fs.existsSync(file)) {
    try {
      return fs.readFileSync(file, 'utf8');
    } catch {
      // 读不到时用内存态；保存前的校验会再次报错
    }
  }
  return configJson(config);
}

function prepare(
  root: string,
  input: ReleaseWaiverDraftInput
): { preview: ReleaseWaiverPreviewResult; next?: ReleaseGateConfig } {
  const base = baseConfig(root);
  if (base.errors.length > 0) {
    return {
      preview: {
        ok: false,
        saved: false,
        errors: base.errors,
        warnings: [],
        diff: []
      }
    };
  }
  const waiver = normalizeWaiver(input.waiver);
  const waivers = [...base.value.waivers];
  if (input.index !== undefined) {
    if (!Number.isInteger(input.index) || input.index < 0 || input.index >= waivers.length) {
      return {
        preview: {
          ok: false,
          saved: false,
          errors: [`waivers[${input.index}] 不存在；刷新面板后重试`],
          warnings: [],
          diff: []
        }
      };
    }
    waivers[input.index] = waiver;
  } else {
    waivers.push(waiver);
  }
  const next: ReleaseGateConfig = {
    ...base.value,
    waivers
  };
  const validated = validateReleaseGateDocument({
    schemaVersion: next.schemaVersion,
    enabled: next.enabled,
    waivers: next.waivers
  } as unknown as Record<string, unknown>);
  return {
    preview: {
      ok: validated.errors.length === 0,
      saved: false,
      errors: validated.errors.map((item) => describeIssue(item)),
      warnings: validated.warnings.map((item) => describeIssue(item)),
      diff: lineDiff(beforeJson(root, base.value), configJson(next)),
      waiver
    },
    next
  };
}

export function previewReleaseWaiver(
  root: string,
  input: ReleaseWaiverDraftInput
): ReleaseWaiverPreviewResult {
  return prepare(root, input).preview;
}

export function saveReleaseWaiver(
  root: string,
  input: ReleaseWaiverDraftInput
): ReleaseWaiverPreviewResult {
  const prepared = prepare(root, input);
  if (!prepared.preview.ok || !prepared.next) {
    return prepared.preview;
  }
  writeReleaseGateConfig(root, {
    ...prepared.next,
    updatedBy: 'panel'
  });
  return {
    ...prepared.preview,
    saved: true
  };
}

export function deleteReleaseWaiver(
  root: string,
  index: number
): ReleaseWaiverPreviewResult {
  const base = baseConfig(root);
  if (base.errors.length > 0) {
    return {
      ok: false,
      saved: false,
      errors: base.errors,
      warnings: [],
      diff: []
    };
  }
  if (!Number.isInteger(index) || index < 0 || index >= base.value.waivers.length) {
    return {
      ok: false,
      saved: false,
      errors: [`waivers[${index}] 不存在；刷新面板后重试`],
      warnings: [],
      diff: []
    };
  }
  const next: ReleaseGateConfig = {
    ...base.value,
    waivers: base.value.waivers.filter((_, itemIndex) => itemIndex !== index)
  };
  const validated = validateReleaseGateDocument({
    schemaVersion: next.schemaVersion,
    enabled: next.enabled,
    waivers: next.waivers
  } as unknown as Record<string, unknown>);
  if (validated.errors.length > 0) {
    return {
      ok: false,
      saved: false,
      errors: validated.errors.map((item) => describeIssue(item)),
      warnings: validated.warnings.map((item) => describeIssue(item)),
      diff: []
    };
  }
  writeReleaseGateConfig(root, { ...next, updatedBy: 'panel' });
  return {
    ok: true,
    saved: true,
    errors: [],
    warnings: validated.warnings.map((item) => describeIssue(item)),
    diff: lineDiff(beforeJson(root, base.value), configJson(next))
  };
}
