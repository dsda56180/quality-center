/**
 * 生产门禁的“配置生命周期”：init / validate / preflight。
 *
 * 设计边界：
 * - init 只生成默认关闭的 v2 模板，绝不自作主张打开门禁；
 * - validate 只读，不修 JSON，避免把坏配置悄悄改成“恰好合法”；
 * - preflight 只给阻塞项与可执行修复，`--fix-settings` 由人显式触发才写项目设置。
 */
import * as fs from 'fs';
import * as path from 'path';
import { loadProjectSettings } from './agentApi';
import { readReleasePolicy } from './releasePolicy';
import { loadPolicy } from './upgradePolicy';
import {
  readReleaseGateConfig,
  RELEASE_GATE_FILE,
  RELEASE_WAIVER_CONTROLS,
  RELEASE_WAIVER_REASONS,
  writeReleaseGateConfig,
  type ReleaseGateConfig,
  type ReleaseWaiver
} from './releaseGate';
import { currentScanInputs, describeInputsChange, sameScanInputs } from './scanInputs';

export const RELEASE_WAIVABLE_CHECKS = [
  'high',
  'awaiting',
  'manual',
  'unavailable-fix',
  'accepted-risk',
  'jdk-blocked'
] as const;

export const RELEASE_HARD_CHECKS = [
  'facts',
  'build',
  'build-fresh',
  'tests',
  'eligible',
  'secrets',
  'critical',
  'cve-fresh'
] as const;

export interface GateSetupIssue {
  code: string;
  message: string;
  /** 可直接执行的下一步；不是自动修复。 */
  fix?: string;
  /** 对应项目设置键，仅设置类问题有值。 */
  setting?: string;
  desired?: unknown;
}

export interface GateSetupResult {
  ok: boolean;
  file: string;
  errors: GateSetupIssue[];
  warnings: GateSetupIssue[];
}

export interface GatePreflightResult extends GateSetupResult {
  enabled: boolean;
  blockers: GateSetupIssue[];
  checkedAt: string;
  settingsFix?: { file: string; changed: boolean; diff: string[] };
}

interface RawWaiver {
  check?: unknown;
  covers?: unknown;
  maxCount?: unknown;
  reasonCode?: unknown;
  control?: unknown;
  owner?: unknown;
  approvedBy?: unknown;
  expiresAt?: unknown;
  evidence?: unknown;
}

function issue(
  code: string,
  message: string,
  extra: Partial<GateSetupIssue> = {}
): GateSetupIssue {
  return { code, message, ...extra };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function settingList(items: string[]): string {
  return items.length > 0 ? items.join('、') : '无';
}

export function readRawReleaseGate(root: string): {
  exists: boolean;
  raw?: Record<string, unknown>;
  parseError?: string;
} {
  const file = path.join(root, RELEASE_GATE_FILE);
  if (!fs.existsSync(file)) {
    return { exists: false };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    if (!isRecord(parsed)) {
      return { exists: true, parseError: 'release-gate.json 顶层必须是对象' };
    }
    return { exists: true, raw: parsed };
  } catch (error) {
    return {
      exists: true,
      parseError: `release-gate.json 无法解析：${error instanceof Error ? error.message : String(error)}`
    };
  }
}

export function validateReleaseGateDocument(raw: Record<string, unknown>): {
  errors: GateSetupIssue[];
  warnings: GateSetupIssue[];
} {
  const errors: GateSetupIssue[] = [];
  const warnings: GateSetupIssue[] = [];

  if (raw.schemaVersion !== '1' && raw.schemaVersion !== '2') {
    errors.push(
      issue(
        'schema-version',
        'schemaVersion 必须是 "1" 或 "2"；未知版本按 fail-closed 处理',
        { fix: '改成 "2" 后重新 validate' }
      )
    );
  }
  if (typeof raw.enabled !== 'boolean') {
    errors.push(issue('enabled-type', 'enabled 必须是布尔值', { fix: '写 true 或 false' }));
  }
  if (!Array.isArray(raw.waivers)) {
    errors.push(issue('waivers-type', 'waivers 必须是数组，没有豁免时写 []'));
    return { errors, warnings };
  }

  const seen = new Map<string, number>();
  raw.waivers.forEach((item, index) => {
    const label = `waivers[${index}]`;
    if (!isRecord(item)) {
      errors.push(issue('waiver-object', `${label} 必须是对象`));
      return;
    }
    const waiver = item as RawWaiver;
    const check = typeof waiver.check === 'string' ? waiver.check.trim() : '';
    const coversRaw = Array.isArray(waiver.covers) ? waiver.covers : [];
    const covers = coversRaw
      .filter((value): value is string => typeof value === 'string')
      .map((value) => value.trim())
      .filter(Boolean);
    if (!check) {
      errors.push(issue('waiver-check', `${label}.check 必填`));
    } else if (
      !(RELEASE_WAIVABLE_CHECKS as readonly string[]).includes(check) &&
      !(RELEASE_HARD_CHECKS as readonly string[]).includes(check)
    ) {
      errors.push(
        issue(
          'waiver-check-unknown',
          `${label}.check=${check} 不是已知检查项；可豁免项：${settingList([
            ...RELEASE_WAIVABLE_CHECKS
          ])}`,
          { fix: `把 check 改成 ${settingList([...RELEASE_WAIVABLE_CHECKS])} 之一` }
        )
      );
    } else if ((RELEASE_HARD_CHECKS as readonly string[]).includes(check)) {
      errors.push(
        issue(
          'waiver-hard-check',
          `${label}.check=${check} 是硬检查，永远不能被豁免`,
          { fix: '删除该豁免；硬检查只能修代码/配置，不能签字放行' }
        )
      );
    }
    if (coversRaw.length !== covers.length) {
      errors.push(issue('waiver-covers-type', `${label}.covers 必须只包含字符串`));
    }
    for (const cover of covers) {
      if ((RELEASE_HARD_CHECKS as readonly string[]).includes(cover)) {
        errors.push(
          issue(
            'waiver-covers-hard',
            `${label}.covers 含硬检查 ${cover}；硬检查不能被 covers 覆盖`,
            { fix: `从 covers 删除 ${cover}` }
          )
        );
      } else if (!(RELEASE_WAIVABLE_CHECKS as readonly string[]).includes(cover)) {
        errors.push(
          issue(
            'waiver-covers-unknown',
            `${label}.covers 含未知检查项 ${cover}`,
            { fix: `covers 只能是 ${settingList([...RELEASE_WAIVABLE_CHECKS])} 的子集` }
          )
        );
      }
    }
    const effective = Array.from(new Set([check, ...covers].filter(Boolean)));
    if (check && covers.includes(check)) {
      warnings.push(
        issue('waiver-covers-self', `${label}.covers 重复了 check=${check}，会被去重`)
      );
    }
    const key = effective.join('|');
    if (key && seen.has(key)) {
      warnings.push(
        issue(
          'waiver-duplicate',
          `${label} 与 waivers[${seen.get(key)}] 覆盖同一组检查（${key}），会重复计算`,
          { fix: '合并成一条，避免同一风险多次签字' }
        )
      );
    } else if (key) {
      seen.set(key, index);
    }
    if (typeof waiver.maxCount !== 'number' || !Number.isFinite(waiver.maxCount) || waiver.maxCount < 0) {
      errors.push(issue('waiver-max-count', `${label}.maxCount 必须是非负数字`));
    }
    if (
      typeof waiver.reasonCode !== 'string' ||
      !(RELEASE_WAIVER_REASONS as readonly string[]).includes(waiver.reasonCode)
    ) {
      errors.push(
        issue(
          'waiver-reason',
          `${label}.reasonCode 不合法；可选：${RELEASE_WAIVER_REASONS.join('、')}`
        )
      );
    }
    if (
      typeof waiver.control !== 'string' ||
      !(RELEASE_WAIVER_CONTROLS as readonly string[]).includes(waiver.control)
    ) {
      errors.push(
        issue(
          'waiver-control',
          `${label}.control 不合法；可选：${RELEASE_WAIVER_CONTROLS.join('、')}`
        )
      );
    }
    if (typeof waiver.owner !== 'string' || !waiver.owner.trim()) {
      errors.push(issue('waiver-owner', `${label}.owner 必填`));
    }
    if (typeof waiver.approvedBy !== 'string' || !waiver.approvedBy.trim()) {
      errors.push(issue('waiver-approver', `${label}.approvedBy 必填`));
    }
    if (
      typeof waiver.owner === 'string' &&
      typeof waiver.approvedBy === 'string' &&
      waiver.owner.trim() &&
      waiver.owner.trim() === waiver.approvedBy.trim()
    ) {
      errors.push(issue('waiver-same-person', `${label}.owner 与 approvedBy 必须是不同的人`));
    }
    const expires = typeof waiver.expiresAt === 'string' ? Date.parse(waiver.expiresAt) : Number.NaN;
    if (!Number.isFinite(expires)) {
      errors.push(issue('waiver-expiry', `${label}.expiresAt 必须是可解析的日期时间`));
    } else if (expires <= Date.now()) {
      errors.push(issue('waiver-expired', `${label}.expiresAt 已过期`));
    }
    if (!isRecord(waiver.evidence)) {
      if (raw.schemaVersion === '2') {
        errors.push(
          issue(
            'waiver-evidence',
            `${label} 缺少 evidence；schemaVersion=2 的豁免必须绑定构建/测试/扫描/修复四类证据`,
            { fix: '先 finalize 生成当前证据，再把四项 sha256 写入该豁免' }
          )
        );
      }
    } else {
      for (const field of ['build', 'tests', 'scan', 'fixes']) {
        const value = waiver.evidence[field];
        if (typeof value !== 'string' || value.length < 32) {
          errors.push(
            issue(
              'waiver-evidence-field',
              `${label}.evidence.${field} 必须是完整 sha256 字符串`
            )
          );
        }
      }
    }
  });

  return { errors, warnings };
}

export function validateReleaseGate(root: string): GateSetupResult {
  const config = readReleaseGateConfig(root);
  const raw = readRawReleaseGate(root);
  const errors: GateSetupIssue[] = config.errors.map((message) =>
    issue('config', message, { fix: '修复 .quality-center/release-gate.json 后重新 validate' })
  );
  if (raw.parseError) {
    errors.push(
      issue('json', raw.parseError, { fix: '检查括号、逗号与引号；不要用注释' })
    );
  }
  let warnings: GateSetupIssue[] = [];
  if (raw.raw) {
    const checked = validateReleaseGateDocument(raw.raw);
    errors.push(...checked.errors);
    warnings = checked.warnings;
  }
  return {
    ok: errors.length === 0,
    file: path.join(root, RELEASE_GATE_FILE),
    errors,
    warnings
  };
}

export function initReleaseGate(root: string): {
  created: boolean;
  file: string;
  config: ReleaseGateConfig;
} {
  const file = path.join(root, RELEASE_GATE_FILE);
  if (fs.existsSync(file)) {
    return { created: false, file, config: readReleaseGateConfig(root).value };
  }
  const config: ReleaseGateConfig = { schemaVersion: '2', enabled: false, waivers: [] };
  writeReleaseGateConfig(root, config);
  return { created: true, file, config };
}

function readJson<T>(file: string): T | undefined {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return undefined;
  }
}

function blocker(code: string, message: string, extra: Partial<GateSetupIssue> = {}): GateSetupIssue {
  return issue(code, message, extra);
}

/**
 * finalize 前的静态自检：它不替代 finalize，只把“注定 DENY 的配置矛盾”提前说清楚。
 * 门禁关闭时不做检查，避免把 opt-in 变成隐式要求。
 */
export async function preflightReleaseGate(
  root: string,
  options: { fixSettings?: boolean } = {}
  ): Promise<GatePreflightResult> {
  const validation = validateReleaseGate(root);
  const config = readReleaseGateConfig(root);
  const enabled = validation.errors.length === 0 && config.value.enabled;
  const blockers: GateSetupIssue[] = [];
  const warnings = [...validation.warnings];

  if (validation.errors.length > 0) {
    blockers.push(
      ...validation.errors.map((item) =>
        blocker(item.code, item.message, { fix: item.fix })
      )
    );
    return {
      ok: false,
      enabled: false,
      file: validation.file,
      errors: validation.errors,
      warnings,
      blockers,
      checkedAt: new Date().toISOString()
    };
  }
  if (!enabled) {
    return {
      ok: true,
      enabled: false,
      file: validation.file,
      errors: validation.errors,
      warnings: [issue('gate-disabled', '门禁未启用；preflight 不计算，也不应被当成放行')],
      blockers,
      checkedAt: new Date().toISOString()
    };
  }

  const settings = loadProjectSettings(root);
  const onlyFixed = settings['trivy.onlyFixed'] !== false;
  const trivyEnabled = settings['trivy.enabled'] !== false;
  // 普通 build 仍按项目策略；ci gate 已强制 package。提前提示，避免人手工
  // build 出 compile 结果后才在 build-gate 检查里看到失败。
  const buildPolicy = loadPolicy(root).policy;
  if (buildPolicy.buildGate !== 'package') {
    warnings.push(
      issue(
        'build-policy-gate',
        `项目升级策略 buildGate=${buildPolicy.buildGate}；普通 build 会产出非 package 结果，生产门禁需要 package`,
        { fix: '把 .quality-center/upgrade-policy.json 的 buildGate 改为 package；CI 的 ci gate 会自动强制 package' }
      )
    );
  }
  if (!trivyEnabled) {
    blockers.push(
      blocker(
        'trivy-disabled',
        '项目设置关闭了 Trivy；生产门禁的 cve-fresh 需要全量 CVE 证据',
        {
          setting: 'qualityCenter.trivy.enabled',
          desired: true,
          fix: '在 .vscode/settings.json 打开 qualityCenter.trivy.enabled'
        }
      )
    );
  }
  if (onlyFixed) {
    blockers.push(
      blocker(
        'trivy-only-fixed',
        'Trivy 仍只统计有修复版本的 CVE（qualityCenter.trivy.onlyFixed=true）；生产门禁要求全量 CVE',
        {
          setting: 'qualityCenter.trivy.onlyFixed',
          desired: false,
          fix: 'quality-center release-gate preflight --fix-settings（或手工把 trivy.onlyFixed 设为 false）'
        }
      )
    );
  }

  const build = readJson<{
    ok?: boolean;
    gate?: string;
    tests?: { state?: string; total?: number; failures?: number; errors?: number };
  }>(path.join(root, '.quality-center', 'build-result.json'));
  if (!build) {
    blockers.push(
      blocker('build-missing', '还没有 build-result.json；生产门禁不能只靠测试结果', {
        fix: 'quality-center build <目录> --json'
      })
    );
  } else {
    if (build.ok !== true) {
      blockers.push(
        blocker('build-failed', '最近一次构建未通过', {
          fix: 'quality-center explain <目录> 查看失败原因，修好后重新 build'
        })
      );
    }
    if (build.gate !== 'package') {
      blockers.push(
        blocker(
          'build-gate',
          `最近一次构建目标是 ${build.gate ?? '未知'}；cve-fresh 需要 package 产物`,
          { fix: '把发布策略 buildGate 设为 package，然后重新 build' }
        )
      );
    }
    const tests = build.tests;
    if (tests?.state !== 'executed') {
      blockers.push(
        blocker(
          'tests-not-executed',
          `最近一次构建测试状态为 ${tests?.state ?? '未知'}；生产门禁要求实际执行`,
          { fix: '在发布策略打开 runTests，并用 package/test 目标重新构建' }
        )
      );
    } else {
      if ((tests.failures ?? 0) > 0 || (tests.errors ?? 0) > 0) {
        blockers.push(
          blocker(
            'tests-failed',
            `最近一次构建有 ${tests.failures ?? 0} 个失败、${tests.errors ?? 0} 个错误`,
            { fix: '先修测试；不要通过跳过测试来换 PASS' }
          )
        );
      }
      const policy = readReleasePolicy(root);
      if ((tests.total ?? 0) < policy.minExecutedTests) {
        blockers.push(
          blocker(
            'tests-count',
            `只执行了 ${tests.total ?? 0} 个用例，低于发布策略 ${policy.minExecutedTests}`,
            { fix: '补足真实测试，或由人调整 release-policy.json 的 minExecutedTests' }
          )
        );
      }
    }
  }

  const scan = readJson<{
    generatedAt?: string;
    scanSources?: string[];
    scanMeta?: {
      trivy?: {
        onlyFixed?: boolean;
        usedBuildArtifacts?: boolean;
        dbFresh?: boolean;
      };
    };
  }>(path.join(root, '.quality-center', 'issues.json'));
  if (!scan) {
    blockers.push(
      blocker('scan-missing', '还没有 issues.json；先跑全量 scan', {
        fix: 'quality-center scan <目录> --json'
      })
    );
  } else {
    if (!Array.isArray(scan.scanSources) || !scan.scanSources.includes('trivy')) {
      blockers.push(
        blocker('scan-trivy-missing', '最近一次扫描没有包含 Trivy', {
          fix: 'quality-center scan <目录> --only checkstyle,gitleaks,trivy,spotbugs,qcsec,astgrep'
        })
      );
    }
    if (!scan.scanMeta?.trivy) {
      blockers.push(
        blocker('scan-meta-missing', 'issues.json 没有 scanMeta.trivy 证据', {
          fix: '重新 scan；不要复用旧报告'
        })
      );
    } else {
      if (scan.scanMeta.trivy.onlyFixed !== false) {
        blockers.push(
          blocker('scan-only-fixed', '最近一次 Trivy 扫描仍只统计有修复版本的 CVE', {
            fix: '把 qualityCenter.trivy.onlyFixed 设为 false 后重新 scan'
          })
        );
      }
      if (scan.scanMeta.trivy.usedBuildArtifacts !== true) {
        blockers.push(
          blocker('scan-no-build-artifact', 'Trivy 没有扫描 package 产物', {
            fix: '先构建 package，再用全量 scan'
          })
        );
      }
      if (scan.scanMeta.trivy.dbFresh === false) {
        blockers.push(
          blocker('scan-db-stale', 'Trivy 漏洞库超过 7 天未更新', {
            fix: 'trivy image --download-db-only 或 quality-center tools install trivy 后重新 scan'
          })
        );
      } else if (scan.scanMeta.trivy.dbFresh !== true) {
        blockers.push(
          blocker('scan-db-unknown', '无法确认 Trivy 漏洞库是否在 7 天内更新', {
            fix: '更新 Trivy DB 后重新 scan'
          })
        );
      }
    }
  }

  // 旧报告过期是操作提示，不是 preflight 阻塞：本来就要在最后一次提交后重新 finalize。
  const finalFile = path.join(root, '.quality-center', 'final-report.json');
  const finalReport = readJson<{ release?: { basis?: { inputs?: unknown } } }>(finalFile);
  if (finalReport?.release?.basis?.inputs) {
    const previous = finalReport.release.basis.inputs as Parameters<typeof sameScanInputs>[0];
    const now = await currentScanInputs(root);
    if (!sameScanInputs(previous, now)) {
      warnings.push(
        issue(
          'report-stale',
          `已有 final-report 的 PASS/DENY 已过期（${describeInputsChange(previous, now)}）；以本次 finalize 为准`
        )
      );
    }
  }

  let settingsFix: { file: string; changed: boolean; diff: string[] } | undefined;
  if (options.fixSettings && blockers.some((item) => item.code === 'trivy-only-fixed')) {
    settingsFix = fixProjectTrivySettings(root);
    if (!settingsFix.changed) {
      warnings.push(
        issue(
          'settings-fix-failed',
          '未能写入 .vscode/settings.json；请手工设置 qualityCenter.trivy.onlyFixed=false'
        )
      );
    }
    if (settingsFix.changed) {
      // 写完后重新读取，避免输出“已修但清单还说没修”。
      const next = loadProjectSettings(root);
      if (next['trivy.onlyFixed'] === false) {
        const index = blockers.findIndex((item) => item.code === 'trivy-only-fixed');
        if (index >= 0) {
          blockers.splice(index, 1);
        }
      }
    }
  }

  return {
    ok: blockers.length === 0,
    enabled,
    file: validation.file,
    errors: validation.errors,
    warnings,
    blockers,
    checkedAt: new Date().toISOString(),
    ...(settingsFix ? { settingsFix } : {})
  };
}

/**
 * 只在人显式要求时改项目设置；只碰两个键，不自动打开门禁。
 * JSONC 里的注释无法保留，因此写前先要求可解析；解析失败就不写。
 */
export function fixProjectTrivySettings(root: string): {
  file: string;
  changed: boolean;
  diff: string[];
} {
  const file = path.join(root, '.vscode', 'settings.json');
  let raw: Record<string, unknown> = {};
  if (fs.existsSync(file)) {
    try {
      const text = fs
        .readFileSync(file, 'utf8')
        .replace(/^\s*\/\/.*$/gm, '')
        .replace(/,(\s*[}\]])/g, '$1');
      const parsed = JSON.parse(text) as unknown;
      if (!isRecord(parsed)) {
        return { file, changed: false, diff: ['settings.json 顶层不是对象，未写入'] };
      }
      raw = parsed;
    } catch (error) {
      return {
        file,
        changed: false,
        diff: [`settings.json 无法解析，未写入：${error instanceof Error ? error.message : String(error)}`]
      };
    }
  }
  const before = String(raw['qualityCenter.trivy.onlyFixed']);
  const beforeEnabled = String(raw['qualityCenter.trivy.enabled']);
  raw['qualityCenter.trivy.onlyFixed'] = false;
  if (raw['qualityCenter.trivy.enabled'] === false) {
    raw['qualityCenter.trivy.enabled'] = true;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(raw, null, 2)}\n`, 'utf8');
  return {
    file,
    changed: true,
    diff: [
      `qualityCenter.trivy.onlyFixed: ${before} -> false`,
      `qualityCenter.trivy.enabled: ${beforeEnabled} -> ${String(raw['qualityCenter.trivy.enabled'])}`
    ]
  };
}

/** 给面板/CLI 复用的可豁免项与硬检查集合。 */
export function isWaivableCheck(id: string): boolean {
  return (RELEASE_WAIVABLE_CHECKS as readonly string[]).includes(id);
}

/** 把 covers 展开成实际覆盖的检查；保持主的 check 在第一位。 */
export function waiverChecks(waiver: ReleaseWaiver): string[] {
  const covers = Array.isArray(waiver.covers) ? waiver.covers : [];
  return Array.from(new Set([waiver.check, ...covers].filter(Boolean)));
}
