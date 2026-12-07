/** 插件不会自动下载的外部工具，缺失时由 UI 引导安装 */
import type { ToolId } from './tools';

export type IssueSource = 'checkstyle' | 'gitleaks' | 'trivy' | 'spotbugs' | 'qcsec' | 'astgrep';

export type Severity = 'critical' | 'high' | 'medium' | 'low' | 'info';

export interface Issue {
  source: IssueSource;
  severity: Severity;
  /** 绝对路径，CVE 类问题可能没有 */
  file?: string;
  line?: number;
  column?: number;
  rule: string;
  message: string;
  /** 受影响依赖包名（CVE） */
  packageName?: string;
  installedVersion?: string;
  fixedVersion?: string;
  link?: string;
  /** 中文问题摘要（CVE），由结构化字段生成 */
  zhSummary?: string;
  /** 中文修复建议 */
  advice?: string;
  /** 中文风险说明：这条问题会造成什么、攻击者能做什么（与 severity 一起展示） */
  risk?: string;
  /** 英文原标题（CVE） */
  title?: string;
  /** 英文原描述（CVE），已截断 */
  description?: string;
  cvss?: number;
  cvssVector?: string;
  cwe?: string[];
  references?: string[];
  publishedAt?: string;
  /** SpotBugs 缺陷类别，例如 SECURITY / CORRECTNESS */
  category?: string;
  /** 同文件聚合后的总处数（未聚合时不设置） */
  occurrences?: number;
}

export interface ScanError {
  source: IssueSource;
  message: string;
}

export type SuggestionCategory = 'framework' | 'dependency' | 'duplicate' | 'secret' | 'manual';

/** 基于扫描结果推导出的修复建议（不是逐条问题，而是行动方案） */
export interface Suggestion {
  category: SuggestionCategory;
  title: string;
  detail: string;
  /** 该建议能覆盖的问题条数，用于排序 */
  impact: number;
  /** 自定义影响单位（依赖收敛用“处引用”而不是“项问题”） */
  impactLabel?: string;
}

/** 扫描输入指纹：用来判断「旧结果还成立吗」，不成立才需要重扫 */
export interface ScanInputs {
  /** 扫描开始时 pom.xml 的内容哈希，与构建台账、升级计划同一算法 */
  pomHash: string;
  /** git HEAD；非 git 工作区或没有 git 时不写 */
  gitHead?: string;
  /** git status 的哈希：识别「关掉 IDE 期间改过代码」 */
  gitStatusHash?: string;
  /** 非 git 仓库兜底：src 下源文件的最大 mtime，配合 pomHash 判断是否需要重扫 */
  sourceMaxMtime?: number;
  /** 参与 mtime 计算的源文件数，0 表示没有可读源文件 */
  sourceFileCount?: number;
}

/** 生产门禁事实：未经静音、基线或聚合过滤的原始计数 */
export interface GateFacts {
  rawTotal: number;
  rawBySeverity: Record<string, number>;
  rawBySource: Record<string, number>;
  mutedTotal: number;
  ignoredTotal: number;
}

/** 扫描配置与工具事实：证明门禁计数是否来自完整、全量的扫描 */
export interface ScanMeta {
  mute: string[];
  aggregate: boolean;
  trivy?: {
    version?: string;
    mode?: string;
    usedBuildArtifacts?: boolean;
    onlyFixed?: boolean;
    minSeverity?: string;
    dbUpdatedAt?: string;
    dbDownloadedAt?: string;
    dbFresh?: boolean;
    javaDbUpdatedAt?: string;
    javaDbDownloadedAt?: string;
  };
}

export interface ScanResult {
  startedAt: number;
  finishedAt: number;
  issues: Issue[];
  /** 本轮扫描对应的输入；缺失表示旧版本写的缓存/台账，下次启动会补扫一次 */
  inputs?: ScanInputs;
  /** 命中本地基线、当前不展示的问题 */
  ignored: Issue[];
  errors: ScanError[];
  /** skipped.tool 有值时表示该扫描器是因为缺少外部工具而跳过，UI 可引导安装 */
  skipped: { source: IssueSource; reason: string; tool?: ToolId }[];
  /** 本轮缺失的外部工具（去重），用于弹「一键安装」提示 */
  missingTools?: ToolId[];
  /** 本次被规则静音（rules.mute）过滤掉的条数 */
  mutedByRule?: number;
  /** 生产门禁使用的原始事实；旧结果没有该字段时门禁不能当作完整证据 */
  gateFacts?: GateFacts;
  /** 扫描配置与工具事实；生产门禁据此判断全量 CVE 与漏洞库新鲜度 */
  scanMeta?: ScanMeta;
  suggestions: Suggestion[];
  /** 未使用构建产物扫描时给出的提示，UI 据此展示「构建并扫描」按钮 */
  buildHint?: string;
}

export const SOURCE_LABEL: Record<IssueSource, string> = {
  checkstyle: '代码质量',
  gitleaks: '密钥泄露',
  trivy: '依赖漏洞',
  spotbugs: '静态缺陷',
  qcsec: '配置安全',
  astgrep: '语义规则'
};

export const SEVERITY_LABEL: Record<Severity, string> = {
  critical: '严重',
  high: '高危',
  medium: '中危',
  low: '低危',
  info: '提示'
};

export const SEVERITY_ORDER: Severity[] = ['critical', 'high', 'medium', 'low', 'info'];
