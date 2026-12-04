/**
 * 给外部 agent 用的无界面扫描接口。
 *
 * 面板里那一套走的是 `ScanRunner`，它依赖 vscode API（工作区、配置、存储目录），
 * 无法在纯 Node 进程里跑。这里用同一批扫描器 + 同一套基线 / 建议逻辑，
 * 用一个显式传入的配置对象把「IDE 里的行为」复刻出来，供 CLI / MCP / SDK 调用。
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { exportForAgent, AgentExport } from './agentExport';
import { splitByBaseline } from './baseline';
import { aggregateIssues } from './aggregate';
import { computeGateFacts } from './gateFacts';
import { muteRules, parseMuteList } from './ruleFilter';
import { resolveBinary } from './exec';
import { Issue, IssueSource, ScanMeta, ScanResult, SEVERITY_LABEL, SEVERITY_ORDER, Severity } from './model';
import { resolveConfig, scanCheckstyle } from './scanners/checkstyle';
import { scanGitleaks } from './scanners/gitleaks';
import { scanQcsec } from './scanners/qcsec';
import { scanAstgrep } from './scanners/astscan';
import { scanSpotbugs } from './scanners/spotbugs';
import { scanTrivy, TrivyOptions } from './scanners/trivy';
import { buildSuggestions } from './suggest';
import { currentScanInputs } from './scanInputs';
import { EXTERNAL_TOOLS, installPlan, ToolId } from './tools';

/** 与 package.json 的默认值保持一致 */
const DEFAULT_ENABLED: Record<IssueSource, boolean> = {
  checkstyle: true,
  gitleaks: true,
  trivy: true,
  spotbugs: true,
  qcsec: true,
  astgrep: true
};

const ALL_SOURCES: IssueSource[] = ['checkstyle', 'gitleaks', 'trivy', 'spotbugs', 'qcsec', 'astgrep'];

export interface AgentScanOptions {
  root: string;
  /**
   * 扩展 / 包根目录：用来找内置的 checkstyle 规则与 gitleaks 规则。
   * CLI 在仓库根运行时传 `path.dirname(__dirname)`，装成扩展后就是扩展安装目录。
   */
  packageRoot: string;
  enabled?: Partial<Record<IssueSource, boolean>>;
  /** 本次显式限定只跑这些来源；面板要据此说“本次没跑”，不能说成“配置里关了” */
  limitedTo?: IssueSource[];
  checkstyle?: { config?: string; mvn?: string };
  gitleaks?: { path?: string };
  trivy?: Partial<TrivyOptions>;
  /** 中间报告目录，缺省 <root>/.quality-center/scans */
  outDir?: string;
  /** 是否写 .quality-center/issues.json 与 report.md，默认 true */
  exportFiles?: boolean;
  /** 规则静音列表，支持精确 id、`前缀*` 与来源名 */
  mute?: string[];
  /** 同文件聚合（medium 及以下，>=3 处才合并），默认 false */
  aggregate?: boolean;
  /** 进度回调，CLI 打到 stderr */
  onProgress?: (event: AgentScanEvent) => void;
  /** 供调用方决定是否继续（例如 Ctrl+C） */
  cancelled?: () => boolean;
}

export type AgentScanEvent =
  | { type: 'start'; source: IssueSource }
  | { type: 'done'; source: IssueSource; issues: number; skipped?: string; error?: string }
  | { type: 'finish' };

/** 从项目 .vscode/settings.json 读取 qualityCenter.* 配置，读不到就用默认值 */
export function loadProjectSettings(root: string): Record<string, unknown> {
  const candidates = [
    path.join(root, '.vscode', 'settings.json'),
    path.join(root, '.quality-center', 'settings.json')
  ];
  for (const file of candidates) {
    if (!fs.existsSync(file)) {
      continue;
    }
    try {
      const raw = fs
        .readFileSync(file, 'utf8')
        // 允许 JSONC：去掉整行注释与尾逗号，够覆盖 .vscode/settings.json 的常见写法
        .replace(/^\s*\/\/.*$/gm, '')
        .replace(/,(\s*[}\]])/g, '$1');
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const scoped: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(parsed)) {
        if (key.startsWith('qualityCenter.')) {
          scoped[key.slice('qualityCenter.'.length)] = value;
        }
      }
      if (Object.keys(scoped).length > 0) {
        return scoped;
      }
    } catch {
      // 配置写坏了不影响 CLI，按默认值继续
    }
  }
  return {};
}

/** 用项目配置 + 显式覆盖，组装出一次扫描所需的全部参数 */
export function optionsFromProject(
  root: string,
  packageRoot: string,
  overrides: Partial<AgentScanOptions> = {}
): AgentScanOptions {
  const settings = loadProjectSettings(root);
  const bool = (key: string, fallback: boolean): boolean =>
    typeof settings[key] === 'boolean' ? (settings[key] as boolean) : fallback;
  const str = (key: string, fallback: string): string =>
    typeof settings[key] === 'string' ? (settings[key] as string) : fallback;

  const enabled: Record<IssueSource, boolean> = {
    checkstyle: bool('checkstyle.enabled', DEFAULT_ENABLED.checkstyle),
    gitleaks: bool('gitleaks.enabled', DEFAULT_ENABLED.gitleaks),
    trivy: bool('trivy.enabled', DEFAULT_ENABLED.trivy),
    spotbugs: bool('spotbugs.enabled', DEFAULT_ENABLED.spotbugs),
    qcsec: bool('qcsec.enabled', DEFAULT_ENABLED.qcsec),
    astgrep: bool('astgrep.enabled', DEFAULT_ENABLED.astgrep),
    ...overrides.enabled
  };

  return {
    root,
    packageRoot,
    enabled,
    checkstyle: {
      config: overrides.checkstyle?.config ?? str('checkstyle.config', ''),
      mvn: overrides.checkstyle?.mvn
    },
    gitleaks: { path: overrides.gitleaks?.path ?? str('gitleaks.path', '') },
    trivy: {
      executable: overrides.trivy?.executable ?? str('trivy.path', ''),
      scanTarget: overrides.trivy?.scanTarget ?? str('trivy.scanTarget', ''),
      dbRepository: overrides.trivy?.dbRepository ?? str('trivy.dbRepository', ''),
      javaDbRepository: overrides.trivy?.javaDbRepository ?? str('trivy.javaDbRepository', ''),
      preferMirror: overrides.trivy?.preferMirror ?? bool('trivy.preferMirror', true),
      minSeverity: (overrides.trivy?.minSeverity ??
        (str('trivy.minSeverity', 'low') as Severity)) as Severity,
      onlyFixed: overrides.trivy?.onlyFixed ?? bool('trivy.onlyFixed', true)
    },
    outDir: overrides.outDir ?? path.join(root, '.quality-center', 'scans'),
    exportFiles: overrides.exportFiles ?? true,
    mute: overrides.mute ?? parseMuteList(settings['rules.mute']),
    aggregate: overrides.aggregate ?? bool('aggregate', false),
    onProgress: overrides.onProgress,
    cancelled: overrides.cancelled
  };
}

/** 跑一遍六类扫描，返回与面板同构的 ScanResult（已按基线拆分） */
export async function runAgentScan(options: AgentScanOptions): Promise<ScanResult> {
  const root = options.root;
  const packageRoot = options.packageRoot;
  const enabled = { ...DEFAULT_ENABLED, ...options.enabled };
  const outDir = options.outDir ?? path.join(root, '.quality-center', 'scans');
  fs.mkdirSync(outDir, { recursive: true });

  const startedAt = Date.now();
  // 扫描开始时就登记输入：之后写报告/构建产物不会把“旧结果”误判成当前状态。
  const inputs = await currentScanInputs(root);
  const issues: Issue[] = [];
  const errors: ScanResult['errors'] = [];
  const skipped: ScanResult['skipped'] = [];
  const missing = new Set<ToolId>();
  let buildHint: string | undefined;
  let trivyMeta: ScanMeta['trivy'];

  const skip = (source: IssueSource, reason: string, tool?: ToolId): void => {
    if (tool) {
      missing.add(tool);
    }
    skipped.push({ source, reason, tool });
    options.onProgress?.({ type: 'done', source, issues: 0, skipped: reason });
  };
  // 只有真的在配置里关掉才说“配置关闭”；AI 用 only 限定范围时必须如实说明，
  // 否则面板会把“这次只扫 trivy”渲染成“用户把五路都关了”。
  const limited = Array.isArray(options.limitedTo) ? options.limitedTo.filter(Boolean) : [];
  const skipDisabled = (source: IssueSource): void => {
    const reason = limited.length
      ? `本次扫描范围只包含 ${limited.join('、')}`
      : '已在配置中关闭';
    skip(source, reason);
  };
  const emit = (source: IssueSource, result: { issues: Issue[]; error?: string }): void => {
    issues.push(...result.issues);
    if (result.error) {
      errors.push({ source, message: result.error });
    }
    options.onProgress?.({
      type: 'done',
      source,
      issues: result.issues.length,
      error: result.error
    });
  };

  const mvn = options.checkstyle?.mvn || resolveBinary('mvn');

  if (enabled.checkstyle) {
    if (!mvn) {
      skip('checkstyle', '未找到 mvn 可执行文件，Checkstyle 需要 Maven 才能运行', 'mvn');
    } else {
      const bundled = path.join(packageRoot, 'media', 'checkstyle-default.xml');
      const configPath = resolveConfig(root, options.checkstyle?.config ?? '', bundled);
      if (!configPath) {
        skip('checkstyle', '未找到 Checkstyle 规则文件');
      } else {
        options.onProgress?.({ type: 'start', source: 'checkstyle' });
        const result = await scanCheckstyle(
          root,
          configPath,
          path.join(outDir, 'checkstyle.xml'),
          mvn
        );
        emit('checkstyle', result);
      }
    }
  } else {
    skipDisabled('checkstyle');
  }

  if (enabled.gitleaks) {
    const localConfig = path.join(root, '.gitleaks.toml');
    const configFile = fs.existsSync(localConfig)
      ? localConfig
      : path.join(packageRoot, 'media', 'gitleaks.toml');
    options.onProgress?.({ type: 'start', source: 'gitleaks' });
    const result = await scanGitleaks(
      root,
      options.gitleaks?.path ?? '',
      path.join(outDir, 'gitleaks.json'),
      configFile
    );
    if (result.missing) {
      skip('gitleaks', '未找到 gitleaks 可执行文件', 'gitleaks');
    } else {
      emit('gitleaks', result);
    }
  } else {
    skipDisabled('gitleaks');
  }

  if (enabled.trivy) {
    options.onProgress?.({ type: 'start', source: 'trivy' });
    const result = await scanTrivy(root, {
      executable: options.trivy?.executable ?? '',
      scanTarget: options.trivy?.scanTarget ?? '',
      dbRepository: options.trivy?.dbRepository ?? '',
      javaDbRepository: options.trivy?.javaDbRepository ?? '',
      preferMirror: options.trivy?.preferMirror ?? true,
      minSeverity: options.trivy?.minSeverity ?? 'low',
      onlyFixed: options.trivy?.onlyFixed ?? true
    });
    if (result.missing) {
      skip('trivy', '未找到 trivy 可执行文件', 'trivy');
    } else {
      emit('trivy', result);
      trivyMeta = result.meta;
      if (result.usedBuildArtifacts === false && !result.error) {
        buildHint =
          '未找到构建产物（target 下没有 jar/pom），依赖清单基于源码解析，可能不完整；' +
          '先执行 `quality-center build` 再扫描可得准确结果。';
      }
    }
  } else {
    skipDisabled('trivy');
  }

  if (enabled.spotbugs) {
    if (!mvn) {
      skip('spotbugs', '未找到 mvn 可执行文件，SpotBugs 需要 Maven 才能运行', 'mvn');
    } else {
      options.onProgress?.({ type: 'start', source: 'spotbugs' });
      const result = await scanSpotbugs(root, mvn);
      if (result.needsBuild) {
        skip('spotbugs', '未找到 target/classes，需要先构建项目');
        buildHint =
          buildHint ??
          '未找到编译产物，SpotBugs 已跳过；先执行 `quality-center build` 再扫描可得完整结果。';
      } else {
        emit('spotbugs', result);
      }
    }
  } else {
    skipDisabled('spotbugs');
  }

  if (enabled.qcsec) {
    options.onProgress?.({ type: 'start', source: 'qcsec' });
    const result = await scanQcsec(root);
    emit('qcsec', result);
  } else {
    skipDisabled('qcsec');
  }

  if (enabled.astgrep) {
    options.onProgress?.({ type: 'start', source: 'astgrep' });
    const result = await scanAstgrep(root);
    if (result.unavailable) {
      skip('astgrep', result.unavailable);
    } else {
      emit('astgrep', result);
    }
  } else {
    skipDisabled('astgrep');
  }

  issues.sort((a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity));
  const mutes = options.mute ?? parseMuteList(loadProjectSettings(root)['rules.mute']);
  const mutedResult = muteRules(issues, mutes);
  const finalIssues = options.aggregate
    ? aggregateIssues(mutedResult.issues).issues
    : mutedResult.issues;
  const split = splitByBaseline(root, finalIssues);
  // 门禁事实必须在静音、聚合、基线之前算：面板可以隐藏，生产准入不能。
  const gateFacts = computeGateFacts(issues, mutedResult.muted, split.ignored.length);
  const result: ScanResult = {
    startedAt,
    finishedAt: Date.now(),
    inputs,
    issues: split.active,
    ignored: split.ignored,
    errors,
    skipped,
    missingTools: missing.size > 0 ? Array.from(missing) : undefined,
    suggestions: [],
    mutedByRule: mutedResult.muted,
    gateFacts,
    scanMeta: { mute: mutes, aggregate: options.aggregate === true, ...(trivyMeta ? { trivy: trivyMeta } : {}) },
    buildHint
  };
  result.suggestions = buildSuggestions(root, result);

  if (options.exportFiles !== false) {
    try {
      // 部分扫描必须把真实来源写进事实文件，否则 finalize 会把“没扫 trivy”当成 CVE 已清零。
      const enabledSources = options.enabled
        ? ALL_SOURCES.filter((source) => options.enabled?.[source] !== false)
        : ALL_SOURCES;
      exportForAgent(root, result, enabledSources);
    } catch {
      // 写文件失败不影响命令行输出
    }
  }

  options.onProgress?.({ type: 'finish' });
  return result;
}

export interface AgentSummary {
  total: number;
  [key: string]: number;
}

export function summarize(result: ScanResult): AgentSummary {
  const summary: AgentSummary = { total: result.issues.length };
  for (const severity of SEVERITY_ORDER) {
    summary[severity] = result.issues.filter((issue) => issue.severity === severity).length;
  }
  summary.ignored = result.ignored.length;
  summary.mutedByRule = result.mutedByRule ?? 0;
  for (const source of ['checkstyle', 'gitleaks', 'trivy', 'spotbugs', 'qcsec', 'astgrep'] as const) {
    summary[source] = result.issues.filter((issue) => issue.source === source).length;
  }
  return summary;
}

/** 可确定性修复的规则：与 IDE 面板「一键修复」共用同一份定义 */
import { FIXABLE_RULES } from './fixerCore';

export interface AgentIssue {
  id: number;
  source: IssueSource;
  severity: Severity;
  severityLabel: string;
  rule: string;
  file: string;
  abs: string;
  line: number;
  column: number;
  message: string;
  zhSummary: string;
  advice: string;
  /** 面板「一键修复」能直接改的规则 */
  fixable: boolean;
  package: string;
  installedVersion: string;
  fixedVersion: string;
  cvss: number;
  cwe: string[];
  link: string;
}

/**
 * 给 agent 的稳定输出结构（schemaVersion 固定，字段只增不减）。
 * issues 里同时给相对路径与绝对路径：相对路径用于讲解，绝对路径用于直接编辑。
 */
export interface AgentPayload {
  schemaVersion: '2';
  generatedAt: string;
  projectRoot: string;
  summary: AgentSummary;
  issues: AgentIssue[];
  ignored: AgentIssue[];
  suggestions: ScanResult['suggestions'];
  errors: ScanResult['errors'];
  skipped: ScanResult['skipped'];
  missingTools: ToolId[];
  buildHint: string;
  /** 本轮实际启用的扫描来源；缺失时视为全量，避免把没扫 trivy 误当成 CVE 已清零 */
  scanSources?: IssueSource[];
  /** 输出文件位置，便于 agent 二次读取 */
  files: { issuesJson?: string; reportMarkdown?: string; sarif?: string };
  /** 给 agent 的下一步建议，避免它自己猜流程 */
  nextActions: string[];
}

export function buildPayload(
  result: ScanResult,
  root: string,
  files?: AgentExport,
  sources?: IssueSource[]
): AgentPayload {
  const toIssue = (issue: Issue, index: number): AgentIssue => ({
    id: index + 1,
    source: issue.source,
    severity: issue.severity,
    severityLabel: SEVERITY_LABEL[issue.severity],
    rule: issue.rule,
    file: issue.file ? path.relative(root, issue.file).split(path.sep).join('/') : '',
    abs: issue.file ?? '',
    line: issue.line ?? 0,
    column: issue.column ?? 0,
    message: issue.message,
    zhSummary: issue.zhSummary ?? '',
    advice: issue.advice ?? '',
    fixable: FIXABLE_RULES.has(issue.rule),
    package: issue.packageName ?? '',
    installedVersion: issue.installedVersion ?? '',
    fixedVersion: issue.fixedVersion ?? '',
    cvss: issue.cvss ?? 0,
    cwe: issue.cwe ?? [],
    link: issue.link ?? ''
  });

  const missing = result.missingTools ?? [];
  const nextActions: string[] = [];
  if (missing.length > 0) {
    nextActions.push(
      `先安装缺失工具：${missing
        .map((id) => `quality-center tools install ${id}`)
        .join('、')}（装完会自动进入 PATH 或插件工具目录）`
    );
  }
  if (result.buildHint) {
    nextActions.push('执行 `quality-center build` 生成 target 产物后重扫，可补齐 SpotBugs 与依赖清单');
  }
  if (result.issues.some((issue) => FIXABLE_RULES.has(issue.rule))) {
    nextActions.push('存在可确定性修复的问题（fixable=true）：在 IDE 面板点「一键修复」，或按其 rule 直接改代码');
  }
  if (result.issues.some((issue) => issue.source === 'trivy' && issue.fixedVersion)) {
    nextActions.push('依赖漏洞有 fixedVersion：先 upgrade plan 生成计划，再按 framework → family → independent 逐组 apply，不要直接改 pom');
  }
  if (result.ignored.length > 0) {
    nextActions.push('.quality-center/baseline.json 中已有忽略项，重扫不会重复计入统计');
  }
  if ((result.mutedByRule ?? 0) > 0) {
    nextActions.push(
      `有 ${result.mutedByRule} 条命中被 rules.mute 静音（配置项 qualityCenter.rules.mute），需要复核时先清空该配置`
    );
  }
  if (nextActions.length === 0) {
    nextActions.push('当前没有需要处理的问题，可直接提交或进入评审');
  }

  return {
    schemaVersion: '2',
    generatedAt: new Date(result.finishedAt).toISOString(),
    projectRoot: root,
    summary: summarize(result),
    issues: result.issues.map(toIssue),
    ignored: result.ignored.map(toIssue),
    suggestions: result.suggestions,
    errors: result.errors,
    skipped: result.skipped,
    missingTools: missing,
    buildHint: result.buildHint ?? '',
    ...(sources ? { scanSources: sources } : {}),
    files: files
      ? { issuesJson: files.jsonPath, reportMarkdown: files.markdownPath, sarif: files.sarifPath }
      : {},
    nextActions
  };
}

export interface ToolStatus {
  id: ToolId;
  bin: string;
  label: string;
  purpose: string;
  found: boolean;
  path: string;
  /** 当前系统是否有可执行的自动安装方案 */
  installable: boolean;
  plan: string;
  docs: string;
}

export function toolStatuses(): ToolStatus[] {
  return (Object.keys(EXTERNAL_TOOLS) as ToolId[]).map((id) => {
    const tool = EXTERNAL_TOOLS[id];
    const found = resolveBinary(tool.bin);
    const plan = installPlan(tool);
    return {
      id,
      bin: tool.bin,
      label: tool.label,
      purpose: tool.purpose,
      found: !!found,
      path: found ?? '',
      installable: !!(plan.command || plan.script) && !plan.requiresRoot,
      plan: plan.describe,
      docs: tool.docs
    };
  });
}

/** 缺工具时给一句人话提示，CLI 与 MCP 共用 */
export function missingToolsHint(missing: ToolId[]): string {
  if (missing.length === 0) {
    return '';
  }
  return `${missing.join('、')} 未安装，可用 \`quality-center tools install <id>\` 自动安装`;
}

/** 让 CLI 在 CI 上判断是否该失败：按严重度阈值 */
export function exitCodeFor(result: ScanResult, failOn: Severity | 'none'): number {
  if (failOn === 'none') {
    return 0;
  }
  const gate = SEVERITY_ORDER.indexOf(failOn);
  if (gate < 0) {
    return 0;
  }
  const hit = result.issues.some((issue) => SEVERITY_ORDER.indexOf(issue.severity) <= gate);
  return hit ? 1 : 0;
}

/** 报告目录（与 IDE 缓存分离，避免互相覆盖） */
export function reportDir(root: string): string {
  return path.join(root, '.quality-center');
}

export function tmpScanDir(root: string): string {
  return path.join(os.tmpdir(), 'quality-center-cli', path.basename(root));
}
