import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createHash } from 'crypto';
import * as vscode from 'vscode';
import { buildNextAction } from '../nextAction';
import { explainBuildFailure } from '../explain';
import { buildProject } from '../agentOps';
import { exportForAgent, formatIssueForCopy } from '../agentExport';
import { resolveBinary, run, runStreaming, StreamHandle, tailMessage } from '../exec';
import { applyAutoFixes, isFixable } from '../fixer';
import { FIXABLE_RULE_LABELS, planLineFix } from '../fixerCore';
import { Issue, ScanResult, SOURCE_LABEL, Severity } from '../model';
import { EXTERNAL_TOOLS, ExternalTool, installLocation, installPlan, InstallPlan, ToolId } from '../tools';
import { detectProjectProfile, ProjectProfile, recipeAdvice } from '../projectProfile';
import { toMarkdown } from '../report';
import { ScanRunner } from '../scanner';
import { currentScanInputs, describeInputsChange, sameScanInputs } from '../scanInputs';
import { discoverWorkspaceProjects } from '../workspaceProjects';
import { DiscoveredProject, projectForPath } from '../projectDiscovery';
import { mavenMirrorArgs } from '../maven';
import { buildDeepFixPreviewHtml, buildUpgradePreviewHtml, readPatchText, UpgradePreviewEntry, UpgradePreviewSkipped } from './deepFixPanel';
import { AutoFixPreviewItem, buildAutoFixPreviewHtml } from './autoFixPreview';
import { buildSkippedPreviewHtml, SkippedPreviewItem } from './skippedPreview';
import { authorizationBriefLines, buildFlowPrompt } from './flowPrompt';
import { renderPlanDiffReport } from './planDiffReport';
import { applyUpgrade, planUpgrades, UpgradeCandidate, UpgradeContext } from '../upgrader';
import { defaultPolicyDocument, loadPolicy } from '../upgradePolicy';
import { dependencyManagementGranted, isAuthorizationActive, isWeakCompatEvidence, loadAuthorization } from '../authorization';
import { applyAuthorization, previewAuthorization } from '../authorize';
import { writeCompatEvidence } from '../compatibility';
import { buildRuleFamilies, familyIdOfIssue, RULE_FAMILY_TABLE } from '../ruleFamilies';
import { ruleDisplayName } from '../zh';
import { readRuleFamilyDecisions } from '../ruleFamilyState';
import { buildLedger, readRetentionDecisions, revokeRetentionDecision, writeLedger } from '../ledger';
import { buildAgentPrompt, type AgentScope } from '../agentPrompt';
import { McpStatus, mcpSession, probeMcp } from '../mcpStatus';
import { beginRun, readRunState, runSnapshot, setRunActor } from '../runState';
import {
  applyUpgradePlan,
  checkUpgradePlan,
  createUpgradePlan,
  hashText,
  PLAN_GROUP_LABEL,
  planCandidateToUpgrade,
  planMismatchPatch,
  readIssues,
  readUpgradePlan,
  rebaseUpgradePlan,
  revertUpgradePlan
} from '../upgradePlanFile';
import { recordUpgradeGate } from '../upgradeEvents';
import { indexBomManagement, localRepository, parseBomRefs, parseDependencyTree } from '../dependencies';
import {
  artifactsForRecipes,
  autoRecipeIds,
  classifyDiscoveredRecipes,
  DEFAULT_RECIPE_ARTIFACTS,
  mergeRecipeLibrary,
  parseDiscoverOutput,
  RECIPE_LIBRARY,
  RECIPE_PLUGIN_VERSION,
  RecipeDefinition,
  recipeLabel,
  requiredPluginVersion
} from '../recipes';
import { getHtml, getPanelErrorHtml, Snapshot, SnapshotIssue } from './html';
import { getDecisionsHtml } from './decisionsPage';
import { getAuthorizationHtml, type AuthorizationFamily } from './authorizationPage';
import { getGatePageHtml, type GatePageAsk } from './gatePage';
import { buildAuthorizationFamilyCards } from './authorizationFamilies';
import {
  buildGateAsks,
  buildGatePrompt,
  markGateDelivered,
  pruneAnswers,
  readGateAnswers,
  readGateDelivery,
  writeGateAnswer,
  type GateAsk
} from '../gates';
import { readReleaseGateHistory } from '../releaseGateHistory';
import { explainReleaseChecks } from '../releaseGateReport';
import {
  deleteReleaseWaiver,
  previewReleaseWaiver,
  readReleaseWaiverEditor,
  saveReleaseWaiver,
  type ReleaseWaiverDraftInput
} from '../releaseGateEditor';
import type { ReleaseWaiver } from '../releaseGate';

interface RuleRecipe {
  recipe: string;
  artifact?: string;
  label: string;
}

/** Checkstyle 规则 → OpenRewrite 配方，用于问题级深度修复 */
const RULE_RECIPE: Record<string, RuleRecipe> = {
  UnusedImports: {
    recipe: 'org.openrewrite.java.RemoveUnusedImports',
    label: '清理无用导入'
  },
  RedundantImport: {
    recipe: 'org.openrewrite.java.RemoveUnusedImports',
    label: '清理无用导入'
  },
  SimplifyBooleanExpression: {
    recipe: 'org.openrewrite.staticanalysis.SimplifyBooleanExpression',
    artifact: 'org.openrewrite.recipe:rewrite-static-analysis:2.10.0',
    label: '简化布尔表达式'
  },
  UnnecessaryParentheses: {
    recipe: 'org.openrewrite.staticanalysis.UnnecessaryParentheses',
    artifact: 'org.openrewrite.recipe:rewrite-static-analysis:2.10.0',
    label: '去除多余括号'
  }
};

interface ScanSettingsInput {
  checkstyle?: boolean;
  gitleaks?: boolean;
  trivy?: boolean;
  spotbugs?: boolean;
  qcsec?: boolean;
  astgrep?: boolean;
  scanOnSave?: boolean;
  rewriteScan?: boolean;
  recipes?: string[];
  autoRecipes?: boolean;
  showAllRecipes?: boolean;
}

/** 把一行输出压到指定长度，避免进度条文字撑满通知 */
function clamp(value: string, limit = 64): string {
  const text = value.replace(/\s+/g, ' ').trim();
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

/** 安装脚本里的进度标识：优先用脚本自己打的 [qc] 标记，其次按关键字识别 */
function installStage(line: string): string | undefined {
  // 编码不匹配的输出（乱码）不当作进度展示
  if (line.includes('\uFFFD')) {
    return undefined;
  }
  const marker = /^\[qc\]\s*(.+)$/.exec(line);
  if (marker) {
    return clamp(marker[1], 64);
  }
  // curl / winget 的进度条会输出百分比，直接当进度用
  const percent = /(\d{1,3}(?:[.,]\d)?)\s*%/.exec(line);
  if (percent) {
    return `${/Install|安装/.test(line) ? '安装中' : '下载中'} ${percent[1]}%`;
  }
  if (/Downloading|正在下载|下载中|下载 /.test(line)) {
    return `下载中：${clamp(line, 48)}`;
  }
  if (/Installing|正在安装|安装中/.test(line)) {
    return `安装中：${clamp(line, 48)}`;
  }
  if (/Successfully installed|已成功安装|成功安装了/.test(line)) {
    return '安装完成，正在校验';
  }
  if (/Verifying|校验|sha256/i.test(line)) {
    return `校验：${clamp(line, 48)}`;
  }
  // 进度条、百分比、纯符号行没有意义，丢掉
  if (/[█▓▒░]/.test(line) || /^\s*\d+ ?%/.test(line) || /^[-\\|/]+\s*$/.test(line)) {
    return undefined;
  }
  return undefined;
}

/** mvn 输出里的进度：模块、阶段、下载、构建结果 */
function buildStage(line: string): string | undefined {
  const plain = line.replace(/^\[[A-Z]+\]\s*/, '');
  if (/^\[ERROR\]/.test(line)) {
    return `报错：${clamp(plain, 56)}`;
  }
  if (/^Downloading/i.test(line) || /^Downloaded/i.test(line)) {
    return clamp(plain, 56);
  }
  if (/^\[WARNING\]/.test(line)) {
    return undefined;
  }
  const info = /^\[INFO\]\s+(.+)$/.exec(line);
  if (!info) {
    return undefined;
  }
  const body = info[1].trim();
  const building = /^Building (.+)$/.exec(body);
  if (building) {
    return `构建模块 ${clamp(building[1], 48)}`;
  }
  const result = /^BUILD (SUCCESS|FAILURE)/.exec(body);
  if (result) {
    return result[1] === 'SUCCESS' ? '构建成功，整理产物' : '构建失败';
  }
  const phase = /^--- (\S+?)(?::| )/.exec(body);
  if (phase) {
    return `执行 ${clamp(phase[1], 40)}`;
  }
  if (/^Nothing to compile|Nothing to compile/i.test(body)) {
    return '无需编译，直接打包';
  }
  if (/^Total time|^Finished at/i.test(body)) {
    return undefined;
  }
  return clamp(body, 56);
}

/** 同一 GA 只保留一个坐标，避免内置配方包与用户配置重复加载 */
function dedupeArtifacts(items: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of items) {
    const ga = item.split(':').slice(0, 2).join(':');
    if (!ga || seen.has(ga)) {
      continue;
    }
    seen.add(ga);
    result.push(item);
  }
  return result;
}

/** 读取项目源码编码，缺失时按 UTF-8 处理 */
function sourceEncoding(root: string): string {
  try {
    const pom = fs.readFileSync(path.join(root, 'pom.xml'), 'utf8');
    const property = /<project\.build\.sourceEncoding>\s*([^<]+?)\s*<\/project\.build\.sourceEncoding>/i.exec(pom);
    if (property) {
      return property[1].trim();
    }
    const compiler = /<encoding>\s*([^<]+?)\s*<\/encoding>/i.exec(pom);
    if (compiler) {
      return compiler[1].trim();
    }
  } catch {
    // pom 不可读时按 UTF-8 处理
  }
  return 'UTF-8';
}

/**
 * OpenRewrite 读写源码用的是 JVM 默认字符集（file.encoding），
 * Windows 上默认编码不一定是 UTF-8，会把中文注释读成乱码再写进补丁。
 * 这里把 Maven 进程的默认字符集对齐到项目源码编码。
 */
function encodingEnv(encoding: string): NodeJS.ProcessEnv {
  const option = `-Dfile.encoding=${encoding}`;
  const current = process.env.MAVEN_OPTS ?? '';
  const merged = /-Dfile\.encoding=\S+/.test(current)
    ? current.replace(/-Dfile\.encoding=\S+/g, option)
    : `${current} ${option}`.trim();
  return { MAVEN_OPTS: merged };
}

function createNonce(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let text = '';
  for (let i = 0; i < 32; i += 1) {
    text += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return text;
}

/** 读 quality_finalize 的插件口径报告：面板不自己算，避免出现第二套数字 */
function readFinalSummary(
  root: string,
  run?: ReturnType<typeof runSnapshot>
): Snapshot['final'] | undefined {
  const file = path.join(root, '.quality-center', 'final-report.json');
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, any>;
    const baseline = raw.baseline as { total?: number; at?: string } | undefined;
    const current = raw.current as
      | { total?: number; at?: string; informational?: number; effectiveTotal?: number }
      | undefined;
    if (!baseline || !current) {
      return undefined;
    }
    // 新一轮 AI 已经开始：上一轮的验收报告不再代表当前账本
    if (run && run.startedAt && current.at && Date.parse(run.startedAt) > Date.parse(String(current.at))) {
      return undefined;
    }
    const delta = (raw.delta as Record<string, any> | undefined) ?? {};
    const plan = (raw.plan as Record<string, any> | undefined) ?? {};
    const build = (raw.build as Record<string, any> | undefined) ?? {};
    const tests = build.tests as { state?: string } | string | undefined;
    const planId = plan.planId ? String(plan.planId) : undefined;
    const releaseHistory = readReleaseGateHistory(root, 10).map((item) => ({
      at: item.at,
      decision: item.decision,
      checkSummary: item.checkSummary
    }));
    const releaseRemedies = raw.release && Array.isArray(raw.release.checks)
      ? explainReleaseChecks(raw.release.checks, root)
          .filter((item) => item.status === 'fail')
          .map((item) => ({
            id: item.id,
            action: item.remedy.action,
            command: item.remedy.command ?? '',
            owner: item.remedy.owner
          }))
      : undefined;
    // 报告里已经算好的剩余项优先；老报告没有 remaining 时再回读计划文件
    const remainingRaw = (raw.remaining as Record<string, any> | undefined) ?? {};
    let planSkipped: NonNullable<Snapshot['final']>['planSkipped'] = Array.isArray(remainingRaw.policyDenied)
      ? remainingRaw.policyDenied.map((item: Record<string, any>) => ({
          packageName: String(item.packageName ?? ''),
          installedVersion: item.installedVersion ? String(item.installedVersion) : undefined,
          fixedVersion: item.fixedVersion ? String(item.fixedVersion) : undefined,
          cveCount: item.cveCount !== undefined ? Number(item.cveCount) : undefined,
          reason: item.reason ? String(item.reason) : undefined,
          decision: 'policy-denied'
        }))
      : [];
    let planCrossLine: NonNullable<Snapshot['final']>['planCrossLine'] = Array.isArray(remainingRaw.crossLine)
      ? remainingRaw.crossLine.map((item: Record<string, any>) => ({
          packageName: String(item.packageName ?? ''),
          from: item.from ? String(item.from) : undefined,
          to: String(item.to ?? '')
        }))
      : [];
    if (planId && !planSkipped.length && !planCrossLine.length) {
      try {
        const planFile = path.join(root, '.quality-center', 'upgrade', planId, 'plan.json');
        const planRaw = JSON.parse(fs.readFileSync(planFile, 'utf8')) as Record<string, any>;
        planSkipped = Array.isArray(planRaw.skipped)
          ? planRaw.skipped.map((item: Record<string, any>) => ({
              packageName: String(item.packageName ?? ''),
              installedVersion: item.installedVersion ? String(item.installedVersion) : undefined,
              fixedVersion: item.fixedVersion ? String(item.fixedVersion) : undefined,
              cveCount: item.cveCount !== undefined ? Number(item.cveCount) : undefined,
              reason: item.reason ? String(item.reason) : undefined,
              decision: item.decision ? String(item.decision) : undefined
            }))
          : [];
        planCrossLine = Array.isArray(planRaw.candidates)
          ? planRaw.candidates
              .filter((item: Record<string, any>) => item.crossLine === true)
              .map((item: Record<string, any>) => ({
                packageName: String(item.packageName ?? ''),
                from: item.from ? String(item.from) : undefined,
                to: String(item.to ?? '')
              }))
          : [];
      } catch {
        planSkipped = [];
        planCrossLine = [];
      }
    }
    let issuesAt = '';
    try {
      const issues = JSON.parse(
        fs.readFileSync(path.join(root, '.quality-center', 'issues.json'), 'utf8')
      ) as { generatedAt?: string };
      issuesAt = issues.generatedAt ?? '';
    } catch {
      issuesAt = '';
    }
    // 收尾后又手动扫了一次：旧报告不再代表当前账本；仍然展示，但标成上一轮
    const staleReason =
      issuesAt && String(current.at ?? '') && Date.parse(issuesAt) > Date.parse(String(current.at ?? '')) + 2000
        ? 'newer-scan'
        : undefined;
    // 旧版收尾（≤0.32.60）把“已授权、AI 可批量处理”的规则族重复算进人工：
    // static-residual 恰好等于可执行族合计。报告是既成事实，但面板不能跟着显示假数字，
    // 所以在这里做一次统一校正——所有卡（流程、总览、下一步）都读同一份，才不会互相打脸。
    const rawCompletionItems = Array.isArray(raw.completion?.items)
      ? (raw.completion.items as Record<string, any>[]).map((item) => ({
          kind: item.kind !== undefined ? String(item.kind) : undefined,
          id: item.id !== undefined ? String(item.id) : undefined,
          count: item.count !== undefined ? Number(item.count) : undefined,
          status: item.status !== undefined ? String(item.status) : undefined,
          reason: item.reason !== undefined ? String(item.reason) : undefined
        }))
      : undefined;
    const familyExecutable = (rawCompletionItems ?? [])
      .filter((item) => item.kind === 'rule-family' && item.status !== 'manual')
      .reduce((sum, item) => sum + Number(item.count ?? 0), 0);
    const residualDuplicated =
      familyExecutable > 0 &&
      (rawCompletionItems ?? []).some(
        (item) => item.id === 'static-residual' && Number(item.count ?? 0) === familyExecutable
      );
    const manualRaw = Number(raw.completion?.manual ?? 0);
    const manualCorrected = residualDuplicated ? Math.max(0, manualRaw - familyExecutable) : manualRaw;
    const countsRaw = raw.counts && typeof raw.counts === 'object' ? raw.counts : undefined;
    const fixLegacyManual = (text: string): string =>
      residualDuplicated ? text.split(String(manualRaw)).join(String(manualCorrected)) : text;
    const readinessRaw = raw.readiness && typeof raw.readiness === 'object' ? raw.readiness : undefined;
    // 保留决定随时可能被撤销：账本比报告新时，先把「已决定保留」这个数换成账本的真值，
    // 其余数字仍来自报告——并在卡上写明“待下一次收尾刷新”，不假装全都实时。
    let ledgerNewer = false;
    let ledgerRetained: number | undefined;
    try {
      const ledgerRaw = JSON.parse(
        fs.readFileSync(path.join(root, '.quality-center', 'ledger.json'), 'utf8')
      ) as { at?: string; totals?: { retained?: number } };
      const ledgerMs = Date.parse(String(ledgerRaw.at ?? ''));
      const reportMs = fs.statSync(file).mtimeMs;
      if (Number.isFinite(ledgerMs) && ledgerMs > reportMs + 1000) {
        ledgerNewer = true;
        ledgerRetained = Number(ledgerRaw.totals?.retained ?? 0);
      }
    } catch {
      ledgerNewer = false;
    }
    return {
      baselineTotal: Number(baseline.total ?? 0),
      currentTotal: Number(current.total ?? 0),
      baselineAt: String(baseline.at ?? ''),
      currentAt: String(current.at ?? ''),
      added: Number(delta.added ?? 0),
      removed: Number(delta.removed ?? 0),
      totalChange: Number(delta.totalChange ?? Number(current.total ?? 0) - Number(baseline.total ?? 0)),
      planId,
      planApplied: plan.applied !== undefined ? Number(plan.applied) : undefined,
      planTotal: plan.total !== undefined ? Number(plan.total) : undefined,
      status: raw.status === 'blocked' ? 'blocked' : raw.status === 'completed' ? 'completed' : undefined,
      runClosed: raw.runClosed === true,
      releaseReady: raw.releaseReady === true,
      ...(typeof raw.releaseConfigError === 'string' && raw.releaseConfigError
        ? { releaseConfigError: raw.releaseConfigError }
        : {}),
      completion: raw.completion && typeof raw.completion === 'object'
        ? {
            eligibleRemaining: Number(raw.completion.eligibleRemaining ?? 0),
            manual: manualCorrected,
            blocked: Number(raw.completion.blocked ?? 0),
            ...((ledgerRetained !== undefined
              ? ledgerRetained
              : raw.completion.retained) !== undefined
              ? { retained: Number(ledgerRetained ?? raw.completion.retained ?? 0) }
              : {})
          }
        : undefined,
      ...(ledgerNewer ? { ledgerNewer: true } : {}),
      ...(rawCompletionItems
        ? {
            // 旧报告里 static-residual 这一条正是重复计入可执行族的那份，留着会让「934」的构成加起来还是 3131
            completionItems: residualDuplicated
              ? rawCompletionItems.filter((item) => item.id !== 'static-residual')
              : rawCompletionItems
          }
        : {}),
      ...(Array.isArray(raw.manualBreakdown) && raw.manualBreakdown.length
        ? {
            manualBreakdown: (raw.manualBreakdown as Record<string, any>[]).map((item) => ({
              id: String(item.id ?? ''),
              label: String(item.label ?? ''),
              count: Number(item.count ?? 0),
              why: String(item.why ?? ''),
              rules: Array.isArray(item.rules)
                ? (item.rules as Record<string, any>[]).map((rule) => ({
                    rule: String(rule.rule ?? ''),
                    count: Number(rule.count ?? 0)
                  }))
                : undefined,
              open: item.open === 'authorization' || item.open === 'decisions' ? item.open : undefined
            }))
          }
        : {}),
      ...(typeof raw.releasePolicy?.maxManualItems === 'number'
        ? { maxManualItems: Number(raw.releasePolicy.maxManualItems) }
        : {}),
      scopeNotRun: Array.isArray(raw.scopeCoverage)
        ? raw.scopeCoverage
            .filter((item: Record<string, any>) => item.status === 'not-run' && Number(item.openCount ?? 0) > 0)
            .map((item: Record<string, any>) => ({
              label: String(item.label ?? item.scope ?? ''),
              openCount: Number(item.openCount ?? 0)
            }))
        : undefined,
      currentInformational:
        current.informational !== undefined ? Number(current.informational) : undefined,
      currentEffective: current.effectiveTotal !== undefined ? Number(current.effectiveTotal) : undefined,
      counts: countsRaw
        ? {
            fixed: Number(countsRaw.fixed ?? 0),
            eligibleRemaining: Number(countsRaw.eligibleRemaining ?? 0),
            blockedPolicy: Number(countsRaw.blockedPolicy ?? 0),
            manual: residualDuplicated ? manualCorrected : Number(countsRaw.manual ?? 0),
            acceptedRisk: Number(countsRaw.acceptedRisk ?? 0),
            ...(countsRaw.retained !== undefined ? { retained: Number(countsRaw.retained ?? 0) } : {}),
            ...(countsRaw.informational !== undefined ? { informational: Number(countsRaw.informational ?? 0) } : {})
          }
        : undefined,
      risks: Array.isArray(raw.risks)
        ? raw.risks.map((item: Record<string, any>) => ({
            riskId: String(item.riskId ?? ''),
            level: item.level === 'P0' || item.level === 'P2' ? item.level : 'P1',
            title: String(item.title ?? ''),
            change: String(item.change ?? ''),
            failureMode: item.failureMode ? String(item.failureMode) : undefined,
            options: Array.isArray(item.options) ? item.options.map((value: unknown) => String(value)) : undefined,
            recommended: item.recommended ? String(item.recommended) : undefined,
            verification: Array.isArray(item.verification)
              ? item.verification.map((value: unknown) => String(value))
              : undefined,
            acceptance: item.acceptance && typeof item.acceptance === 'object'
              ? {
                  status: item.acceptance.status ? String(item.acceptance.status) : undefined,
                  acceptedBy: item.acceptance.acceptedBy ? String(item.acceptance.acceptedBy) : undefined,
                  mitigation: item.acceptance.mitigation ? String(item.acceptance.mitigation) : undefined,
                  expiresAt: item.acceptance.expiresAt ? String(item.acceptance.expiresAt) : undefined,
                  ...(item.acceptance.incomplete ? { incomplete: true } : {})
                }
              : undefined
          }))
        : undefined,
      readiness: readinessRaw
        ? {
            level:
              readinessRaw.level === 'ready' || readinessRaw.level === 'conditional'
                ? readinessRaw.level
                : 'blocked',
            blockers: Array.isArray(readinessRaw.blockers)
              ? readinessRaw.blockers.map((item: unknown) => fixLegacyManual(String(item)))
              : [],
            conditions: Array.isArray(readinessRaw.conditions)
              ? readinessRaw.conditions.map((item: unknown) => fixLegacyManual(String(item)))
              : [],
            nextActions: Array.isArray(readinessRaw.nextActions)
              ? readinessRaw.nextActions.map((item: unknown) => fixLegacyManual(String(item)))
              : []
          }
        : undefined,
      release: raw.release && typeof raw.release === 'object'
        ? {
            decision:
              raw.release.decision === 'PASS' || raw.release.decision === 'WAIVER'
                ? raw.release.decision
                : 'DENY',
            checks: Array.isArray(raw.release.checks)
              ? raw.release.checks.map((item: Record<string, any>) => ({
                  id: String(item.id ?? ''),
                  label: String(item.label ?? item.id ?? ''),
                  status:
                    item.status === 'pass' || item.status === 'waived' ? item.status : 'fail',
                  actual:
                    typeof item.actual === 'boolean' || typeof item.actual === 'number'
                      ? item.actual
                      : String(item.actual ?? ''),
                  limit:
                    typeof item.limit === 'boolean' || typeof item.limit === 'number'
                      ? item.limit
                      : item.limit === undefined
                        ? undefined
                        : String(item.limit),
                  detail: String(item.detail ?? '')
                }))
              : [],
            whyNotPass: Array.isArray(raw.release.whyNotPass)
              ? raw.release.whyNotPass.map((item: unknown) => String(item))
              : [],
            waived: Array.isArray(raw.release.waived)
              ? raw.release.waived.map((item: Record<string, any>) => ({
                  check: String(item.check ?? ''),
                  covers: Array.isArray(item.covers)
                    ? item.covers.map((cover: unknown) => String(cover))
                    : undefined,
                  reasonCode: String(item.reasonCode ?? ''),
                  control: String(item.control ?? ''),
                  owner: String(item.owner ?? ''),
                  approvedBy: String(item.approvedBy ?? ''),
                  expiresAt: String(item.expiresAt ?? ''),
                  evidence: item.evidence && typeof item.evidence === 'object'
                    ? {
                        build: String(item.evidence.build ?? ''),
                        tests: String(item.evidence.tests ?? ''),
                        scan: String(item.evidence.scan ?? ''),
                        fixes: String(item.evidence.fixes ?? '')
                      }
                    : undefined
                }))
              : [],
            evidence: raw.release.evidence && typeof raw.release.evidence === 'object'
              ? {
                  build: String(raw.release.evidence.build ?? ''),
                  tests: String(raw.release.evidence.tests ?? ''),
                  scan: String(raw.release.evidence.scan ?? ''),
                  fixes: String(raw.release.evidence.fixes ?? '')
                }
              : undefined,
            waiverStates: Array.isArray(raw.release.waiverStates)
              ? raw.release.waiverStates.map((item: Record<string, any>) => ({
                  id: String(item.id ?? ''),
                  check: String(item.check ?? ''),
                  status:
                    item.status === 'applied' || item.status === 'invalid' ? item.status : 'unused',
                  reason: item.reason ? String(item.reason) : undefined
                }))
              : undefined,
            schemaVersion: raw.release.schemaVersion === '1' ? '1' : '2'
          }
        : undefined,
      ruleFamilies: Array.isArray(raw.ruleFamilies)
        ? raw.ruleFamilies.map((item: Record<string, any>) => ({
            id: String(item.id ?? ''),
            label: String(item.label ?? ''),
            action: String(item.action ?? 'manual'),
            count: Number(item.count ?? 0),
            reason: String(item.reason ?? '')
          }))
        : undefined,
      ruleFamilyBacklogCount: Array.isArray(raw.ruleFamilyBacklog)
        ? raw.ruleFamilyBacklog.reduce((sum: number, item: Record<string, any>) => sum + Number(item.count ?? 0), 0)
        : undefined,
      buildOk: build.ok === undefined ? undefined : build.ok === true,
      tests: typeof tests === 'string' ? tests : tests?.state,
      releaseHistory,
      releaseRemedies,
      reportFile: raw.reportFile ? String(raw.reportFile) : '.quality-center/final-report.json',
      bySource:
        delta.bySource && typeof delta.bySource === 'object'
          ? (delta.bySource as Record<string, { before: number; after: number; change: number }>)
          : undefined,
      newlyVisible: Array.isArray(delta.newlyVisible) ? delta.newlyVisible.map((item: unknown) => String(item)) : [],
      blocked: Array.isArray(raw.blocked) ? raw.blocked.map((item: unknown) => String(item)) : [],
      planSkipped,
      planCrossLine,
      stale: staleReason ? true : undefined,
      staleReason
    };
  } catch {
    return undefined;
  }
}

interface AcceptedRiskHit {
  status: string;
  acceptedBy?: string;
  mitigation?: string;
  expiresAt?: string;
}

interface RiskDecisionRecord {
  option?: string;
  text?: string;
  at?: string;
  custom?: boolean;
  confirmed?: boolean;
  runId?: string;
  signature?: string;
  deliveredAt?: string;
  deliveredRunId?: string;
}

/** 风险卡内容指纹：同 ID 的卡改过内容，旧决策就不能继续算“已执行” */
function riskSignature(risk: Record<string, any>): string {
  let hash = 2166136261;
  const raw = JSON.stringify([
    risk.riskId,
    risk.title,
    risk.change,
    risk.impact,
    risk.evidence,
    risk.failureMode,
    risk.options
  ]);
  for (let i = 0; i < raw.length; i += 1) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/** 用户在决策页确认的方案；和“接受残风险”分开记录 */
function readRiskDecisions(
  root: string,
  runId?: string
): Record<string, RiskDecisionRecord> {
  const result: Record<string, RiskDecisionRecord> = {};
  try {
    const raw = JSON.parse(
      fs.readFileSync(path.join(root, '.quality-center', 'risk-decisions.json'), 'utf8')
    ) as { decisions?: Array<Record<string, any>> };
    for (const item of raw.decisions ?? []) {
      const riskId = String(item.riskId ?? '');
      if (!riskId) {
        continue;
      }
      const recordRun = item.runId ? String(item.runId) : undefined;
      // 旧 run 的决策不再参与本轮：留给审计，不参与展示与复制
      if (recordRun && runId && recordRun !== runId) {
        continue;
      }
      result[riskId] = {
        option: item.option ? String(item.option) : undefined,
        text: item.text ? String(item.text) : undefined,
        at: item.chosenAt ? String(item.chosenAt) : item.at ? String(item.at) : undefined,
        custom: Boolean(item.custom),
        confirmed: item.confirmed !== false,
        runId: recordRun,
        signature: item.signature ? String(item.signature) : undefined,
        deliveredAt: item.deliveredAt ? String(item.deliveredAt) : undefined,
        deliveredRunId: item.deliveredRunId ? String(item.deliveredRunId) : undefined
      };
    }
  } catch {
    // 没有决策文件时返回空表
  }
  return result;
}

/**
 * 决策是否已经交付给 AI 执行过。
 * 新记录看 deliveredAt；历史记录没有这个字段时，用审计里的 renewed/accepted
 * （必须晚于决策 2 秒以上，排除面板确认时同一秒写入的接受）作为“AI 已执行”的证据。
 */
function markDeliveredDecisions(
  root: string,
  decisions: Record<string, RiskDecisionRecord>
): Record<string, RiskDecisionRecord & { delivered?: boolean }> {
  const later: Record<string, string> = {};
  try {
    const audit = fs.readFileSync(path.join(root, '.quality-center', 'risk-audit.jsonl'), 'utf8');
    for (const line of audit.split(/\r?\n/)) {
      if (!line.trim()) {
        continue;
      }
      try {
        const item = JSON.parse(line) as { at?: string; event?: string; riskId?: string };
        if (!item.at || !item.riskId || (item.event !== 'renewed' && item.event !== 'accepted')) {
          continue;
        }
        if (!later[item.riskId] || Date.parse(item.at) > Date.parse(later[item.riskId])) {
          later[item.riskId] = item.at;
        }
      } catch {
        // 单行坏掉不影响其它审计
      }
    }
  } catch {
    // 没有审计文件就只认 deliveredAt
  }
  const result: Record<string, RiskDecisionRecord & { delivered?: boolean }> = {};
  for (const [riskId, record] of Object.entries(decisions)) {
    const chosen = Date.parse(record.at ?? '');
    const hit = later[riskId];
    const inferred =
      Boolean(record.deliveredAt) ||
      Boolean(hit && Number.isFinite(chosen) && Date.parse(hit) > chosen + 2000);
    result[riskId] = { ...record, delivered: inferred };
  }
  return result;
}

/** 这张卡是否已经不需要用户再决策：已接受，或已确认且风险内容没变 */
function decisionClosesRisk(
  risk: Record<string, any>,
  decision?: RiskDecisionRecord & { delivered?: boolean }
): boolean {
  if (risk.acceptance?.status === 'accepted') {
    return true;
  }
  if (!decision?.confirmed) {
    return false;
  }
  // 已确认但还没复制给 AI 的，仍然要进入这一次复制
  if (!decision.delivered) {
    return false;
  }
  // 同一 riskId 的卡改过内容（标题/改动/证据/方案变了）就要求重新决策
  if (decision.signature && decision.signature !== riskSignature(risk)) {
    return false;
  }
  return true;
}

/** 把已确认的决策叠加到侧栏快照：否则决策页做完了，侧栏还在按“未接受”数列风险卡 */
function applyPanelDecisions(
  root: string,
  final: Snapshot['final'],
  runId?: string
): Snapshot['final'] {
  if (!final?.risks) {
    return final;
  }
  const decisions = markDeliveredDecisions(root, readRiskDecisions(root, runId));
  return {
    ...final,
    risks: final.risks.map((risk) => {
      const decision = decisions[risk.riskId];
      return decision?.confirmed
        ? {
            ...risk,
            decision: {
              confirmed: true,
              option: decision.option,
              text: decision.text,
              custom: decision.custom,
              delivered: decision.delivered
            }
          }
        : risk;
    })
  };
}

/** 面板签过字的接受要立刻覆盖报告里的 pending，主面板和决策页共用 */
function applyAcceptedRisks(
  root: string,
  final: Snapshot['final'] | undefined
): Snapshot['final'] | undefined {
  if (!final || !final.risks || !final.risks.length) {
    return final;
  }
  const hits = readAcceptedRiskHits(root);
  return {
    ...final,
    risks: final.risks.map((risk) => {
      const hit = hits.get(risk.riskId);
      return hit ? { ...risk, acceptance: { ...(risk.acceptance ?? {}), ...hit } } : risk;
    })
  };
}

function readAcceptedRiskHits(root: string): Map<string, AcceptedRiskHit> {
  const hits = new Map<string, AcceptedRiskHit>();
  try {
    const raw = JSON.parse(
      fs.readFileSync(path.join(root, '.quality-center', 'accepted-risks.json'), 'utf8')
    ) as { risks?: Array<Record<string, any>> };
    for (const item of raw.risks ?? []) {
      const riskId = String(item.riskId ?? '');
      const acceptance = item.acceptance as Record<string, any> | undefined;
      if (!riskId || !acceptance || acceptance.status !== 'accepted') {
        continue;
      }
      hits.set(riskId, {
        status: 'accepted',
        acceptedBy: acceptance.acceptedBy ? String(acceptance.acceptedBy) : undefined,
        mitigation: acceptance.mitigation ? String(acceptance.mitigation) : undefined,
        expiresAt: acceptance.expiresAt ? String(acceptance.expiresAt) : undefined
      });
    }
  } catch {
    // 没有文件或格式异常时保持报告原状
  }
  return hits;
}

function defaultRiskExpiry(): string {
  const date = new Date();
  date.setDate(date.getDate() + 180);
  return date.toISOString().slice(0, 10);
}

/**
 * 一次性授权的人可读投影：面板据此显示“补授权”入口，
 * 而不是让用户去翻 .quality-center/authorization.json。
 */
function describeAuthorization(
  root: string
): { exists: boolean; active: boolean; status: string; authorizationId?: string; expiresAt?: string } {
  const loaded = loadAuthorization(root);
  if (!loaded.exists) {
    return { exists: false, active: false, status: 'missing' };
  }
  const active = isAuthorizationActive(loaded);
  return {
    exists: true,
    active,
    status: loaded.status,
    authorizationId: loaded.value?.authorizationId,
    expiresAt: loaded.value?.expiresAt
  };
}

/**
 * 老报告里没有 manualBreakdown 时，现算一份带规则明细的构成。
 *
 * 为什么必须在插件侧算：用户打开面板时手上往往是上一次收尾留下的报告，
 * 只显示“734 项未归类”等于换了个说法继续糊弄人，得让他看见是哪些规则。
 * 按 issues.json / final-report.json 的 mtime 缓存，避免每秒刷新都重读 4MB。
 */
const manualBreakdownCache = new Map<
  string,
  { stamp: string; value: NonNullable<Parameters<typeof buildGateAsks>[0]['manual']>['breakdown'] }
>();
function manualBreakdownFromIssues(
  root: string,
  items: { kind?: string; id?: string; count?: number; reason?: string }[]
): NonNullable<Parameters<typeof buildGateAsks>[0]['manual']>['breakdown'] {
  const files = ['issues.json', 'final-report.json'].map((name) => path.join(root, '.quality-center', name));
  let stamp = files.join('|');
  try {
    stamp = files.map((file) => String(fs.statSync(file).mtimeMs)).join('|');
  } catch {
    return undefined;
  }
  const cached = manualBreakdownCache.get(root);
  if (cached && cached.stamp === stamp) {
    return cached.value;
  }
  let value: NonNullable<Parameters<typeof buildGateAsks>[0]['manual']>['breakdown'];
  try {
    const issues = readIssues(root);
    const counts = new Map<string, Map<string, number>>();
    for (const issue of issues) {
      const familyId = familyIdOfIssue(issue) ?? 'backlog';
      const bucket = counts.get(familyId) ?? new Map<string, number>();
      const rule = issue.rule || '(unknown)';
      bucket.set(rule, (bucket.get(rule) ?? 0) + 1);
      counts.set(familyId, bucket);
    }
    const top = (familyId: string): { rule: string; count: number }[] =>
      [...(counts.get(familyId) ?? new Map<string, number>()).entries()]
        .map(([rule, count]) => ({ rule, count }))
        .sort((left, right) => right.count - left.count)
        .slice(0, 12);
    /**
     * 老报告里的 reason 是机器话（“规则族 xxx 已转人工/被拒绝，不再自动批量处理”），
     * 既不说是哪类问题，也不说为什么不能自动改。这里按规则族表重新写一遍人话。
     */
    value = items
      .filter((item) => Number(item.count ?? 0) > 0)
      .map((item) => {
        const familyId = String(item.id ?? '');
        const family = RULE_FAMILY_TABLE.find((candidate) => candidate.id === familyId);
        const isBacklog = item.kind === 'rule-family' && familyId === 'backlog';
        const rules = item.kind === 'rule-family' ? top(isBacklog ? 'backlog' : familyId) : undefined;
        const label = isBacklog
          ? '还没归类的 SpotBugs 规则'
          : family
            ? family.label
            : item.kind === 'secrets'
              ? '密钥历史清理'
              : item.kind === 'manual'
                ? '没进规则表的项'
                : String(item.id ?? '人工项');
        const why = isBacklog
          ? '这些规则不在批量修复清单里（79 条，命中最多的几条列在下面），插件没有对应改法，只能人工逐条判断。'
          : family
            ? family.reason
            : String(item.reason ?? '');
        return {
          label,
          count: Number(item.count ?? 0),
          why,
          ...(rules && rules.length
            ? { rules: rules.map((rule) => ({ rule: ruleDisplayName(rule.rule), count: rule.count })) }
            : {})
        };
      });
  } catch {
    value = undefined;
  }
  manualBreakdownCache.set(root, { stamp, value });
  return value;
}

/**
 * 把收尾结论里「只有人能定」的项变成带选项的问题（面板和复制走同一份，避免两套判断）。
 */
function computeGateAsks(
  final: {
    readiness?: { blockers?: string[]; conditions?: string[] };
    risks?: { acceptance?: { status?: string }; decision?: { confirmed?: boolean } }[];
    completion?: {
      manual?: number;
      items?: { kind?: string; id?: string; count?: number; status?: string; reason?: string }[];
    };
    completionItems?: { kind?: string; id?: string; count?: number; status?: string; reason?: string }[];
    maxManualItems?: number;
    manualBreakdown?: {
      id: string;
      label: string;
      count: number;
      why: string;
      rules?: { rule: string; count: number }[];
      open?: 'authorization' | 'decisions';
    }[];
    releasePolicy?: { maxManualItems?: number };
  } | undefined,
  next: { state?: string; plan?: unknown } | undefined,
  auth: { exists?: boolean; active?: boolean; status?: string; authorizationId?: string; expiresAt?: string } | undefined,
  root?: string
): GateAsk[] {
  if (!final) {
    return [];
  }
  const pendingRisks = (final.risks ?? []).filter((risk) => {
    const accepted = risk.acceptance && risk.acceptance.status === 'accepted';
    const decided = Boolean(risk.decision && risk.decision.confirmed);
    return !accepted && !decided;
  }).length;
  const manualCount = Number(final.completion?.manual ?? 0);
  const manualItems = (final.completionItems ?? final.completion?.items ?? []).filter(
    (item) => item.status === 'manual' && Number(item.count ?? 0) > 0
  );
  // 老报告没有 manualBreakdown：用账本条目兜底，能现算规则的就把规则补上
  const fallbackBreakdown = manualItems.map((item) => ({
    label:
      item.kind === 'rule-family'
        ? item.id === 'backlog'
          ? '规则表之外的规则（还没归类）'
          : `规则族 ${item.id}`
        : item.kind === 'secrets'
          ? '密钥历史清理'
          : item.kind === 'manual'
            ? '未归类的报告项'
            : String(item.id ?? '人工项'),
    count: Number(item.count ?? 0),
    why: String(item.reason ?? '')
  }));
  const derived = root ? manualBreakdownFromIssues(root, manualItems) : undefined;
  return buildGateAsks({
    readiness: final.readiness,
    auth,
    planStale: Boolean(next && next.state === 'stale' && next.plan),
    pendingRisks,
    ...(manualCount > 0
      ? {
          manual: {
            count: manualCount,
            limit: Number(final.maxManualItems ?? final.releasePolicy?.maxManualItems ?? 0),
            breakdown: final.manualBreakdown ?? derived ?? fallbackBreakdown
          }
        }
      : {})
  });
}

/**
 * 这个方案是否把风险留在系统里：保留/接受差异/容忍/延后 → 确认时同时登记残风险；
 * 回退/修复/移除/替换/迁移 → 是在消除风险，只记录决策，执行后由验证关闭。
 */
function keepsResidualRisk(option: string, text: string): boolean {
  const sentence = `${option} ${text}`;
  const keep = /保留|接受|容忍|维持现状|保持现状|暂不处理|延后处理|仍|放行/.test(sentence);
  const fix = /回退|修复|移除|替换|删除|迁移|重构/.test(sentence);
  return keep && !fix;
}

export class QualityViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  public static readonly viewId = 'qualityCenter.main';

  private view?: vscode.WebviewView;
  /** 面板 HTML 版本和扩展版本对不上的提醒只弹一次，避免每次重绘都跳提示 */
  private stalePanelWarned = false;
  /** 工作区里的项目列表；单项目时长度 1，面板不显示切换器 */
  private projects: DiscoveredProject[] = [];
  private activeProjectId = '';
  private projectSummaryCache = new Map<string, {
    mtime: number;
    total: number;
    critical: number;
    high: number;
    scanAt?: string;
  }>();
  /** 非当前项目里保存过文件：列表上标“有改动”，但不自动切换项目 */
  private projectDirty = new Set<string>();
  private projectListener?: vscode.Disposable;
  private agentFile?: string;
  /** 最近一次扫描的人可读报告；由扫描结果直接生成，不依赖 exportForAgent */
  private scanReportFile?: string;
  private deepFixState: { stage: string; startedAt: number; total: number; done: number } | null = null;
  private previewPanel?: vscode.WebviewPanel;
  private planDiffPanel?: vscode.WebviewPanel;
  /** 同一个 final-report 只自动打开一次，避免每轮 push 抢焦点 */
  private lastFinalReportOpenedAt = 0;
  /** 上一次 dry-run 的结果，工作区未变化时直接复用，避免重复预演 */
  private fixCache?: { key: string; patchFile?: string; files: string[] };
  /** 普通扫描后额外的深度预演结果：只记录可改文件，不自动打开预览 */
  private deepScanResult: {
    status: 'running' | 'done' | 'empty' | 'failed' | 'unavailable';
    files: number;
    patchFile?: string;
    at: number;
  } | null = null;
  private scanStartedAt: number | null = null;
  /** 扫描复用/重扫原因：面板扫描卡直接展示，不再只写输出日志 */
  private scanInputNote = '';
  private scanReused = false;
  private scanProgress: { done: number; total: number; active: string[] } = {
    done: 0,
    total: 0,
    active: []
  };
  private output?: vscode.OutputChannel;
  /** 外部 MCP/CLI 改动 .quality-center 时，面板靠监听文件回到同一份事实 */
  private watchers: vscode.Disposable[] = [];
  private watchRoot = '';
  private watchTimer?: NodeJS.Timeout;
  private lastRunRevision = '';
  /** 观察 AI 运行态反转：running → done，只自动补扫一次，避免 AI 收尾后仍显示旧结果 */
  private lastRunObserved?: { runId: string; status: string };
  private autoRescannedRuns = new Set<string>();
  private decisionsPanel: vscode.WebviewPanel | undefined;
  /** 授权页：和决策页一样开独立标签，逐族给解释与样本 */
  private authorizationPanel: vscode.WebviewPanel | undefined;
  /** 「需要你决定」页：发布策略/构建门禁这类带选项的问题统一在这里选完再确认 */
  private gatePanel: vscode.WebviewPanel | undefined;
  /** 授权页里点命中行用的编辑器组：记住它，避免每点一次就新切一组 */
  private authorizationLocationColumn: vscode.ViewColumn | undefined;
  /** MCP 接入状态：面板只显示缓存，真正的检测由按钮/初始化触发 */
  private mcpStatus: McpStatus = {
    state: 'checking',
    label: '检测 MCP…',
    detail: '正在检查项目 MCP 配置与本地服务。'
  };
  /** 本次面板会话只提醒一次，避免每次 push 都弹 */
  private mcpPrompted = false;
  private mcpRefreshTimer?: NodeJS.Timeout;

  constructor(
    private readonly runner: ScanRunner,
    private readonly context: vscode.ExtensionContext
  ) {
    setRunActor({ kind: 'panel' });
    this.initProjects();
    this.projectListener = vscode.workspace.onDidChangeWorkspaceFolders(() => this.refreshProjects());
  }

  dispose(): void {
    this.projectListener?.dispose();
    this.disposeWatchers();
    this.output?.dispose();
  }

  /** 当前项目根：多项目工作区由选择器决定，单项目时仍是原来的工作区根 */
  activeRoot(): string | undefined {
    return this.runner.root();
  }

  private workspaceStateKey(): string {
    const folders = (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.toString()).join('|');
    const workspaceFile = vscode.workspace.workspaceFile?.toString() ?? '';
    const hash = createHash('sha1').update(`${workspaceFile}|${folders}`).digest('hex').slice(0, 8);
    return `qualityCenter.activeProject:${hash}`;
  }

  /** 首次激活时确定当前项目；单项目不会显示选择器，多项目恢复上次选择 */
  /** 命令面板入口：和侧栏「去设置」打开同一页，用于侧栏点不动时的兜底 */
  async openGatePageFromCommand(): Promise<void> {
    await this.showGatePage();
  }

  /** 这一版扩展的版本号：面板 HTML 里也烤一份，用来发现“界面还是旧的” */
  extensionVersion(): string {
    const pkg = (this.context as vscode.ExtensionContext & { extension?: { packageJSON?: { version?: string } } })
      .extension?.packageJSON;
    return String(pkg?.version ?? '');
  }

  private initProjects(): void {
    if (this.projects.length > 0 && this.activeProjectId) {
      return;
    }
    const projects = discoverWorkspaceProjects();
    const saved = this.context.workspaceState.get<string>(this.workspaceStateKey());
    const activeId =
      projects.find((project) => project.id === saved)?.id ?? projects[0]?.id ?? '';
    this.projects = projects;
    this.activeProjectId = activeId;
    const active = projects.find((project) => project.id === activeId);
    this.runner.setActiveRoot(active?.root);
  }

  private refreshProjects(): void {
    const previous = this.activeProjectId;
    const projects = discoverWorkspaceProjects();
    const saved = this.context.workspaceState.get<string>(this.workspaceStateKey());
    const activeId =
      projects.find((project) => project.id === previous)?.id ??
      projects.find((project) => project.id === saved)?.id ??
      projects[0]?.id ??
      '';
    this.projects = projects;
    this.activeProjectId = activeId;
    const active = projects.find((project) => project.id === activeId);
    this.runner.setActiveRoot(active?.root);
    if (this.view) {
      this.ensureWatchers(active?.root ?? '');
      this.push();
    }
  }

  /** 用户主动切换项目；扫描/构建/写操作进行中时不允许切，避免结果和控制台串项目 */
  setActiveProject(id: string): void {
    if (!id || id === this.activeProjectId) {
      return;
    }
    const project = this.projects.find((item) => item.id === id);
    if (!project) {
      return;
    }
    if (this.runner.isRunning || this.deepFixState || this.taskState || this.runLocked()) {
      void vscode.window.showWarningMessage('当前项目正在扫描、构建或写入，完成后再切换项目。');
      return;
    }
    this.activeProjectId = id;
    this.runner.setActiveRoot(project.root);
    this.deepScanResult = null;
    this.fixCache = undefined;
    this.scanStartedAt = null;
    this.scanProgress = { done: 0, total: 0, active: [] };
    void this.context.workspaceState.update(this.workspaceStateKey(), id);
    this.disposeWatchers();
    this.ensureWatchers(project.root);
    this.push();
    void this.refreshMcpStatus();
  }

  /** 命令面板入口：直接弹项目列表 */
  async pickProject(): Promise<void> {
    if (this.projects.length <= 1) {
      void vscode.window.showInformationMessage('当前工作区只有一个项目，无需切换。');
      return;
    }
    const items = this.projects.map((project) => ({
      label: project.label,
      description: project.root === this.runner.root() ? '当前项目' : project.root,
      project
    }));
    const picked = await vscode.window.showQuickPick(items, {
      title: '切换质量中心项目',
      placeHolder: '选择要扫描、修复和升级的项目'
    });
    if (picked) {
      this.setActiveProject(picked.project.id);
    }
  }

  /**
   * 保存文件时调用：只扫描当前项目的文件。非当前项目只标“有改动”，
   * 不自动切换，避免用户正在看 A 时面板突然跳到 B。
   */
  shouldScanFile(file: string): boolean {
    const owner = projectForPath(this.projects, file);
    if (!owner) {
      return false;
    }
    if (owner.id !== this.activeProjectId) {
      if (!this.projectDirty.has(owner.id)) {
        this.projectDirty.add(owner.id);
        this.push();
      }
      return false;
    }
    this.projectDirty.delete(owner.id);
    return true;
  }

  private readProjectSummary(project: DiscoveredProject): {
    total: number;
    critical: number;
    high: number;
    scanAt?: string;
    hasResult: boolean;
  } {
    if (project.id === this.activeProjectId) {
      const result = this.runner.result;
      if (result) {
        return {
          total: result.issues.length,
          critical: result.issues.filter((issue) => issue.severity === 'critical').length,
          high: result.issues.filter((issue) => issue.severity === 'high').length,
          scanAt: new Date(result.finishedAt).toISOString(),
          hasResult: true
        };
      }
    }
    const file = path.join(project.root, '.quality-center', 'issues.json');
    try {
      const mtime = fs.statSync(file).mtimeMs;
      const cached = this.projectSummaryCache.get(project.id);
      if (cached && cached.mtime === mtime) {
        return { ...cached, hasResult: true };
      }
      const data = JSON.parse(fs.readFileSync(file, 'utf8')) as {
        generatedAt?: string;
        issues?: { severity?: string }[];
      };
      const issues = Array.isArray(data.issues) ? data.issues : [];
      const summary = {
        mtime,
        total: issues.length,
        critical: issues.filter((issue) => issue.severity === 'critical').length,
        high: issues.filter((issue) => issue.severity === 'high').length,
        scanAt: data.generatedAt
      };
      this.projectSummaryCache.set(project.id, summary);
      return { ...summary, hasResult: true };
    } catch {
      return { total: 0, critical: 0, high: 0, hasResult: false };
    }
  }

  private disposeWatchers(): void {
    this.watchers.splice(0).forEach((watcher) => watcher.dispose());
    this.watchRoot = '';
    if (this.watchTimer) {
      clearTimeout(this.watchTimer);
      this.watchTimer = undefined;
    }
    if (this.mcpRefreshTimer) {
      clearTimeout(this.mcpRefreshTimer);
      this.mcpRefreshTimer = undefined;
    }
  }

  /**
   * 监听事实文件而不是监听 MCP 进程：MCP 与扩展是不同进程，文件是唯一稳定的事件总线。
   * 写盘频繁时 250ms 合并成一次重建，避免面板被半截 JSON 或多次刷新打断。
   */
  private ensureWatchers(root: string): void {
    if (!root || (this.watchRoot === root && this.watchers.length > 0)) {
      return;
    }
    this.disposeWatchers();
    this.watchRoot = root;
    const patterns = [
      '.quality-center/run-state.json',
      '.quality-center/events.jsonl',
      '.quality-center/mcp-calls.jsonl',
      '.quality-center/issues.json',
      '.quality-center/scan-digest.json',
      '.quality-center/scan-baseline.json',
      '.quality-center/build-result.json',
      '.quality-center/final-report.json',
      '.quality-center/handoff.md',
      '.quality-center/upgrade/**/plan.json',
      '.quality-center/upgrade/**/steps.json',
      '.quality-center/upgrade/**/applied.json',
      '.quality-center/upgrade/**/reverted.json',
      'pom.xml'
    ];
    for (const pattern of patterns) {
      const watcher = vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(root, pattern)
      );
      const schedule = () => this.scheduleExternalRefresh();
      watcher.onDidChange(schedule);
      watcher.onDidCreate(schedule);
      watcher.onDidDelete(schedule);
      this.watchers.push(watcher);
    }
    // Trae 真正握手后会写 mcp-client.json；监听它把“已配置”升级成“已接入”，无需用户手动点。
    const clientWatcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(root, '.quality-center/mcp-client.json')
    );
    const onClient = () => this.scheduleMcpRefresh();
    clientWatcher.onDidChange(onClient);
    clientWatcher.onDidCreate(onClient);
    clientWatcher.onDidDelete(onClient);
    this.watchers.push(clientWatcher);
  }

  private scheduleMcpRefresh(): void {
    if (this.mcpRefreshTimer) {
      clearTimeout(this.mcpRefreshTimer);
    }
    this.mcpRefreshTimer = setTimeout(() => {
      this.mcpRefreshTimer = undefined;
      void this.refreshMcpStatus();
    }, 400);
  }

  private scheduleExternalRefresh(): void {
    if (this.runner.isRunning || this.deepFixState) {
      return;
    }
    if (this.watchTimer) {
      clearTimeout(this.watchTimer);
    }
    this.watchTimer = setTimeout(() => {
      this.watchTimer = undefined;
      const root = this.runner.root();
      if (!root) {
        return;
      }
      this.runner.reloadLedger();
      this.push();
    }, 250);
  }

  /** AI 正在推进时，面板的写操作必须让位，避免两个写入口互相覆盖 */
  private runLocked(): boolean {
    const root = this.runner.root();
    if (!root) {
      return false;
    }
    const state = readRunState(root);
    return !!state && state.status === 'running' && Date.now() - Date.parse(state.updatedAt) < 30 * 60_000;
  }

  /** 供保存触发等外部入口判断：AI 通过 MCP 正在推进时，不要叠加自动扫描 */
  agentRunActive(): boolean {
    return this.runLocked();
  }

  /**
   * 面板代替用户签字接受风险卡：写 accepted-risks.json（finalize 读它）+ 追加 risk-audit.jsonl。
   * 只接受 final-report 里已经存在、且还没接受过的卡，避免面板凭空造风险。
   */
  private acceptRisk(
    riskId: string,
    mitigation?: string,
    expiresAt?: string,
    option?: string,
    optionText?: string
  ): void {
    const root = this.runner.root();
    if (!root || !riskId) {
      return;
    }
    let report: { risks?: Array<Record<string, any>> } | undefined;
    try {
      report = JSON.parse(
        fs.readFileSync(path.join(root, '.quality-center', 'final-report.json'), 'utf8')
      ) as { risks?: Array<Record<string, any>> };
    } catch {
      report = undefined;
    }
    const risk = (report?.risks ?? []).find((item) => String(item.riskId ?? '') === riskId);
    if (!risk) {
      void vscode.window.showWarningMessage(`最终报告里找不到风险卡 ${riskId}；先重新收尾再接受。`);
      return;
    }
    const signer = os.userInfo().username || 'panel';
    const chosenPlan = option
      ? { option, optionText: optionText || undefined }
      : undefined;
    const accepted = {
      ...risk,
      acceptance: {
        status: 'accepted',
        acceptedBy: signer,
        acceptedAt: new Date().toISOString(),
        ...(chosenPlan ?? {}),
        mitigation:
          (mitigation && mitigation.trim()) ||
          (risk.recommended ? String(risk.recommended) : undefined) ||
          (Array.isArray(risk.options) && risk.options[0] ? String(risk.options[0]) : '按风险卡的缓解措施执行'),
        verification: Array.isArray(risk.verification) ? risk.verification.join('；').slice(0, 600) : undefined,
        expiresAt: expiresAt || defaultRiskExpiry()
      }
    };
    const file = path.join(root, '.quality-center', 'accepted-risks.json');
    let existing: Array<Record<string, any>> = [];
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as { risks?: Array<Record<string, any>> };
      existing = Array.isArray(raw.risks) ? raw.risks : [];
    } catch {
      existing = [];
    }
    const next = existing.filter((item) => String(item.riskId ?? '') !== riskId);
    next.push(accepted);
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(
        tmp,
        `${JSON.stringify({ schemaVersion: '1', updatedAt: new Date().toISOString(), risks: next }, null, 2)}\n`,
        'utf8'
      );
      fs.renameSync(tmp, file);
      fs.appendFileSync(
        path.join(root, '.quality-center', 'risk-audit.jsonl'),
        `${JSON.stringify({
          at: new Date().toISOString(),
          event: 'accepted',
          via: 'panel',
          riskId,
          level: risk.level,
          acceptedBy: signer,
          expiresAt: accepted.acceptance.expiresAt,
          mitigation: accepted.acceptance.mitigation,
          option: option || undefined,
          optionText: optionText || undefined
        })}\n`,
        'utf8'
      );
    } catch (error) {
      void vscode.window.showErrorMessage(
        `接受风险卡 ${riskId} 写入失败：${error instanceof Error ? error.message : String(error)}`
      );
      return;
    }
    this.log(`面板接受风险卡 ${riskId}（${signer}，到期 ${accepted.acceptance.expiresAt}）`);
    this.push();
    if (this.decisionsPanel) {
      this.renderDecisionsPage();
    }
  }

  /**
   * 用户在决策页确认某张风险卡的方案（含“其他”自定义）：写 risk-decisions.json + 审计。
   * 自定义文本按原文保存与转发，不用关键词猜它是否保留风险；是否接受由用户勾选决定。
   */
  private confirmRiskDecision(
    riskId: string,
    option: string,
    text: string,
    custom?: boolean,
    acceptResidual?: boolean
  ): void {
    const root = this.runner.root();
    if (!root || !riskId || !option) {
      return;
    }
    if (custom && !text.trim()) {
      void vscode.window.showWarningMessage(`风险卡 ${riskId} 选择「其他」时必须填写方案内容，不能为空。`);
      return;
    }
    let report: { risks?: Array<Record<string, any>> } | undefined;
    try {
      report = JSON.parse(
        fs.readFileSync(path.join(root, '.quality-center', 'final-report.json'), 'utf8')
      ) as { risks?: Array<Record<string, any>> };
    } catch {
      report = undefined;
    }
    const risk = (report?.risks ?? []).find((item) => String(item.riskId ?? '') === riskId);
    if (!risk) {
      void vscode.window.showWarningMessage(`最终报告里找不到风险卡 ${riskId}；先重新收尾再决策。`);
      return;
    }
    const signer = os.userInfo().username || 'panel';
    const run = runSnapshot(root);
    const file = path.join(root, '.quality-center', 'risk-decisions.json');
    let existing: Array<Record<string, any>> = [];
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as { decisions?: Array<Record<string, any>> };
      existing = Array.isArray(raw.decisions) ? raw.decisions : [];
    } catch {
      existing = [];
    }
    const next = existing.filter((item) => String(item.riskId ?? '') !== riskId);
    next.push({
      riskId,
      level: risk.level,
      title: risk.title,
      option,
      text,
      custom: Boolean(custom),
      confirmed: true,
      runId: run?.runId,
      signature: riskSignature(risk),
      chosenBy: signer,
      chosenAt: new Date().toISOString()
    });
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(
        tmp,
        `${JSON.stringify({ schemaVersion: '1', updatedAt: new Date().toISOString(), decisions: next }, null, 2)}\n`,
        'utf8'
      );
      fs.renameSync(tmp, file);
      fs.appendFileSync(
        path.join(root, '.quality-center', 'risk-audit.jsonl'),
        `${JSON.stringify({
          at: new Date().toISOString(),
          event: 'decision-confirmed',
          via: 'panel',
          riskId,
          option,
          text,
          custom: Boolean(custom),
          chosenBy: signer
        })}\n`,
        'utf8'
      );
    } catch (error) {
      void vscode.window.showErrorMessage(
        `记录风险卡 ${riskId} 的决策失败：${error instanceof Error ? error.message : String(error)}`
      );
      return;
    }
    this.log(`面板确认风险卡 ${riskId} 决策 ${option}${custom ? '（自定义）' : ''}（${signer}）`);
    // 自定义方案不做语义推断：勾了才接受，没勾就是纯执行方案；AI 的 A/B/C 才按选项文字判断。
    const keep = custom ? Boolean(acceptResidual) : keepsResidualRisk(option, text);
    if (keep) {
      this.acceptRisk(riskId, text, undefined, option, text);
      void vscode.window.showInformationMessage(
        custom
          ? `已确认 ${riskId}：你的原文已原样记录，并按你的勾选登记了残风险接受（默认复查 ${defaultRiskExpiry()}）。`
          : `已确认 ${riskId}：方案 ${option} 会保留残风险，已同时登记接受（默认复查 ${defaultRiskExpiry()}）。`
      );
      return;
    }
    const revoked = this.revokeRiskAcceptance(
      riskId,
      custom ? '自定义方案未勾选接受残风险' : `改选消除型方案 ${option}`
    );
    void vscode.window.showInformationMessage(
      revoked
        ? `已确认 ${riskId} 的决策（${custom ? '你的原文已原样记录' : `方案 ${option}`}）；未登记接受，已撤回先前的接受签字。`
        : `已确认 ${riskId} 的决策（${custom ? '你的原文已原样记录' : `方案 ${option}`}）；未登记接受，执行后用验证关闭。`
    );
    this.push();
    if (this.decisionsPanel) {
      this.renderDecisionsPage();
    }
  }

  /** 一次性把用户“还没交付”的决策交给 AI，并明确要求继续处理决策之外的剩余阻断 */
  private async copyAllDecisions(): Promise<void> {
    this.log('收到一次性复制决策请求');
    const root = this.runner.root();
    if (!root) {
      void vscode.window.showInformationMessage('还没有打开项目。');
      return;
    }
    const run = runSnapshot(root);
    const final = applyAcceptedRisks(root, readFinalSummary(root, run));
    const risks = final?.risks ?? [];
    if (!risks.length) {
      void vscode.window.showWarningMessage('本轮没有风险卡，没有可提交的决策。');
      return;
    }
    const decisions = markDeliveredDecisions(root, readRiskDecisions(root, run?.runId));
    // 已接受、或已经复制给 AI 执行过且风险卡内容没变的，都不再重复提交
    const openRisks = risks.filter((risk) => !decisionClosesRisk(risk, decisions[risk.riskId]));
    const missing = openRisks.filter((risk) => !decisions[risk.riskId]?.confirmed);
    if (missing.length) {
      void vscode.window.showWarningMessage(
        `还有 ${missing.length} 张风险卡未决策，暂不复制：${missing
          .map((risk) => `${risk.riskId}（${risk.title}）`)
          .join('、')}。请回到决策页逐张确认后再一次性提交。`
      );
      return;
    }
    // 选的是“保留/仍放行”这类方案但当时没登记接受（旧规则漏判）：复制前补上，避免 P0 又卡在“未接受”
    for (const risk of openRisks) {
      const decision = decisions[risk.riskId];
      if (
        risk.acceptance?.status !== 'accepted' &&
        decision?.confirmed &&
        keepsResidualRisk(decision.option ?? '', decision.text ?? '')
      ) {
        this.log(`复制前补登记残风险接受：${risk.riskId}`);
        this.acceptRisk(risk.riskId, decision.text, undefined, decision.option, decision.text);
      }
    }
    const finalAfter = applyAcceptedRisks(root, readFinalSummary(root, run));
    const risksAfter = finalAfter?.risks ?? risks;
    const entries = openRisks.map((risk) => {
      const decision = decisions[risk.riskId];
      return {
        riskId: risk.riskId,
        level: risk.level,
        title: risk.title,
        status: 'confirmed',
        option: decision?.option ?? '',
        custom: Boolean(decision?.custom),
        plan: decision?.text ?? '',
        acceptedBy: os.userInfo().username || 'panel',
        verification: Array.isArray(risk.verification)
          ? risk.verification.slice(0, 5).map((item) => String(item))
          : undefined
      };
    });
    let planStale: { planId: string } | undefined;
    try {
      const next = buildNextAction(root, { writeHandoff: false });
      if (next.state === 'stale' && next.plan) {
        planStale = { planId: next.plan.planId };
      }
    } catch {
      planStale = undefined;
    }
    // 决策只覆盖风险卡；收尾还有哪些阻断必须一起交给 AI，否则它执行完决策就停住了
    // 已接受的风险如果还出现在旧报告的 blockers 文案里（报告未重算），不再当作剩余阻断
    const acceptedIds = risksAfter
      .filter((risk) => risk.acceptance?.status === 'accepted')
      .map((risk) => risk.riskId);
    const remainingBlockers = (finalAfter?.readiness?.blockers ?? [])
      .map((item) => String(item))
      .filter((line) => !acceptedIds.some((riskId) => line.includes(riskId)));
    const remainingConditionCount = (finalAfter?.readiness?.conditions ?? []).length;
    // 旧决策只给 ID，不再复述标题/理由：AI 的上下文里已经有这些卡
    const alreadyHandledIds = risksAfter
      .filter((risk) => !openRisks.some((open) => open.riskId === risk.riskId))
      .filter((risk) => risk.acceptance?.status === 'accepted' || decisions[risk.riskId]?.delivered)
      .map((risk) => risk.riskId);
    const heading = entries.length
      ? `质量中心（${path.basename(root)}）：新增 ${entries.length} 条风险卡决策，请并入当前修复继续执行。`
      : `质量中心（${path.basename(root)}）：本轮没有新增风险卡决策，请继续当前修复并收尾。`;
    const lines: string[] = [heading];
    if (entries.length) {
      lines.push('', '新增决策：');
      entries.forEach((item) => {
        const option = item.custom ? '其他' : `方案 ${item.option}`;
        lines.push(`- ${item.riskId}（${item.level}，${option}）：${item.plan || '按该卡方案执行'}`);
        if (item.verification?.length) {
          lines.push(`  验证：${item.verification.join('；')}`);
        }
      });
    }
    if (alreadyHandledIds.length) {
      lines.push(
        '',
        `其余 ${alreadyHandledIds.length} 张已在当前上下文处理过（${alreadyHandledIds.join(
          '、'
        )}），不要重复执行，也不要重新征求选择。`
      );
    }
    if (remainingBlockers.length) {
      lines.push('', '继续收尾（决策只是一部分，执行完不要停）：');
      remainingBlockers.forEach((item) => lines.push(`- ${item}`));
      if (remainingConditionCount) {
        lines.push(
          `- 另有 ${remainingConditionCount} 项收尾条件（授权闸门/人工判断），按 quality_next 处理，不要越过未授权项。`
        );
      }
    }
    lines.push(
      '',
      '要求：',
      entries.length
        ? '1. custom 文本是用户逐字原文：按原文理解，不要改写、概括、补全或推断；有歧义先停下来问。'
        : '1. 不要重复执行上面列出的旧决策。'
    );
    if (entries.length) {
      lines.push('2. 按该卡 verification 复跑检查，并把结果写回台账/证据，不要只口头说完成。');
    }
    lines.push(
      `${entries.length ? 3 : 2}. 决策只是一部分：继续你当前的修复批次，优先把构建 package 补过、密钥轮换/清理、剩余可执行项按策略处理，不要只报告不动手。`
    );
    const auth = describeAuthorization(root);
    if (auth.active) {
      lines.push(`一次性授权 ${auth.authorizationId ?? ''} 生效中：按它的范围执行，清单外不要自行放行。`);
    } else {
      lines.push(
        '一次性授权当前没有生效（authorization.json 缺失或已失效）：需要授权的批次请停下来等我用插件「按规则族一次性授权」生成，不要自己写 authorization.json，也不要为了绕过闸门改策略。'
      );
    }
    if (planStale) {
      lines.push(
        `4. 若 quality_next 仍提示计划 ${planStale.planId} 过期：先 quality_upgrade_plan（replace=true）重算基线；这是重规划不是回滚，已完成的修复不要重做。`
      );
    }
    lines.push(
      `${planStale ? 5 : 4}. 不要替用户接受其他风险、不要跳过 verify、不要放行未授权项；前提不成立时停下来列原因和备选代价。`,
      `${planStale ? 6 : 5}. 全部完成后调用 quality_finalize，报告新的 readiness 与剩余阻断。`
    );
    try {
      await vscode.env.clipboard.writeText(lines.join('\n'));
    } catch (error) {
      void vscode.window.showErrorMessage(
        `写剪贴板失败：${error instanceof Error ? error.message : String(error)}`
      );
      return;
    }
    if (entries.length) {
      this.markDecisionsDelivered(
        root,
        entries.map((item) => item.riskId),
        run?.runId,
        planStale?.planId
      );
    }
    this.log(
      `一次性复制 ${entries.length} 张新决策（已交付 ${alreadyHandledIds.length} 张不重复）` +
        `${planStale ? '，含过期计划重算' : ''}；附带 ${remainingBlockers.length} 项剩余阻断`
    );
    this.push();
    if (this.decisionsPanel) {
      this.renderDecisionsPage();
    }
    void vscode.window.showInformationMessage(
      entries.length
        ? `已复制 ${entries.length} 张新决策${planStale ? '（含先重算过期计划）' : ''}，并附带 ${remainingBlockers.length} 项剩余阻断；粘贴给 AI 即可。`
        : `本轮没有新决策；已复制继续收尾的指令和 ${remainingBlockers.length} 项剩余阻断，粘贴给 AI 即可。`
    );
  }

  /** 复制成功即视为“已交付给 AI”：这批决策以后不再计入待决策、不重复提交 */
  private markDecisionsDelivered(
    root: string,
    riskIds: string[],
    runId?: string,
    planId?: string
  ): void {
    if (!riskIds.length) {
      return;
    }
    const file = path.join(root, '.quality-center', 'risk-decisions.json');
    let existing: Array<Record<string, any>> = [];
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as { decisions?: Array<Record<string, any>> };
      existing = Array.isArray(raw.decisions) ? raw.decisions : [];
    } catch {
      return;
    }
    const now = new Date().toISOString();
    const wanted = new Set(riskIds);
    const next = existing.map((item) =>
      wanted.has(String(item.riskId ?? ''))
        ? { ...item, deliveredAt: now, deliveredRunId: runId, deliveredPlanId: planId }
        : item
    );
    try {
      const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(
        tmp,
        `${JSON.stringify({ schemaVersion: '1', updatedAt: now, decisions: next }, null, 2)}\n`,
        'utf8'
      );
      fs.renameSync(tmp, file);
      fs.appendFileSync(
        path.join(root, '.quality-center', 'risk-audit.jsonl'),
        `${JSON.stringify({
          at: now,
          event: 'decisions-delivered',
          via: 'panel',
          riskIds,
          runId,
          planId
        })}\n`,
        'utf8'
      );
      this.log(`已把 ${riskIds.length} 张决策标记为交付（${riskIds.join('、')}）`);
    } catch (error) {
      this.log(`标记决策已交付失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /**
   * 用户把已接受的风险改成“回退/修复”这类消除型方案时，撤回旧的接受签字，
   * 否则 accepted-risks.json 会让 finalize 继续把这张卡当成已认可。
   */
  private revokeRiskAcceptance(riskId: string, reason: string): boolean {
    const root = this.runner.root();
    if (!root) {
      return false;
    }
    const file = path.join(root, '.quality-center', 'accepted-risks.json');
    let existing: Array<Record<string, any>> = [];
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as { risks?: Array<Record<string, any>> };
      existing = Array.isArray(raw.risks) ? raw.risks : [];
    } catch {
      return false;
    }
    if (!existing.some((item) => String(item.riskId ?? '') === riskId)) {
      return false;
    }
    const next = existing.filter((item) => String(item.riskId ?? '') !== riskId);
    try {
      const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(
        tmp,
        `${JSON.stringify({ schemaVersion: '1', updatedAt: new Date().toISOString(), risks: next }, null, 2)}\n`,
        'utf8'
      );
      fs.renameSync(tmp, file);
      fs.appendFileSync(
        path.join(root, '.quality-center', 'risk-audit.jsonl'),
        `${JSON.stringify({
          at: new Date().toISOString(),
          event: 'acceptance-revoked',
          via: 'panel',
          riskId,
          reason
        })}\n`,
        'utf8'
      );
    } catch (error) {
      void vscode.window.showWarningMessage(
        `撤回 ${riskId} 的接受签字失败：${error instanceof Error ? error.message : String(error)}`
      );
      return false;
    }
    this.log(`撤回风险卡 ${riskId} 的接受签字：${reason}`);
    return true;
  }

  private log(message: string): void {
    if (!this.output) {
      this.output = vscode.window.createOutputChannel('质量中心');
    }
    this.output.appendLine(`[${new Date().toLocaleTimeString()}] ${message}`);
  }

  /** 当前依赖漏洞条数：升级前后各取一次，用差值评估这次升级的真实收益 */
  private upgradeCveCount(): number {
    return (this.runner.result?.issues ?? []).filter((issue) => issue.source === 'trivy').length;
  }

  /** 开始一个多阶段任务：每个阶段对应进度条上的一只猫 */
  private beginDeepFix(stage: string, total: number): void {
    this.deepFixState = { stage, startedAt: Date.now(), total, done: 0 };
    this.log(stage);
    this.push();
  }

  private setDeepFixStage(stage: string): void {
    if (this.deepFixState) {
      this.deepFixState.stage = stage;
      this.deepFixState.done = Math.min(this.deepFixState.total, this.deepFixState.done + 1);
    }
    this.log(stage);
    this.push();
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    view.webview.options = { enableScripts: true };
    // 面板以前出过“整块空白 + 一直转圈”：一旦 resolve 里抛错，webview.html 就永远没被赋值，
    // 界面上什么都不显示，日志里也看不出是谁抛的。这里兜住：失败就把错误本身画进页面。
    try {
      this.initProjects();
      view.webview.html = getHtml(createNonce(), this.extensionVersion());
      this.log(`面板已打开（${path.basename(this.runner.root() || '未选项目')} · v${this.extensionVersion()}）`);
    } catch (error) {
      const detail = error instanceof Error ? `${error.message}\n\n${error.stack ?? ''}` : String(error);
      this.log(`面板渲染失败：${detail}`);
      view.webview.html = getPanelErrorHtml(createNonce(), detail);
    }
    view.webview.onDidReceiveMessage((message: {
      type?: string;
      file?: string;
      line?: number;
      url?: string;
      riskId?: string;
      mitigation?: string;
      expiresAt?: string;
      askId?: string;
      optionId?: string;
      note?: string;
    }) => {
      void this.handleMessage(message);
    });
    view.onDidDispose(() => {
      this.view = undefined;
    });
    view.onDidChangeVisibility(() => {
      if (view.visible && this.mcpStatus.state !== 'ready') {
        void this.refreshMcpStatus();
      }
    });
    const root = this.runner.root();
    if (root) {
      this.ensureWatchers(root);
    }
    this.push();
    void this.refreshMcpStatus();
    this.maybeDiscover();
  }

  private async handleMessage(message: {
    type?: string;
    file?: string;
    line?: number;
    url?: string;
    id?: number;
    pkg?: string;
    tool?: string;
    scope?: string;
    scopes?: string[];
    minSeverity?: string;
    repairMode?: string;
    options?: ScanSettingsInput;
    projectId?: string;
    index?: number;
    waiver?: ReleaseWaiver;
    requestId?: string;
    riskId?: string;
    mitigation?: string;
    expiresAt?: string;
    askId?: string;
    optionId?: string;
    note?: string;
  }): Promise<void> {
    const readOnly = new Set([
      'copy', 'copyIssue', 'openAgent', 'copySuggestion', 'explainBuild', 'openHandoff',
      'copyDrivePrompt', 'copyFlowPrompt', 'askAiDecisions', 'openDecisions', 'refreshDecisions',
      'closeDecisions', 'copyAllDecisions', 'copyScope', 'copyScopes', 'copyRemaining', 'copyReportOnly', 'analyzeStalePlan', 'checkMcp', 'openMcpConfig', 'open', 'openLink', 'openReport', 'openPlanDiff', 'saveSettings',
      'pauseScan', 'stopScan', 'cancelTask', 'openReleaseGate', 'previewReleaseWaiver',
      'gateAnswer', 'copyGateAnswers', 'openGate', 'panelReady', 'panelError'
    ]);
    if (message.type && !readOnly.has(message.type) && this.runLocked()) {
      void vscode.window.showWarningMessage(
        'Trae AI 正在通过 MCP 执行质量任务，面板写操作已锁定；等 AI 当前阶段结束或接管后再操作。'
      );
      return;
    }
    switch (message.type) {
      case 'selectProject':
        if (message.projectId) {
          this.setActiveProject(message.projectId);
        }
        break;
      case 'installTool':
        if (message.tool) {
          await this.installTool(message.tool as ToolId);
        }
        break;
      case 'scan':
        await this.scanAndPush(true);
        break;
      case 'continueRun':
        await this.continueRun();
        break;
      case 'pauseScan':
        this.runner.pause();
        this.push();
        break;
      case 'resumeScan':
        this.runner.resume();
        if (this.runner.isRunning) {
          this.push();
        } else {
          await this.scanAndPush(true);
        }
        break;
      case 'stopScan':
        this.log('扫描已被用户终止');
        this.runner.cancel();
        this.push();
        break;
      case 'copy':
        await this.copyMarkdown();
        break;
      case 'copyIssue':
        await this.copyIssue(message.id ?? 0);
        break;
      case 'fixAll':
        await this.fixAll();
        break;
      case 'fixIssue':
        await this.fixIssue(message.id ?? 0);
        break;
      case 'copySuggestion':
        await this.copySuggestion(message.id ?? 0);
        break;
      case 'buildAndScan':
        await this.buildAndScan();
        break;
      case 'cancelTask':
        if (this.taskCancel) {
          this.log('面板请求取消当前任务');
          this.taskCancel();
        }
        break;
      case 'acceptRisk':
        this.acceptRisk(
          String(message.riskId ?? ''),
          message.mitigation ? String(message.mitigation) : undefined,
          message.expiresAt ? String(message.expiresAt) : undefined
        );
        break;
      case 'deepFix':
        await this.deepFix();
        break;
      case 'deepScan':
        await this.runDeepScan(this.runner.root() ?? '');
        break;
      case 'deepFixRule':
        await this.deepFixRule(message.id ?? 0);
        break;
      case 'upgradeDeps':
        await this.upgradeDependencies(message.pkg);
        break;
      case 'upgradeNext':
        await this.upgradeNextGroup();
        break;
      case 'authorizeStart':
        // 授权流程里有 QuickPick/InputBox，任何一步抛错都必须显式报出来，
        // 否则用户只会看到“点了没反应”。
        try {
          await this.authorizeStart();
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error);
          this.log(`授权流程失败：${detail}`);
          void vscode.window.showErrorMessage(`授权流程失败：${detail}`);
        }
        break;
      case 'openPolicyPreview':
        await this.openPolicyPreview();
        break;
      case 'createUpgradePlan':
        await this.createPlanOnly();
        break;
      case 'rebasePlan':
        await this.rebasePlanOnly();
        break;
      case 'analyzeStalePlan':
        await this.copyStalePlanAnalysis();
        break;
      case 'explainSkipped':
        // 兼容旧版预览页残留按钮：不再跳独立页，直接打开同页可选择的升级预览
        await this.upgradeNextGroup();
        break;
      case 'buildGate':
        await this.buildGate();
        break;
      case 'explainBuild':
        await this.showBuildExplanation();
        break;
      case 'revertPlan':
        await this.revertLatestPlan();
        break;
      case 'openHandoff':
        await this.openHandoffFile();
        break;
      case 'copyDrivePrompt':
        await this.copyDrivePrompt();
        break;
      case 'copyFlowPrompt':
        await this.copyFlowPrompt();
        break;
      case 'copyAllDecisions':
        await this.copyAllDecisions();
        break;
      case 'gateAnswer':
        await this.saveGateAnswer(message);
        break;
      case 'copyGateAnswers':
        await this.copyGateAnswers();
        break;
      case 'openGate':
        await this.showGatePage();
        break;
      case 'panelReady': {
        // 面板脚本真的跑起来了：把版本对齐情况记一笔，“界面和 AI 说的不一样”就有据可查
        const panelVersion = String((message as { version?: string }).version ?? '');
        const extVersion = this.extensionVersion();
        if (panelVersion && panelVersion !== extVersion) {
          this.log(`面板 HTML 仍是 v${panelVersion}，扩展已是 v${extVersion}：界面是旧的，需重新加载窗口`);
          if (!this.stalePanelWarned) {
            this.stalePanelWarned = true;
            void vscode.window.showWarningMessage(
              `质量中心：侧栏还是旧版界面（v${panelVersion}），扩展已是 v${extVersion}。执行「开发者: 重新加载窗口」即可对齐，按钮点不动也是这个原因。`
            );
          }
        } else {
          this.log(`面板脚本已就绪（v${panelVersion || extVersion}）`);
        }
        break;
      }
      case 'panelError':
        this.log(`面板脚本报错：${String((message as { detail?: string }).detail ?? '未知')}`);
        break;
      case 'askAiDecisions':
        await this.askAiDecisions();
        break;
      case 'openDecisions':
        await this.showDecisionsPage();
        break;
      case 'refreshDecisions':
        await this.showDecisionsPage();
        break;
      case 'closeDecisions':
        this.decisionsPanel?.dispose();
        break;
      case 'copyScope':
        await this.copyScopePrompt(message.scope);
        break;
      case 'copyScopes':
        await this.copyScopePrompt(undefined, message.scopes, message.minSeverity, message.repairMode);
        break;
      case 'checkMcp':
        await this.refreshMcpStatus();
        break;
      case 'setupMcp':
        await this.setupMcp();
        break;
      case 'openMcpConfig':
        await this.openMcpConfig();
        break;
      case 'openReleaseGate':
        await vscode.commands.executeCommand('qualityCenter.openReleaseGate');
        break;
      case 'previewReleaseWaiver': {
        const root = this.runner.root();
        const input = this.releaseWaiverInput(message);
        if (!root || !input) {
          this.reply({
            type: 'releaseWaiverPreview',
            requestId: message.requestId,
            result: { ok: false, saved: false, errors: ['没有可用的项目或不完整的豁免草稿'], warnings: [], diff: [] }
          });
          break;
        }
        this.reply({
          type: 'releaseWaiverPreview',
          requestId: message.requestId,
          result: previewReleaseWaiver(root, input)
        });
        break;
      }
      case 'saveReleaseWaiver': {
        const root = this.runner.root();
        const input = this.releaseWaiverInput(message);
        if (!root || !input) {
          this.reply({
            type: 'releaseWaiverSaved',
            requestId: message.requestId,
            result: { ok: false, saved: false, errors: ['没有可用的项目或不完整的豁免草稿'], warnings: [], diff: [] }
          });
          break;
        }
        const result = saveReleaseWaiver(root, input);
        this.reply({ type: 'releaseWaiverSaved', requestId: message.requestId, result });
        if (result.saved) {
          void vscode.window.showInformationMessage('生产准入豁免已写入；下一次 finalize 生效。');
          this.push();
        }
        break;
      }
      case 'deleteReleaseWaiver': {
        const root = this.runner.root();
        if (!root || typeof message.index !== 'number') {
          this.reply({
            type: 'releaseWaiverDeleted',
            index: message.index,
            result: { ok: false, saved: false, errors: ['没有可用的项目或豁免下标'], warnings: [], diff: [] }
          });
          break;
        }
        const result = deleteReleaseWaiver(root, message.index);
        this.reply({ type: 'releaseWaiverDeleted', index: message.index, result });
        if (result.saved) {
          void vscode.window.showInformationMessage('生产准入豁免已删除；撤销台账由下一次 finalize 写入。');
          this.push();
        }
        break;
      }
      case 'saveSettings':
        await this.saveScanSettings(message.options);
        break;
      case 'ignore':
        if (message.id && this.runner.ignoreIssue(message.id)) {
          this.writeAgentFiles();
          this.push();
        }
        break;
      case 'unignore':
        if (message.id && this.runner.unignoreIssue(message.id)) {
          this.writeAgentFiles();
          this.push();
        }
        break;
      case 'save':
        await this.exportReport();
        break;
      case 'openReport':
        await this.openScanReport();
        break;
      case 'openPlanDiff':
        await this.openPlanDiff();
        break;
      case 'openFinalReport':
        await this.openFinalReport();
        break;
      case 'copyRemaining':
        await this.copyRemainingPrompt();
        break;
      case 'copyReportOnly':
        await this.copyReportOnlyPrompt();
        break;
      case 'open':
        if (message.file) {
          await openIssue(message.file, message.line ?? 0);
        }
        break;
      case 'openLink':
        if (message.url) {
          await vscode.env.openExternal(vscode.Uri.parse(message.url));
        }
        break;
      default:
        break;
    }
  }

  /**
   * 启动时决定要不要扫描：上次结果登记的输入（pomHash / HEAD / 工作区）没变就复用，
   * 变了才重扫，并把原因写进日志——不再出现「明明有结果却又全量重扫」的黑盒。
   */
  async scanOnStartupIfStale(): Promise<void> {
    const config = vscode.workspace.getConfiguration('qualityCenter');
    if (!config.get<boolean>('scanOnStartup', true)) {
      return;
    }
    const root = this.runner.root();
    if (!root) {
      return;
    }
    const existing = this.runner.result;
    if (!existing) {
      this.scanInputNote = '还没有可复用的扫描结果';
      this.scanReused = false;
      this.log('启动扫描：还没有可复用的结果');
      await this.scanAndPush(false, this.scanInputNote);
      return;
    }
    const inputs = await currentScanInputs(root);
    if (sameScanInputs(existing.inputs, inputs)) {
      this.scanInputNote = '输入未变（复用）';
      this.scanReused = true;
      this.log('启动扫描跳过：结果仍对应现在的 pom 与工作区');
      this.push();
      return;
    }
    // 有 AI 轮次台账时不抢跑：重启后 AI 通常刚改过文件，git status 必然对不上，
    // 直接全量复扫会白烧几分钟 CPU，还和 AI 自己的复扫/收尾打架。
    if (readRunState(root)) {
      this.scanInputNote = '输入已变，未自动复扫（有 AI 台账）；需要最新结果请点扫描';
      this.scanReused = true;
      this.log(`启动扫描跳过：${describeInputsChange(existing.inputs, inputs)}，但存在 AI 轮次台账`);
      this.push();
      return;
    }
    this.scanInputNote = `重扫中：${describeInputsChange(existing.inputs, inputs)}`;
    this.scanReused = false;
    this.log(`启动扫描：${describeInputsChange(existing.inputs, inputs)}`);
    await this.scanAndPush(false, this.scanInputNote);
  }

  /**
   * 面板「继续本轮」：复用未收尾的 runId 与基线，只刷新活动时间。
   * 收尾过的 run 不允许续用，提示用户新的动作会开新一轮。
   */
  async continueRun(): Promise<void> {
    const root = this.runner.root();
    if (!root) {
      return;
    }
    const state = readRunState(root);
    if (!state) {
      void vscode.window.showInformationMessage('还没有进行中的轮次；下一次扫描会开新一轮。');
      return;
    }
    const snap = runSnapshot(root);
    if (snap && snap.closed) {
      void vscode.window.showInformationMessage(
        `本轮 ${state.runId} 已收尾（${state.closedStatus ?? state.status}）；新的扫描/修复会重新固定基线。`
      );
      return;
    }
    beginRun(root, state.mode, { phase: state.phase });
    void vscode.window.showInformationMessage(`已继续本轮 ${state.runId}：复用原基线，不重建。`);
    this.push();
  }

  /** force=true 表示用户主动开始，忽略「自动扫描暂停」状态 */
  async scanAndPush(force = false, reason?: string): Promise<void> {
    if (this.runner.isRunning || this.deepFixState) {
      return;
    }
    if (!force && this.runner.isPaused) {
      return;
    }
    if (force) {
      this.runner.resume();
    }
    // 已有结果不代表这次还是“复用”：真正开始扫描时，扫描卡必须改成“重扫中”
    this.scanInputNote = reason || (force ? '重扫中：手动触发' : '重扫中：扫描输入变化');
    this.scanReused = false;
    this.log(`开始扫描：${this.scanInputNote}`);
    this.scanStartedAt = Date.now();
    this.scanProgress = { done: 0, total: 0, active: [] };
    this.deepScanResult = null;
    this.push({ scanning: true });
    let completed = false;
    try {
      const result = await this.runner.scan((progress) => {
        this.scanProgress = progress;
        this.push();
      });
      this.writeAgentFiles();
      if (result) {
        completed = true;
        this.projectDirty.delete(this.activeProjectId);
        this.log(
          `扫描完成：${result.issues.length} 项问题，用时 ${((result.finishedAt - result.startedAt) / 1000).toFixed(1)} 秒`
        );
        this.notifyMissingTools(result);
      }
    } finally {
      this.scanStartedAt = null;
      this.scanProgress = { done: 0, total: 0, active: [] };
      this.push();
    }
    const config = vscode.workspace.getConfiguration('qualityCenter');
    const current = this.runner.result;
    if (
      force &&
      completed &&
      current &&
      current.issues.length > 0 &&
      config.get<boolean>('report.openAfterScan', true)
    ) {
      await this.openScanReport();
    }
    // 只在用户主动扫描后自动预演；保存触发的扫描不叠加 Maven，避免每次保存都变慢
    if (force && this.runner.root() && config.get<boolean>('openRewrite.scanEnabled', false)) {
      void this.runDeepScan(this.runner.root()!);
    }
  }

  /** 本次会话已经提示过的工具，避免自动扫描（启动/保存）反复弹窗 */
  private missingToolPrompts = new Set<ToolId>();

  /**
   * 缺失的外部工具不再静默跳过：弹一次提示，附带「去安装」。
   * 插件本身不下载任何可执行文件，这里只是把官方安装方式接到手边。
   */
  private notifyMissingTools(result: ScanResult): void {
    const config = vscode.workspace.getConfiguration('qualityCenter');
    if (!config.get<boolean>('notifyMissingTools', true)) {
      return;
    }
    for (const id of result.missingTools ?? []) {
      if (this.missingToolPrompts.has(id) || !EXTERNAL_TOOLS[id]) {
        continue;
      }
      this.missingToolPrompts.add(id);
      void this.promptMissingTool(id);
    }
  }

  private async promptMissingTool(id: ToolId): Promise<void> {
    const tool = EXTERNAL_TOOLS[id];
    const plan = installPlan(tool);
    const installable = !!(plan.command || plan.script);
    const message = installable
      ? `未找到 ${tool.bin}，${tool.purpose}已跳过。是否现在安装 ${tool.label}？（${plan.describe}）`
      : `未找到 ${tool.bin}，${tool.purpose}已跳过。该工具需要手动安装。`;
    const actions = installable ? ['去安装', '查看文档', '不再提示'] : ['查看文档', '不再提示'];
    const answer = await vscode.window.showWarningMessage(message, ...actions);
    if (answer === '去安装') {
      await this.installTool(id);
      return;
    }
    if (answer === '查看文档') {
      await vscode.env.openExternal(vscode.Uri.parse(tool.docs));
      return;
    }
    if (answer === '不再提示') {
      await vscode.workspace
        .getConfiguration('qualityCenter')
        .update('notifyMissingTools', false, vscode.ConfigurationTarget.Global);
      void vscode.window.showInformationMessage(
        '已关闭缺失工具提示，可在设置 qualityCenter.notifyMissingTools 重新开启。'
      );
    }
  }

  /**
   * 把多行脚本落到临时文件，交给系统自带 shell 执行，避免逐层转义。
   * 返回可实时读取输出的句柄，调用方负责轮询/取消。
   */
  private startInstallPlan(plan: InstallPlan, root: string, onLine: (line: string) => void): StreamHandle {
    const timeout = 15 * 60_000;
    if (!plan.script) {
      return runStreaming(plan.command ?? '', [], root, timeout, { onLine });
    }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quality-center-install-'));
    const file = path.join(dir, plan.scriptShell === 'powershell' ? 'install.ps1' : 'install.sh');
    // Windows PowerShell 5.1 默认按 ANSI 读取 .ps1，带 BOM 才会按 UTF-8 解析，否则中文进度标记会变成乱码
    const body = plan.scriptShell === 'powershell' ? `\uFEFF${plan.script}` : plan.script;
    fs.writeFileSync(file, body, 'utf8');
    const shell =
      plan.scriptShell === 'powershell'
        ? `"${path.join(
            process.env.SystemRoot || 'C:\\Windows',
            'System32',
            'WindowsPowerShell',
            'v1.0',
            'powershell.exe'
          )}" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${file}"`
        : `bash "${file}"`;
    const handle = runStreaming(shell, [], root, timeout, { onLine });
    void handle.result.finally(() => {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // 临时目录清理失败不影响结果
      }
    });
    return handle;
  }

  /** 包装一个长任务的进度状态：同步到通知栏与面板提示行 */
  private taskState: { label: string; stage: string; startedAt: number; cancellable?: boolean } | null = null;

  /** 面板「取消」按钮触发的当前长任务取消入口（通知栏 token 之外的第二个入口） */
  private taskCancel: (() => void) | null = null;

  private taskReporter(label: string, startedAt: number, initialStage: string, cancellable = false) {
    let stage = initialStage;
    let lastPush = 0;
    const touch = (): void => {
      this.taskState = { label, stage, startedAt, cancellable };
      const now = Date.now();
      if (now - lastPush >= 400) {
        lastPush = now;
        this.push();
      }
    };
    touch();
    return {
      setStage: (next: string | undefined): void => {
        if (next) {
          stage = next;
        }
        touch();
      },
      stage: (): string => stage,
      finish: (): void => {
        this.taskState = null;
        this.push();
      }
    };
  }

  /**
   * 一键安装：按系统自动选择安装方式。
   * Windows: winget → Chocolatey → Scoop → 官方产物便携安装
   * macOS:   Homebrew → 官方产物便携安装
   * Linux:   Homebrew → 官方产物便携安装（无需 sudo）
   */
  async installTool(id: ToolId): Promise<void> {
    const tool = EXTERNAL_TOOLS[id];
    if (!tool) {
      return;
    }
    const plan = installPlan(tool);

    // 需要 sudo 的发行版安装不代跑，直接复制命令，避免卡在密码输入
    if (plan.requiresRoot) {
      await vscode.env.clipboard.writeText(plan.command ?? plan.hint);
      void vscode.window.showInformationMessage(
        `安装 ${tool.label} 需要管理员权限，命令已复制到剪贴板：\n${plan.command ?? plan.hint}`,
        '打开安装文档'
      ).then((pick) => {
        if (pick === '打开安装文档') {
          return vscode.env.openExternal(vscode.Uri.parse(tool.docs));
        }
        return undefined;
      });
      return;
    }

    if (!plan.command && !plan.script) {
      void vscode.window.showInformationMessage(
        `${tool.label} 需要手动安装：${tool.hint}`,
        '打开安装文档'
      ).then((pick) => {
        if (pick === '打开安装文档') {
          return vscode.env.openExternal(vscode.Uri.parse(tool.docs));
        }
        return undefined;
      });
      return;
    }

    if (this.runner.isRunning) {
      void vscode.window.showInformationMessage('扫描进行中，请稍后再安装外部工具。');
      return;
    }

    const target = installLocation(tool, plan);
    const answer = await vscode.window.showWarningMessage(
      `安装 ${tool.label}：${plan.describe}`,
      {
        modal: true,
        detail: [
          plan.kind === 'winget' || plan.kind === 'choco' || plan.kind === 'scoop' || plan.kind === 'brew'
            ? '将调用系统包管理器，可能弹出一次 UAC / 权限确认。'
            : '将下载官方产物到插件自己的工具目录，不修改系统 PATH，卸载插件后可直接删除。',
          plan.alternative ? `也可改用系统包管理器：${plan.alternative}` : '',
          '安装完成后会自动重新扫描。'
        ]
          .filter(Boolean)
          .join('\n')
      },
      '开始安装'
    );
    if (answer !== '开始安装') {
      return;
    }

    const root = this.runner.root() ?? process.cwd();
    this.log(`安装 ${tool.label}（${plan.kind}）：${plan.command ?? plan.describe}`);
    const startedAt = Date.now();
    const reporter = this.taskReporter(`安装 ${tool.label}`, startedAt, plan.describe);
    let cancelled = false;
    let outcome = { code: 1, stdout: '', stderr: '' };
    try {
      outcome = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `质量中心：安装 ${tool.label}`,
          cancellable: true
        },
        async (progress, token) => {
          const elapsed = (): string => `${Math.round((Date.now() - startedAt) / 1000)} 秒`;
          const report = (): void => progress.report({ message: `${reporter.stage()}（${elapsed()}）` });
          report();
          this.log(`  ${plan.describe}`);
          const handle = this.startInstallPlan(plan, root, (line) => {
            this.log(`  ${line}`);
            reporter.setStage(installStage(line));
            report();
          });
          const ticker = setInterval(report, 2000);
          const subscription = token.onCancellationRequested(() => {
            cancelled = true;
            this.log(`安装 ${tool.label} 已取消`);
            handle.kill(`取消安装 ${tool.label}`);
          });
          try {
            return await handle.result;
          } finally {
            clearInterval(ticker);
            subscription.dispose();
          }
        }
      );
    } finally {
      reporter.finish();
    }

    const seconds = Math.round((Date.now() - startedAt) / 1000);
    const output = tailMessage(`${outcome.stdout}\n${outcome.stderr}`, 10);
    if (cancelled || outcome.code === 130) {
      void vscode.window.showInformationMessage(`已取消安装 ${tool.label}（用时 ${seconds} 秒）。`);
      return;
    }
    // winget 对「已是最新 / 已安装」会返回非零码，输出里写得很清楚
    const already = /already installed|已安装|No applicable installer|No newer package/i.test(output);
    const configured =
      tool.bin === 'mvn'
        ? ''
        : vscode.workspace.getConfiguration('qualityCenter').get<string>(`${tool.bin}.path`, '');
    const resolved = resolveBinary(tool.bin, configured);
    const installed = resolved !== undefined || outcome.code === 0 || already;
    if (!installed) {
      this.log(`安装 ${tool.label} 失败（${seconds} 秒）：\n${output}`);
      const pick = await vscode.window.showErrorMessage(
        `安装 ${tool.label} 失败（退出码 ${outcome.code}，用时 ${seconds} 秒）：\n${output || plan.describe}`,
        '查看日志',
        '安装文档'
      );
      if (pick === '查看日志') {
        this.output?.show(true);
      } else if (pick === '安装文档') {
        await vscode.env.openExternal(vscode.Uri.parse(tool.docs));
      }
      return;
    }

    this.missingToolPrompts.delete(id);
    this.runner.resetCache();
    this.log(`安装 ${tool.label} 完成（${seconds} 秒）：${resolved ?? target ?? ''}\n${output}`);
    void vscode.window.showInformationMessage(
      `已安装 ${tool.label}${resolved ? `（${resolved}）` : ''}，用时 ${seconds} 秒，正在重新扫描…`
    );
    await this.scanAndPush(true);
  }

  /** 每轮扫描后写一份 AI 可读的结构化结果；人可读报告始终生成 */
  private writeAgentFiles(): void {
    const root = this.runner.root();
    const result = this.runner.result;
    if (!root || !result) {
      return;
    }
    const reportPath = path.join(root, '.quality-center', 'report.md');
    try {
      fs.mkdirSync(path.dirname(reportPath), { recursive: true });
      fs.writeFileSync(reportPath, toMarkdown(result, root), 'utf8');
      this.scanReportFile = path.relative(root, reportPath).split(path.sep).join('/');
    } catch {
      this.scanReportFile = undefined;
    }
    if (!vscode.workspace.getConfiguration('qualityCenter').get<boolean>('exportForAgent', true)) {
      this.agentFile = undefined;
      return;
    }
    try {
      const exported = exportForAgent(root, result);
      this.agentFile = path.relative(root, exported.jsonPath).split(path.sep).join('/');
    } catch {
      this.agentFile = undefined;
    }
  }

  private async copyIssue(id: number): Promise<void> {
    const root = this.runner.root();
    const issue = this.runner.result?.issues[id - 1];
    if (!root || !issue) {
      return;
    }
    await vscode.env.clipboard.writeText(formatIssueForCopy(issue, root, id));
    void vscode.window.showInformationMessage(`已复制第 ${id} 条问题，可直接粘贴给 AI。`);
  }

  /** 构建项目后再扫描，用于补齐依赖漏洞与静态缺陷所需的构建产物 */
  async buildAndScan(): Promise<void> {
    const root = this.runner.root();
    if (!root) {
      return;
    }
    const answer = await vscode.window.showWarningMessage(
      '将执行 mvn -B -DskipTests package 构建项目（可能需要几分钟），完成后自动重新扫描。是否继续？',
      { modal: true },
      '构建并扫描'
    );
    if (answer !== '构建并扫描') {
      return;
    }

    // mvn 不在 PATH 时直接给安装入口，而不是让用户看到一句「构建失败」
    const mvn = resolveBinary('mvn');
    if (!mvn) {
      const pick = await vscode.window.showErrorMessage(
        '没有找到 mvn，无法构建项目。请先安装 Maven（需要 JDK 8+），或用「构建并扫描」下方的一键安装。',
        '去安装 Maven',
        '安装文档'
      );
      if (pick === '去安装 Maven') {
        await this.installTool('mvn');
      } else if (pick === '安装文档') {
        await vscode.env.openExternal(vscode.Uri.parse(EXTERNAL_TOOLS.mvn.docs));
      }
      return;
    }

    const startedAt = Date.now();
    const reporter = this.taskReporter('构建 jar 包', startedAt, '准备构建', true);
    let cancelled = false;
    let outcome = { code: 1, stdout: '', stderr: '' };
    try {
      outcome = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: '质量中心：构建 jar 包',
          cancellable: true
        },
        async (progress, token) => {
          const elapsed = (): string => `${Math.round((Date.now() - startedAt) / 1000)} 秒`;
          const report = (): void => progress.report({ message: `${reporter.stage()}（${elapsed()}）` });
          report();
          this.log(`构建：${mvn} -B ${mavenMirrorArgs().join(' ')} -DskipTests package`);
          const handle = runStreaming(
            mvn,
            ['-B', ...mavenMirrorArgs(), '-DskipTests', 'package'],
            root,
            30 * 60_000,
            {
              onLine: (line) => {
                this.log(`  ${line}`);
                reporter.setStage(buildStage(line));
                report();
              }
            }
          );
          const ticker = setInterval(report, 2000);
          const subscription = token.onCancellationRequested(() => {
            cancelled = true;
            this.log('构建已取消');
            handle.kill('取消构建');
          });
          this.taskCancel = () => {
            cancelled = true;
            this.log('构建已取消（面板）');
            handle.kill('取消构建');
          };
          try {
            return await handle.result;
          } finally {
            clearInterval(ticker);
            subscription.dispose();
          }
        }
      );
    } finally {
      this.taskCancel = null;
      reporter.finish();
    }

    const seconds = Math.round((Date.now() - startedAt) / 1000);
    if (cancelled || outcome.code === 130) {
      void vscode.window.showInformationMessage(`已取消构建（用时 ${seconds} 秒），未执行扫描。`);
      return;
    }
    if (outcome.code !== 0) {
      const tail =
        tailMessage(`${outcome.stdout}\n${outcome.stderr}`, 6) ||
        (outcome.code === 124 ? '构建超过 30 分钟，已终止' : '构建未输出可用错误信息');
      this.log(`构建失败（${seconds} 秒）：\n${tail}`);
      const pick = await vscode.window.showErrorMessage(
        `构建失败（退出码 ${outcome.code}，用时 ${seconds} 秒）：\n${tail}`,
        '查看日志'
      );
      if (pick === '查看日志') {
        this.output?.show(true);
      }
      return;
    }

    const jars = this.buildArtifacts(root);
    this.log(`构建完成（${seconds} 秒）：${jars.join(', ') || 'target 下未找到 jar'}`);
    void vscode.window.showInformationMessage(
      jars.length > 0
        ? `构建完成（用时 ${seconds} 秒）：${jars.join('、')}，正在重新扫描…`
        : `构建完成（用时 ${seconds} 秒），target 下未找到 jar，仍将重新扫描…`
    );
    await this.scanAndPush();
  }

  /** 列出 target 下可用的产物 jar（排除 sources / javadoc / original- 备份） */
  private buildArtifacts(root: string): string[] {
    const target = path.join(root, 'target');
    try {
      return fs
        .readdirSync(target)
        .filter(
          (name) =>
            name.endsWith('.jar') &&
            !/-sources\.jar$/.test(name) &&
            !/-javadoc\.jar$/.test(name) &&
            !name.startsWith('original-')
        )
        .slice(0, 3);
    } catch {
      return [];
    }
  }

  /**
   * 深度修复：调用 OpenRewrite 跑白名单配方。
   * 不改项目 pom，用全限定插件坐标临时加载；因此只支持插件内置类路径自带的配方。
   */
  /**
   * 普通扫描后的深度预演：只跑 OpenRewrite dryRun，记录可改文件，不打开预览、不改代码。
   * 命中上一次缓存时直接复用，因此扫描选项打开后重复扫描通常不再付出 Maven 时间。
   */
  private async runDeepScan(root: string): Promise<void> {
    if (!root) {
      return;
    }
    if (this.deepFixState || this.runner.isRunning) {
      void vscode.window.showInformationMessage('当前有扫描或深度修复在运行，稍后再试。');
      return;
    }
    const config = vscode.workspace.getConfiguration('qualityCenter');
    if (!config.get<boolean>('openRewrite.enabled', true)) {
      this.deepScanResult = { status: 'unavailable', files: 0, at: Date.now() };
      this.push();
      return;
    }
    const profile = this.projectProfile(root);
    const configured = config.get<string[]>('openRewrite.recipes', []);
    const recipes = Array.from(new Set([
      ...configured,
      ...(config.get<boolean>('openRewrite.autoRecipes', true) ? autoRecipeIds(profile) : [])
    ]));
    if (recipes.length === 0) {
      this.deepScanResult = { status: 'unavailable', files: 0, at: Date.now() };
      this.push();
      return;
    }
    const artifacts = dedupeArtifacts([
      ...artifactsForRecipes(recipes),
      ...config.get<string[]>('openRewrite.recipeArtifacts', [])
        .map((item) => item.trim())
        .filter(Boolean)
    ]);
    const version = requiredPluginVersion(recipes)
      ?? config.get<string>('openRewrite.pluginVersion', '5.44.0');
    const status = await run('git', ['status', '--porcelain'], root, 30_000);
    if (status.code !== 0) {
      this.deepScanResult = { status: 'unavailable', files: 0, at: Date.now() };
      this.push();
      return;
    }
    const key = await this.fixPreviewKey(root, status.stdout, recipes, artifacts, version);
    this.deepScanResult = { status: 'running', files: 0, at: Date.now() };
    this.deepFixState = null;
    this.push();
    if (this.fixCache?.key === key) {
      this.deepScanResult = {
        status: this.fixCache.files.length ? 'done' : 'empty',
        files: this.fixCache.files.length,
        patchFile: this.fixCache.patchFile,
        at: Date.now()
      };
      this.push();
      return;
    }
    this.beginDeepFix('深度预演（只生成 diff）', 3);
    let preview: { files: string[]; patchFile?: string } | null = null;
    try {
      preview = await this.previewDeepFix(root, recipes, artifacts, version);
    } catch (error) {
      this.log(`深度预演失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.deepFixState = null;
    }
    if (!preview) {
      this.deepScanResult = { status: 'failed', files: 0, at: Date.now() };
    } else {
      this.deepScanResult = {
        status: preview.files.length ? 'done' : 'empty',
        files: preview.files.length,
        patchFile: preview.patchFile,
        at: Date.now()
      };
      if (preview.files.length) {
        this.fixCache = { key, patchFile: preview.patchFile, files: preview.files };
      }
    }
    this.push();
  }

  async deepFix(override?: {
    recipes: string[];
    artifacts?: string[];
    label?: string;
    pluginVersion?: string;
  }): Promise<void> {
    const root = this.runner.root();
    if (!root) {
      return;
    }
    const config = vscode.workspace.getConfiguration('qualityCenter');
    if (!config.get<boolean>('openRewrite.enabled', true)) {
      void vscode.window.showInformationMessage('深度修复已在设置中关闭。');
      return;
    }
    if (this.deepFixState) {
      void vscode.window.showInformationMessage('深度修复正在进行中，请等待当前任务完成。');
      return;
    }
    if (this.previewPanel) {
      this.previewPanel.reveal();
      void vscode.window.showInformationMessage('修复预览已打开，请先应用或取消当前预览。');
      return;
    }
    if (this.runner.isRunning) {
      void vscode.window.showInformationMessage('扫描进行中，请稍后再执行深度修复。');
      return;
    }

    const status = await run('git', ['status', '--porcelain'], root, 30_000);
    if (status.code !== 0) {
      void vscode.window.showErrorMessage('深度修复需要在 Git 仓库中运行，便于失败时回滚。');
      return;
    }
    const dirtyCount = status.stdout.split(/\r?\n/).filter(Boolean).length;

    const profile = this.projectProfile(root);
    const configured = override?.recipes ?? config.get<string[]>('openRewrite.recipes', []);
    // 自动启用「当前项目适用」的低风险配方；显式指定配方（单规则修复、Spring 迁移）时按指定执行
    const recipes = override
      ? configured
      : Array.from(
          new Set([
            ...configured,
            ...(config.get<boolean>('openRewrite.autoRecipes', true) ? autoRecipeIds(profile) : [])
          ])
        );
    if (recipes.length === 0) {
      void vscode.window.showWarningMessage(
        '当前项目没有可用的 OpenRewrite 配方，请在面板「设置」中勾选深度修复配方。'
      );
      return;
    }
    // 配方对插件版本有要求时以配方为准，避免类路径冲突
    const version =
      override?.pluginVersion ??
      requiredPluginVersion(recipes) ??
      config.get<string>('openRewrite.pluginVersion', '5.44.0');
    const recipeArtifacts = dedupeArtifacts([
      ...artifactsForRecipes(recipes),
      ...(override?.artifacts ?? config.get<string[]>('openRewrite.recipeArtifacts', []))
        .map((item) => item.trim())
        .filter(Boolean)
    ]);

    const profileParts = [
      profile.javaVersion ? `Java ${profile.javaVersion}` : '',
      profile.springBootVersion ? `Spring Boot ${profile.springBootVersion}` : ''
    ].filter(Boolean);
    const advice = recipeAdvice(profile);
    const recipeLines = recipes
      .map((recipe) => `· ${recipeLabel(recipe)}`)
      .join('\n');

    let previewPatch: string | undefined;
    let previewFiles: string[] = [];
    /** 用户勾选要应用改动的文件；undefined 表示全部应用 */
    let selectedFiles: Set<string> | undefined;
    let previewFailed = false;
    if (config.get<boolean>('openRewrite.dryRunPreview', true)) {
      const cacheKey = await this.fixPreviewKey(root, status.stdout, recipes, recipeArtifacts, version);
      const cached = this.fixCache;
      if (cached && cached.key === cacheKey && (!cached.patchFile || fs.existsSync(cached.patchFile))) {
        previewPatch = cached.patchFile;
        previewFiles = cached.files;
        this.log(`复用上次预演结果（${previewFiles.length} 个文件），跳过 dry-run`);
      } else {
        this.beginDeepFix('运行 OpenRewrite 配方（预演）', 3);
        this.log('开始 dry-run 预演');
        try {
          const preview = await this.previewDeepFix(root, recipes, recipeArtifacts, version);
          this.setDeepFixStage('生成修复补丁');
          this.setDeepFixStage('整理预览');
          if (!preview) {
            previewFailed = true;
          } else if (preview.files.length === 0) {
            void vscode.window.showInformationMessage('预演未发现需要改动的代码，已跳过深度修复。');
            return;
          } else {
            previewPatch = preview.patchFile;
            previewFiles = preview.files;
            this.fixCache = { key: cacheKey, patchFile: preview.patchFile, files: preview.files };
          }
        } finally {
          this.deepFixState = null;
          this.push();
        }
      }
    }

    // 预演成功后打开独立的预览编辑器页：可查看逐行 diff、勾选文件，关掉或点取消才放弃
    if (previewFiles.length > 0) {
      this.setDeepFixStage('准备预览');
      if (previewPatch && readPatchText(previewPatch).includes('\uFFFD')) {
        void vscode.window.showErrorMessage(
          '预演补丁包含无法解码的字符，可能是源文件编码与项目配置不一致，已取消本次修复。'
            + '请检查 pom 中的 project.build.sourceEncoding 是否与实际文件编码一致。'
        );
        return;
      }
      const selectable =
        previewFiles.length > 1 &&
        config.get<boolean>('openRewrite.fileSelection', true);
      const decision = await this.showFixPreview(previewPatch, previewFiles, {
        label: override?.label,
        project: profileParts.length ? profileParts.join(' · ') : 'Java 项目',
        recipes: recipes.map((recipe) => recipeLabel(recipe)),
        advice,
        dirtyCount,
        selectable
      });
      if (!decision) {
        this.log('用户取消了深度修复预览');
        return;
      }
      if (decision.files.length < previewFiles.length) {
        selectedFiles = new Set(decision.files);
      }
    } else {
      const headline = override?.label ? `深度修复：${override.label}` : '执行深度修复';
      const detail = [
        previewFailed ? '预演失败（详见输出日志），将直接执行修复。' : '',
        `将执行 ${recipes.length} 个配方：\n${recipeLines}`,
        advice.length ? `推荐（未启用）：\n${advice.map((item) => `· ${item}`).join('\n')}` : '',
        dirtyCount > 0
          ? `检测到 ${dirtyCount} 处未提交改动，会在临时目录做完整备份；修复失败或编译不通过时可恢复到修复前。`
          : '',
        '直接在现有代码上做编译级改写，不产生 stash 冲突；完成后自动校验编译。'
      ]
        .filter(Boolean)
        .join('\n\n');
      const answer = await vscode.window.showWarningMessage(
        headline,
        { modal: true, detail },
        '执行深度修复'
      );
      if (answer !== '执行深度修复') {
        return;
      }
    }

    // 一旦执行修复，工作区就变了，缓存失效
    this.fixCache = undefined;
    this.deepScanResult = null;

    // 不 stash：先备份改动，再直接在现有代码上跑配方，从根本上避免 stash 恢复冲突
    interface Backup {
      dir: string;
      patchFile: string;
      untracked: string[];
    }
    let backup: Backup | undefined;
    const untrackedBefore = new Set<string>();

    const createBackup = async (): Promise<boolean> => {
      if (dirtyCount === 0) {
        return true;
      }
      this.setDeepFixStage('备份未提交改动');
      try {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quality-center-backup-'));
        const diff = await run('git', ['diff', 'HEAD', '--binary'], root, 120_000);
        if (diff.code !== 0) {
          throw new Error((diff.stderr || diff.stdout).trim() || 'git diff 失败');
        }
        const patchFile = path.join(dir, 'changes.patch');
        fs.writeFileSync(patchFile, diff.stdout, 'utf8');

        const others = await run('git', ['ls-files', '--others', '--exclude-standard'], root, 60_000);
        const untracked = others.stdout.split(/\r?\n/).filter(Boolean);
        for (const relative of untracked) {
          untrackedBefore.add(relative);
          const source = path.join(root, relative);
          const target = path.join(dir, 'untracked', relative);
          fs.mkdirSync(path.dirname(target), { recursive: true });
          fs.copyFileSync(source, target);
        }
        backup = { dir, patchFile, untracked };
        this.log(`已备份未提交改动到 ${dir}`);
        return true;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.log(`备份失败：${message}`);
        void vscode.window.showErrorMessage(`备份未提交改动失败，已取消深度修复：${message}`, '查看日志');
        this.output?.show(true);
        return false;
      }
    };

    const discardBackup = (): void => {
      if (!backup) {
        return;
      }
      fs.rmSync(backup.dir, { recursive: true, force: true });
      backup = undefined;
    };

    const restoreBackup = async (): Promise<boolean> => {
      if (!backup) {
        return true;
      }
      this.setDeepFixStage('恢复未提交改动');
      await run('git', ['checkout', 'HEAD', '--', '.'], root, 120_000);
      let ok = true;
      try {
        if (fs.existsSync(backup.patchFile) && fs.statSync(backup.patchFile).size > 0) {
          const applied = await run(
            'git',
            ['apply', '--binary', '--whitespace=nowarn', backup.patchFile],
            root,
            120_000
          );
          if (applied.code !== 0) {
            ok = false;
            this.log(`恢复未提交改动失败：${(applied.stderr || applied.stdout).trim()}`);
          }
        }
        for (const relative of backup.untracked) {
          const source = path.join(backup.dir, 'untracked', relative);
          const target = path.join(root, relative);
          if (fs.existsSync(source)) {
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.copyFileSync(source, target);
          }
        }
      } catch (error) {
        ok = false;
        this.log(`恢复未提交改动失败：${error instanceof Error ? error.message : String(error)}`);
      }
      if (ok) {
        discardBackup();
      } else {
        const dir = backup.dir;
        void vscode.window.showErrorMessage(
          `恢复未提交改动时出现异常，备份完整保留在：${dir}\n` +
            '可手动用 git apply 恢复 changes.patch，并复制 untracked 目录中的文件。',
          '查看日志'
        );
      }
      return ok;
    };

    this.beginDeepFix('备份改动', 4);
    this.log(`项目画像：${profileParts.join(' · ') || '未识别'}`);
    if (advice.length > 0) {
      this.log(`配方推荐（未启用）：\n${advice.join('\n')}`);
    }
    this.log(`开始深度修复：${recipes.join(', ')}`);
    try {
      if (!(await createBackup())) {
        return;
      }

      // 记录修复前的代码快照，用于精确统计本次配方改动了哪些文件
      let baseRef = 'HEAD';
      if (dirtyCount > 0) {
        const snapshot = await run('git', ['stash', 'create'], root, 60_000);
        if (snapshot.code === 0 && snapshot.stdout.trim()) {
          baseRef = snapshot.stdout.trim();
          this.log(`已创建修复前快照 ${baseRef}`);
        }
      }

      this.setDeepFixStage('运行 OpenRewrite 配方');
      const encoding = sourceEncoding(root);
      const outcome = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: '质量中心：OpenRewrite 深度修复中…',
          cancellable: false
        },
        () => {
          const args = [
            '-B',
            '-q',
            ...mavenMirrorArgs(),
            `-Dproject.build.sourceEncoding=${encoding}`,
            `-Drewrite.activeRecipes=${recipes.join(',')}`
          ];
          if (recipeArtifacts.length > 0) {
            args.push(`-Drewrite.recipeArtifactCoordinates=${recipeArtifacts.join(',')}`);
          }
          args.push(`org.openrewrite.maven:rewrite-maven-plugin:${version}:run`);
          return run('mvn', args, root, 20 * 60_000, encodingEnv(encoding));
        }
      );
      if (outcome.code !== 0) {
        const tail = (outcome.stderr || outcome.stdout)
          .split(/\r?\n/)
          .filter(Boolean)
          .slice(-6)
          .join('\n');
        this.log(`OpenRewrite 失败：\n${tail}`);
        await restoreBackup();
        const pick = await vscode.window.showErrorMessage(
          `深度修复失败，已撤销本次改动：\n${tail}`,
          '查看日志'
        );
        if (pick === '查看日志') {
          this.output?.show(true);
        }
        return;
      }

      this.setDeepFixStage('收集改动文件');
      const changed = await run('git', ['diff', '--name-only', baseRef], root, 30_000);
      const changedFiles = new Set(changed.stdout.split(/\r?\n/).filter(Boolean));
      const othersAfter = await run('git', ['ls-files', '--others', '--exclude-standard'], root, 60_000);
      othersAfter.stdout
        .split(/\r?\n/)
        .filter(Boolean)
        .forEach((file) => {
          if (!untrackedBefore.has(file)) {
            changedFiles.add(file);
          }
        });
      // git diff 看不到未跟踪文件的变化，用备份副本比对补上
      if (backup) {
        for (const file of untrackedBefore) {
          const original = path.join(backup.dir, 'untracked', file);
          const current = path.join(root, file);
          try {
            if (!fs.existsSync(original)) {
              continue;
            }
            if (!fs.existsSync(current) || !fs.readFileSync(current).equals(fs.readFileSync(original))) {
              changedFiles.add(file);
            }
          } catch {
            // 读取失败时不纳入统计，避免影响主流程
          }
        }
      }

      // 把未勾选的文件恢复到修复前快照，只保留用户选择的改动
      if (selectedFiles) {
        const trackedList = await run('git', ['ls-files'], root, 60_000);
        const tracked = new Set(trackedList.stdout.split(/\r?\n/).filter(Boolean));
        const toRestore: string[] = [];
        const toDelete: string[] = [];
        for (const file of changedFiles) {
          if (selectedFiles.has(file)) {
            continue;
          }
          if (tracked.has(file) || untrackedBefore.has(file)) {
            toRestore.push(file);
          } else {
            toDelete.push(file);
          }
        }
        if (toRestore.length > 0 || toDelete.length > 0) {
          this.setDeepFixStage('恢复未选择的文件');
          const trackedRestore = toRestore.filter((file) => tracked.has(file));
          if (trackedRestore.length > 0) {
            const checkout = await run('git', ['checkout', baseRef, '--', ...trackedRestore], root, 120_000);
            if (checkout.code !== 0) {
              this.log(`恢复未选择的文件失败：${(checkout.stderr || checkout.stdout).trim()}`);
            }
          }
          for (const file of toRestore.filter((item) => !tracked.has(item))) {
            const source = backup ? path.join(backup.dir, 'untracked', file) : '';
            if (source && fs.existsSync(source)) {
              fs.copyFileSync(source, path.join(root, file));
            }
          }
          for (const file of toDelete) {
            try {
              fs.unlinkSync(path.join(root, file));
            } catch {
              // 文件可能已被配方删除，忽略
            }
          }
          changedFiles.clear();
          const diffAfter = await run('git', ['diff', '--name-only', baseRef], root, 30_000);
          diffAfter.stdout
            .split(/\r?\n/)
            .filter(Boolean)
            .forEach((file) => changedFiles.add(file));
          const othersAfterSelect = await run(
            'git',
            ['ls-files', '--others', '--exclude-standard'],
            root,
            60_000
          );
          othersAfterSelect.stdout
            .split(/\r?\n/)
            .filter(Boolean)
            .forEach((file) => {
              if (!untrackedBefore.has(file) && fs.existsSync(path.join(root, file))) {
                changedFiles.add(file);
              }
            });
          this.log(`已恢复 ${toRestore.length} 个未选择文件，删除 ${toDelete.length} 个新增文件`);
        }
      }

      const changedCount = changedFiles.size;
      if (changedCount === 0) {
        discardBackup();
        void vscode.window.showInformationMessage('深度修复完成，没有需要改动的代码。');
        return;
      }
      this.log(`OpenRewrite 共改动 ${changedCount} 个文件`);

      if (config.get<boolean>('openRewrite.compileGate', true)) {
        this.setDeepFixStage('校验编译');
        const build = await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: '质量中心：校验编译…',
            cancellable: false
          },
          () => run('mvn', ['-B', '-q', ...mavenMirrorArgs(), '-DskipTests', 'compile'], root, 20 * 60_000)
        );
        if (build.code !== 0) {
          const tail = (build.stderr || build.stdout)
            .split(/\r?\n/)
            .filter(Boolean)
            .slice(-6)
            .join('\n');
          this.log(`编译校验失败：\n${tail}`);
          this.setDeepFixStage('编译失败，等待回滚确认');
          const revert = await vscode.window.showErrorMessage(
            `深度修复后编译失败，需要回滚已改动的 ${changedCount} 个文件。\n${tail}`,
            { modal: true },
            '立即回滚',
            '查看日志'
          );
          if (revert === '立即回滚') {
            this.setDeepFixStage('回滚本次改动');
            await restoreBackup();
            void vscode.window.showInformationMessage('已回滚到修复前的状态，并恢复未提交的改动。');
          } else {
            if (revert === '查看日志') {
              this.output?.show(true);
            }
            discardBackup();
          }
          return;
        }
      }

      discardBackup();
      this.deepFixState = null;
      this.push();
      await this.scanAndPush();
      void vscode.window.showInformationMessage(`深度修复完成，共改动 ${changedCount} 个文件。`);
    } finally {
      this.deepFixState = null;
      this.push();
    }
  }

  /**
   * CVE 一键升级：结合依赖树与 BOM 索引判断版本来源，
   * 升级后执行 mvn compile 门禁，失败自动还原 pom。
   */
  async upgradeDependencies(packageName?: string): Promise<void> {
    const root = this.runner.root();
    const result = this.runner.result;
    if (!vscode.workspace.getConfiguration('qualityCenter').get<boolean>('dependencyUpgrade.enabled', true)) {
      void vscode.window.showInformationMessage('依赖升级已在设置中关闭（qualityCenter.dependencyUpgrade.enabled）。');
      return;
    }
    if (!root || !result) {
      void vscode.window.showInformationMessage('还没有扫描结果，请先执行扫描。');
      return;
    }
    if (this.deepFixState) {
      void vscode.window.showInformationMessage('当前有修复任务在执行，请稍后再试。');
      return;
    }
    if (this.previewPanel) {
      this.previewPanel.reveal();
      void vscode.window.showInformationMessage('已有预览窗口打开，请先应用或取消。');
      return;
    }

    const pomFile = path.join(root, 'pom.xml');
    const openPom = vscode.workspace.textDocuments.find(
      (document) => document.uri.fsPath.toLowerCase() === pomFile.toLowerCase()
    );
    if (openPom?.isDirty) {
      void vscode.window.showWarningMessage('pom.xml 有未保存的修改，请先保存后再执行依赖升级。');
      return;
    }

    // 面板与 CLI/MCP 走同一条路：先出 Plan V4（plan.json + pom.diff），再按 planId + pomHash 落盘。
    let plan: ReturnType<typeof createUpgradePlan>;
    try {
      plan = createUpgradePlan(root, readIssues(root), { source: 'panel' });
    } catch (error) {
      void vscode.window.showErrorMessage(
        `生成升级计划失败：${error instanceof Error ? error.message : String(error)}`
      );
      return;
    }
    const planFile = plan.plan;
    if (planFile.candidates.length === 0) {
      const detail = planFile.skipped.length
        ? planFile.skipped
            .slice(0, 5)
            .map((item) => `· ${item.packageName}：${item.reason}`)
            .join('\n')
        : '· 没有带修复版本的直接依赖漏洞';
      void vscode.window.showInformationMessage(`没有可直接升级的依赖：\n${detail}`);
      return;
    }
    this.log(`升级计划 ${planFile.planId}：${planFile.groups.map((group) => `${group.name} ${group.candidates.length}`).join(' / ')}`);

    let pool: typeof planFile.candidates;
    /** 跨大版本（如 8.x → 13.x）不进一键升级：这类升级通常伴随 API/驱动协议变化，需人工评估 */
    const crossLine = planFile.candidates.filter((item) => item.crossLine);
    if (packageName) {
      const matched = planFile.candidates.find((item) => item.packageName === packageName);
      if (!matched) {
        const reason = planFile.skipped.find((item) => item.packageName === packageName)?.reason;
        void vscode.window.showInformationMessage(
          `${packageName} 不在可自动升级范围${reason ? `：${reason}` : ''}。`
        );
        return;
      }
      if (matched.crossLine) {
        void vscode.window.showInformationMessage(
          `${packageName} 的修复版本 ${matched.to} 跨大版本（当前 ${matched.from}），不做一键升级，请人工评估。`
        );
        return;
      }
      pool = [matched];
    } else {
      pool = planFile.candidates.filter((item) => !item.crossLine);
      if (crossLine.length) {
        this.log(
          `跨大版本需人工处理：${crossLine
            .map((item) => `${item.packageName} ${item.from}→${item.to}`)
            .join('，')}`
        );
      }
    }

    const original = fs.readFileSync(pomFile, 'utf8');
    // 展示用逐条 diff 来自同一个 applyUpgrade，与实际落盘结果一致；累积顺序与 plan 一致
    let model = original;
    const entries: UpgradePreviewEntry[] = [];
    for (const item of pool) {
      const applied = applyUpgrade(model, planCandidateToUpgrade(planFile, item));
      if (!applied) {
        continue;
      }
      model = applied.text;
      entries.push({
        packageName: item.packageName,
        from: item.from,
        to: item.to,
        cveCount: item.cveCount,
        mode: item.mode,
        source: item.source,
        affects: item.affects,
        note: item.note,
        alternatives: [item.to],
        changes: applied.changes
      });
    }
    if (entries.length === 0) {
      void vscode.window.showInformationMessage('没有可在 pom.xml 中定位到的升级项。');
      return;
    }

    const profile = detectProjectProfile(root);
    const projectParts = [
      profile.javaVersion ? `Java ${profile.javaVersion}` : '',
      profile.springBootVersion ? `Spring Boot ${profile.springBootVersion} → ${planFile.project.frameworkTarget ?? '未声明'}` : ''
    ].filter(Boolean);
    const decision = await this.showUpgradePreview(
      entries,
      this.upgradeSkippedDetails(planFile.skipped),
      projectParts.join(' · ')
    );
    if (!decision) {
      this.log('用户取消了依赖升级预览');
      return;
    }
    if (decision.authorize?.length) {
      await this.authorizeManagePackages(root, decision.authorize);
      return;
    }
    const chosen = pool.filter((item) => decision.packages.includes(item.packageName));
    if (chosen.length === 0) {
      return;
    }
    this.fixCache = undefined;
    // 升级前的依赖漏洞数，复扫后用来算“消除了多少”，写进门禁事件
    const cvesBefore = this.upgradeCveCount();

    this.beginDeepFix('写入 pom', 2);
    this.log(
      `开始升级依赖（计划 ${planFile.planId}，${chosen.length} 项）：${chosen
        .map((item) => `${item.packageName} ${item.from}→${item.to}`)
        .join(', ')}`
    );
    let compiled = false;
    let appliedCount = 0;
    try {
      const applied = applyUpgradePlan(root, {
        planId: planFile.planId,
        write: true,
        expectedHash: planFile.pomHash,
        packages: chosen.map((item) => item.packageName),
        source: 'panel'
      });
      if (!applied.ok) {
        void vscode.window.showErrorMessage(`写入 pom 失败：${applied.reason ?? '未知原因'}`);
        return;
      }
      appliedCount = applied.applied?.length ?? chosen.length;
      this.setDeepFixStage('校验编译');
      const buildStartedAt = Date.now();
      const build = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: '质量中心：升级依赖后校验编译…',
          cancellable: false
        },
        () => run('mvn', ['-B', '-q', ...mavenMirrorArgs(), '-DskipTests', 'compile'], root, 20 * 60_000)
      );
      const buildTail = (build.stderr || build.stdout)
        .split(/\r?\n/)
        .filter(Boolean)
        .slice(-6)
        .join('\n');
      // 门禁结果落盘：退出码、耗时、输出尾部，后续优化直接读事实而不是猜
      recordUpgradeGate(
        root,
        planFile.planId,
        'panel',
        {
          name: 'compile',
          ok: build.code === 0,
          exitCode: build.code,
          durationMs: Date.now() - buildStartedAt,
          outputTail: buildTail
        },
        { hashAfter: applied.hashAfter, packages: applied.applied }
      );
      if (build.code !== 0) {
        const revert = revertUpgradePlan(root, planFile.planId, { source: 'panel' });
        const tail = buildTail;
        const rollback = revert.ok
          ? '已回滚到计划前快照'
          : `回滚失败：${revert.reason ?? '未知原因'}（请先确认 pom.xml 状态）`;
        this.log(`依赖升级后编译失败，${rollback}：\n${tail}`);
        const pick = await vscode.window.showErrorMessage(
          `依赖升级后编译失败，${rollback}：\n${tail}`,
          '复制给 AI',
          '查看日志'
        );
        if (pick === '复制给 AI') {
          await vscode.env.clipboard.writeText(
            buildAgentPrompt(root, {
              failure: `依赖升级后编译失败，${rollback}。计划 ${planFile.planId}。Maven 输出：\n${tail}`
            })
          );
          void vscode.window.showInformationMessage(
            '已复制给 AI：包含失败日志、当前计划、分组顺序与「一次一组、失败即回滚」的硬性规则。'
          );
        } else if (pick === '查看日志') {
          this.output?.show(true);
        }
        return;
      }
      compiled = true;
      this.log('依赖升级通过编译校验');
    } finally {
      this.deepFixState = null;
      this.push();
    }

    if (compiled) {
      await this.scanAndPush();
      const cvesAfter = this.upgradeCveCount();
      recordUpgradeGate(
        root,
        planFile.planId,
        'panel',
        { name: 'rescan', ok: true, exitCode: 0 },
        { stats: { cvesBefore, cvesAfter, resolved: Math.max(0, cvesBefore - cvesAfter) } }
      );
      const state = checkUpgradePlan(root, planFile.planId);
      const leftover =
        state.state === 'applied'
          ? ''
          : `计划还有 ${(state.total ?? 0) - (state.appliedCount ?? 0)} 个候选未落盘` +
            `${state.nextGroup ? `（下一组 ${state.nextGroup}）` : ''}，可用「复制给 AI 继续」分批推进。`;
      void vscode.window.showInformationMessage(
        `已升级 ${appliedCount} 个依赖并通过编译校验，已重新扫描。${leftover}`
      );
      const spring = chosen.find(
        (item) =>
          item.groupId === 'org.springframework.boot' && (item.mode === 'parent' || item.mode === 'bom')
      );
      if (spring) {
        const bootVersion = spring.to;
        const answer = await vscode.window.showInformationMessage(
          `Spring Boot 已升级到 ${bootVersion} 并通过编译。是否继续执行代码级迁移？` +
            '（rewrite-spring，会改动业务代码，执行前可预览 diff）',
          '执行代码迁移',
          '稍后'
        );
        if (answer === '执行代码迁移') {
          await this.deepFix({
            recipes: ['org.openrewrite.java.spring.boot2.UpgradeSpringBoot_2_7'],
            label: `Spring Boot ${bootVersion} 代码迁移`
          });
        }
      }
    }
  }

  /**
   * 向导第 1 步：只生成计划，不碰 pom。
   * 与 CLI/MCP 共用 createUpgradePlan，避免面板另起一套候选算法。
   */
  private async createPlanOnly(): Promise<void> {
    const root = this.runner.root();
    const result = this.runner.result;
    if (!root || !result) {
      void vscode.window.showInformationMessage('还没有扫描结果，请先执行扫描。');
      return;
    }
    try {
      const plan = createUpgradePlan(root, readIssues(root), { reuse: true, source: 'panel' }).plan;
      if (plan.candidates.length === 0) {
        const detail = plan.skipped.slice(0, 5).map((item) => `· ${item.packageName}：${item.reason}`).join('\n');
        void vscode.window.showInformationMessage(`没有可直接升级的依赖${detail ? `：\n${detail}` : ''}`);
        return;
      }
      const groups = plan.groups.map((group) => `${group.label} ${group.candidates.length} 项`).join(' · ');
      void vscode.window.showInformationMessage(
        `升级计划已生成：${groups}。面板已展开每个依赖和版本，可直接复制给 AI 执行。`
      );
    } catch (error) {
      void vscode.window.showErrorMessage(
        `生成升级计划失败：${error instanceof Error ? error.message : String(error)}`
      );
    }
    this.push();
  }

  /**
   * 计划过期时优先 rebase：保留原计划的目标版本，只按当前 pom 重算基线。
   * 与“重新生成计划”不同，后者会按当前扫描结果重新推导目标版本。
   */
  private async rebasePlanOnly(): Promise<void> {
    const root = this.runner.root();
    if (!root) {
      void vscode.window.showInformationMessage('还没有打开项目。');
      return;
    }
    let check: ReturnType<typeof checkUpgradePlan>;
    try {
      check = checkUpgradePlan(root);
    } catch {
      void vscode.window.showInformationMessage('当前还没有升级计划，先生成计划。');
      return;
    }
    if (check.state !== 'stale') {
      void vscode.window.showInformationMessage(
        `当前计划${check.state === 'pending' ? '仍有效' : '状态为 ' + check.state}，不需要升级。`
      );
      return;
    }
    try {
      const rebased = rebaseUpgradePlan(root, check.planId, { source: 'panel' });
      this.log(`升级计划：${check.planId} → ${rebased.plan.planId}，保留 ${rebased.plan.candidates.length} 项目标版本`);
      void vscode.window.showInformationMessage(
        `计划已升级：${check.planId} → ${rebased.plan.planId}；` +
        `保留 ${rebased.plan.candidates.length} 项目标版本，未改 pom。`
      );
    } catch (error) {
      void vscode.window.showErrorMessage(
        `升级计划失败：${error instanceof Error ? error.message : String(error)}`
      );
    }
    this.push();
  }

  /**
   * 计划过期时先让 AI 判断：rebase 保留目标、重新生成，还是先人工处理/回滚。
   * 本轮只复制分析指令，不写计划、不改 pom；AI 等用户确认后才调用写工具。
   */
  private async copyStalePlanAnalysis(): Promise<void> {
    const root = this.runner.root();
    if (!root) {
      void vscode.window.showInformationMessage('还没有打开项目。');
      return;
    }
    let check: ReturnType<typeof checkUpgradePlan>;
    try {
      check = checkUpgradePlan(root);
    } catch {
      void vscode.window.showInformationMessage('当前还没有升级计划，先生成计划。');
      return;
    }
    if (check.state !== 'stale') {
      void vscode.window.showInformationMessage('当前计划没有过期，不需要做“升级计划”判断。');
      return;
    }
    const plan = readUpgradePlan(root, check.planId);
    const loaded = loadPolicy(root);
    const issues = readIssues(root);
    const packages = new Set(
      issues.map((item) => item.packageName).filter((name): name is string => Boolean(name))
    );
    const targets = plan.candidates.slice(0, 24).map(
      (item) =>
        `- ${item.packageName}: ${item.from} → ${item.to}` +
        `（${PLAN_GROUP_LABEL[item.group]}` +
        `${item.property ? `，属性 ${item.property}` : ''}${item.cveCount ? `，${item.cveCount} CVE` : ''}）`
    );
    const diff = check.diffSummary;
    const diffLines = diff?.items?.length
      ? diff.items.slice(0, 8).map((item) => `- ${item.file}:${item.line} ${item.old || '（空）'} → ${item.new || '（空）'}`)
      : ['- （没有可读的 pom 差异摘要，直接读 pom 与 plan.json）'];
    const prompt = [
      '你是质量中心的“升级计划过期”决策助手。当前计划已过期，必须先判断处理方式；本轮只分析，不改 pom，也不直接 apply。',
      '',
      '事实：',
      `- 旧计划：${check.planId}`,
      '- 状态：stale（0 项落盘，pom 在计划生成后被改过）',
      `- 计划哈希：expected ${check.expectedHash} / actual ${check.actualHash}`,
      `- 旧计划目标（${plan.candidates.length} 项${plan.candidates.length > targets.length ? '，下列前 ' + targets.length : ''}）：`,
      ...(targets.length ? targets : ['- 旧计划没有候选']),
      `- pom 与旧计划的差异：${diff ? diff.hunks + ' 个 hunk' + (diff.truncated ? '（已截断）' : '') : '未登记'}`,
      ...diffLines,
      `- 项目策略：buildGate=${loaded.policy.buildGate}，runTests=${loaded.policy.runTests}，` +
        `allowDependencyManagement=${loaded.policy.allowDependencyManagement}，` +
        `Java=${loaded.javaVersion ?? '?'}${loaded.targetJavaVersion ? '→' + loaded.targetJavaVersion : ''}`,
      `- 扫描到的依赖包：${packages.size} 个（.quality-center/issues.json）`,
      '',
      '请按顺序：',
      '1. 读 pom.xml、.quality-center/upgrade/' + check.planId + '/plan.json 与 pom.diff、.quality-center/issues.json、.quality-center/upgrade-policy.json，并先用 quality_next 或 qc next 确认当前状态。',
      '2. 逐项判断旧目标是否仍成立，重点检查父 POM/BOM 版本、dependencyManagement、属性覆盖、已手工升级或删除的依赖、传递依赖变化；不要把“旧计划写了目标”当作事实。',
      '3. 只给一个推荐：',
      '   A. rebase 保留目标：旧目标仍成立，只需要按当前 pom 重算基线；',
      '   B. 重新生成：pom、策略或扫描结果已改变目标，必须重新推导目标版本；',
      '   C. 先人工处理/回滚：存在手工改动、BOM/属性冲突或无法判断的差异，不能自动选。',
      '输出格式：推荐（A/B/C）+ 理由 + 每项包名/旧目标/当前版本/建议目标/依据（文件:行或属性）/风险；如果选 C，写清需要用户先做什么。',
      '4. 本轮只输出分析和推荐，然后停下来等用户确认；不要调用任何写 plan 或写 pom 的工具。用户确认 A 后，才调用 quality_upgrade_plan 并传 rebasePlanId=' + check.planId + '；确认 B 后才重新生成；确认 C 先停下。绝不要 apply 旧计划。'
    ].join('\n');
    await vscode.env.clipboard.writeText(prompt);
    void vscode.window.showInformationMessage(
      '已复制「计划过期分析」指令：AI 先判断 rebase/重新生成/人工处理，确认后才写计划。'
    );
  }

  /**
   * 向导主入口：只升级当前一组，组后立刻跑策略门禁。
   * 成功自动提示下一组；失败保留现场，并把 Maven 报错翻译成原因/影响/建议。
   */
  /**
   * 一次性授权：面板是唯一写 authorization.json 的人类入口（MCP 只读）。
   * 流程保持“先看清单、再确认、才写入”：选族 → 填跨线兼容证据 → 选终态策略 → 摘要确认。
   */
  private async authorizeStart(): Promise<void> {
    await this.showAuthorizationPage();
  }

  /** 授权必须在编辑器标签里逐项看清楚：QuickPick 只有族名和内部术语，用户没法判断同意了什么 */
  private async showAuthorizationPage(): Promise<void> {
    const root = this.runner.root();
    this.log('收到一次性授权请求');
    if (!root) {
      void vscode.window.showInformationMessage('还没有打开项目。');
      return;
    }
    const issues = readIssues(root);
    if (!issues.length) {
      void vscode.window.showInformationMessage('还没有可用的扫描结果，请先执行扫描再授权。');
      return;
    }
    if (this.runLocked()) {
      void vscode.window.showWarningMessage('当前有 AI 运行在推进，先等它结束或暂停，再由人授权。');
      return;
    }
    // 盘上已有的计划直接读（毫秒级）。以前这里无条件重算计划：点一下按钮，扩展宿主就在同步拉
    // 仓库元数据（repo-cache 被动过），面板看起来就是“点了完全没反应”。
    let planFile: ReturnType<typeof createUpgradePlan>['plan'];
    let planReused = true;
    try {
      planFile = readUpgradePlan(root);
    } catch {
      planReused = false;
      try {
        planFile = await this.createPlanForAuthorization(root, issues);
      } catch (error) {
        void vscode.window.showErrorMessage(
          `生成升级计划失败：${error instanceof Error ? error.message : String(error)}`
        );
        return;
      }
    }
    let stalePlan = false;
    try {
      const next = buildNextAction(root, { writeHandoff: false });
      stalePlan = (next.state === 'stale' || next.state === 'drift') && Boolean(next.plan);
    } catch {
      stalePlan = false;
    }

    // 授权页的族卡（含每族范围/改动量与全部命中）统一由 authorizationFamilies 构建，预览脚本用同一份逻辑
    const familyCards: AuthorizationFamily[] = buildAuthorizationFamilyCards(issues, readRuleFamilyDecisions(root));

    const existing = loadAuthorization(root);
    const active = existing.exists && isAuthorizationActive(existing);

    if (!this.authorizationPanel) {
      this.authorizationPanel = vscode.window.createWebviewPanel(
        'qualityCenterAuthorization',
        '质量中心 · 一次性授权',
        vscode.ViewColumn.One,
        { enableScripts: true, retainContextWhenHidden: true }
      );
      this.authorizationPanel.onDidDispose(() => {
        this.authorizationPanel = undefined;
      });
      this.authorizationPanel.webview.onDidReceiveMessage(
        (message: {
          type?: string;
          families?: string[];
          evidence?: Record<string, string>;
          terminalPolicy?: string;
          includeDm?: boolean;
        }) => {
          void this.handleAuthorizationPageMessage(message);
        }
      );
    }
    this.authorizationPanel.title = `质量中心 · 一次性授权（${path.basename(root)}）`;
    this.authorizationPanel.webview.html = getAuthorizationHtml({
      project: path.basename(root),
      nonce: createNonce(),
      cspSource: this.authorizationPanel.webview.cspSource,
      signer: os.userInfo().username || 'panel',
      planId: planFile.planId,
      planReused,
      stalePlan,
      totalItems: issues.length,
      families: familyCards,
      crossLine: planFile.candidates
        .filter((item) => item.crossLine)
        .map((item) => ({
          packageName: item.packageName,
          from: item.from,
          to: item.to,
          riskId: this.crossLineRiskId(item.packageName, item.to),
          cveCount: item.cveCount
        })),
      dm: planFile.skipped
        .filter(
          (item) => item.decision === 'policy-denied' || /dependencyManagement|策略未授权/.test(item.reason ?? '')
        )
        .map((item) => ({ packageName: item.packageName, reason: item.reason, cveCount: item.cveCount })),
      terminalPolicy: 'report-and-finish',
      existing: active
        ? { authorizationId: existing.value?.authorizationId, expiresAt: existing.value?.expiresAt }
        : undefined
    });
    this.authorizationPanel.reveal(vscode.ViewColumn.One, false);
    this.log('授权页已渲染');
  }

  private crossLineRiskId(packageName: string, to?: string): string {
    const artifact = packageName.split(':').pop() ?? packageName;
    return `R-CROSSLINE-${artifact}-${to ?? ''}`.replace(/[^A-Za-z0-9._-]/g, '-').toUpperCase();
  }

  private async handleAuthorizationPageMessage(message: {
    type?: string;
    families?: string[];
    evidence?: Record<string, string>;
    terminalPolicy?: string;
    includeDm?: boolean;
    file?: string;
    line?: number;
  }): Promise<void> {
    switch (message.type) {
      case 'closeAuthorization':
        this.authorizationPanel?.dispose();
        break;
      case 'openAuthorizationLocation':
        await this.openAuthorizationLocation(String(message.file ?? ''), Number(message.line) || 1);
        break;
      case 'authorizationApply':
        await this.applyAuthorizationFromPage({
          families: message.families ?? [],
          evidence: message.evidence ?? {},
          terminalPolicy: message.terminalPolicy,
          includeDm: message.includeDm !== false
        });
        break;
      default:
        break;
    }
  }

  /** 授权页里点命中路径：在编辑器打开该文件并跳到那一行（绝对路径直接用，相对路径按项目根解析） */
  private async openAuthorizationLocation(file: string, line: number): Promise<void> {
    const root = this.runner.root();
    if (!file) {
      return;
    }
    const candidate = path.isAbsolute(file) ? file : path.join(root ?? '', file.replace(/^[\\/]+/, ''));
    const uri = vscode.Uri.file(path.normalize(candidate));
    try {
      const document = await vscode.workspace.openTextDocument(uri);
      const position = new vscode.Position(Math.max(0, Math.min(line - 1, Math.max(0, document.lineCount - 1))), 0);
      const range = new vscode.Range(position, position);
      // 复用同一个编辑器组：每次点都 Beside 会不停切新组（变成一排窗口），
      // 授权页所在的组被挤到后台还会让页面滚回顶部。第一次开一个组，之后固定在里面换文件。
      const reveal = async (viewColumn: vscode.ViewColumn) => {
        const editor = await vscode.window.showTextDocument(document, {
          preview: false,
          viewColumn,
          selection: range
        });
        editor.revealRange(range, vscode.TextEditorRevealType.InCenter);
        return editor;
      };
      let editor: vscode.TextEditor | undefined;
      try {
        editor = await reveal(this.authorizationLocationColumn ?? vscode.ViewColumn.Beside);
      } catch {
        // 记下的列可能已经被用户关掉：退回 Beside 重开一次
        editor = await reveal(vscode.ViewColumn.Beside);
      }
      if (editor && typeof editor.viewColumn === 'number') {
        this.authorizationLocationColumn = editor.viewColumn;
      }
    } catch (error) {
      void vscode.window.showWarningMessage(
        `打不开命中位置：${candidate}（${error instanceof Error ? error.message : String(error)}）`
      );
    }
  }

  /** 页面只提供“选择”；族清单、跨线清单、DM 清单仍然从盘上重算，避免 UI 传来的结构被信任 */
  private async applyAuthorizationFromPage(payload: {
    families: string[];
    evidence: Record<string, string>;
    terminalPolicy?: string;
    includeDm: boolean;
  }): Promise<void> {
    const root = this.runner.root();
    if (!root) {
      return;
    }
    const issues = readIssues(root);
    let planFile: ReturnType<typeof createUpgradePlan>['plan'];
    try {
      planFile = readUpgradePlan(root);
    } catch {
      try {
        planFile = await this.createPlanForAuthorization(root, issues);
      } catch (error) {
        void vscode.window.showErrorMessage(
          `生成升级计划失败：${error instanceof Error ? error.message : String(error)}`
        );
        return;
      }
    }
    const crossLine = planFile.candidates.filter((item) => item.crossLine);
    const dmSkipped = planFile.skipped.filter(
      (item) => item.decision === 'policy-denied' || /dependencyManagement|策略未授权/.test(item.reason ?? '')
    );
    const families = buildRuleFamilies(issues, readRuleFamilyDecisions(root)).filter(
      (family) => family.action !== 'informational' && family.count > 0
    );

    // 跨大版本：只接受能复核的证据；弱证据直接打回页面，不静默跳过
    const errors: string[] = [];
    const crossLinePackages: Array<{ packageName: string; to: string; riskId: string; compatEvidence: string }> = [];
    for (const item of crossLine) {
      const evidence = String(payload.evidence[item.packageName] ?? '').trim();
      if (!evidence) {
        continue;
      }
      if (isWeakCompatEvidence(evidence)) {
        errors.push(
          `${item.packageName}：证据不足，必须写依赖树差异 / 受影响 API 引用点 / 测试或冒烟，不能只写构建通过`
        );
        continue;
      }
      crossLinePackages.push({
        packageName: item.packageName,
        to: item.to,
        riskId: this.crossLineRiskId(item.packageName, item.to),
        compatEvidence: evidence
      });
    }
    if (errors.length) {
      void this.authorizationPanel?.webview.postMessage({ type: 'authorizationErrors', errors });
      return;
    }

    const familiesAccepted = families
      .map((family) => family.id)
      .filter((id) => payload.families.includes(id));
    const familiesManual = families.map((family) => family.id).filter((id) => !familiesAccepted.includes(id));
    const terminalPolicy = payload.terminalPolicy === 'stop-at-gates' ? 'stop-at-gates' : 'report-and-finish';
    const now = new Date();
    const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-');
    const policy = loadPolicy(root).policy;
    const crossLineWithEvidence = crossLinePackages.map((item) => {
      const written = writeCompatEvidence(
        root,
        item.packageName,
        item.to,
        item.compatEvidence,
        os.userInfo().username || 'user'
      );
      return { ...item, evidenceId: written.value?.evidenceId, error: written.error };
    });
    const evidenceError = crossLineWithEvidence.find((item) => !item.evidenceId);
    if (evidenceError) {
      void vscode.window.showErrorMessage(
        `跨线证据未写入：${evidenceError.packageName}@${evidenceError.to} ${evidenceError.error ?? ''}`
      );
      return;
    }
    const dmPackages = payload.includeDm ? dmSkipped : [];
    const document = {
      schemaVersion: '1',
      authorizationId: `auth-${stamp}`,
      status: 'active',
      grantedAt: now.toISOString(),
      grantedBy: os.userInfo().username || 'user',
      expiresAt: new Date(now.getTime() + 7 * 24 * 3600 * 1000).toISOString(),
      runId: null,
      oneRunOnly: true,
      terminalPolicy,
      scopes: ['all'],
      upgrade: {
        runTests: policy.runTests,
        buildGate: policy.buildGate,
        crossLine: {
          mode: 'allow-list',
          packages: crossLineWithEvidence.map((item) => ({
            packageName: item.packageName,
            to: item.to,
            riskId: item.riskId,
            compatEvidence: item.compatEvidence,
            evidenceId: item.evidenceId
          }))
        },
        dependencyManagement: {
          mode: 'allow-list',
          packages: dmPackages.map((item) => ({
            packageName: item.packageName,
            reason: item.reason && item.reason.length >= 4 ? item.reason : '间接依赖 CVE，需要按项锁定版本'
          }))
        }
      },
      static: {
        families: { accepted: familiesAccepted, rejected: [], manual: familiesManual },
        maxBatch: 50,
        sampleDiffRequired: true
      },
      release: { maxManualItems: 0, requireTests: policy.runTests },
      secrets: { mode: 'report-only', rotationConfirmedBy: null, rotationConfirmedAt: null },
      risks: { accepted: [] }
    };
    const preview = previewAuthorization(root, document);
    if (!preview.ok) {
      void this.authorizationPanel?.webview.postMessage({
        type: 'authorizationErrors',
        errors: preview.errors
      });
      return;
    }
    const samplePage = path.join(root, '.quality-center', 'sample-diff', '授权样本预览.md');
    const sampleLines = ['# 授权样本预览', '', `授权 ${document.authorizationId}`, ''];
    for (const sample of preview.samples ?? []) {
      sampleLines.push(`## ${sample.familyId}（${sample.items.length} 条样本）`, '');
      sample.items.forEach((item, index) => {
        sampleLines.push(
          `${index + 1}. ${item.file ?? '?'}:${item.line ?? '?'} [${item.rule}]`,
          `   - ${item.message ?? ''}`,
          ''
        );
      });
    }
    await vscode.workspace.fs.createDirectory(vscode.Uri.file(path.dirname(samplePage)));
    await vscode.workspace.fs.writeFile(vscode.Uri.file(samplePage), Buffer.from(sampleLines.join('\n'), 'utf8'));
    const applied = applyAuthorization(root, document, { sampleAck: true });
    if (!applied.ok) {
      void this.authorizationPanel?.webview.postMessage({ type: 'authorizationErrors', errors: applied.errors });
      this.push();
      return;
    }
    void vscode.window.showInformationMessage(
      `授权已生效（${document.authorizationId}）：跨线 ${crossLineWithEvidence.length} 项、DM ${dmPackages.length} 项、规则族 ${familiesAccepted.length} 个；清单外的项会写入终态报告。`
    );
    this.authorizationPanel?.dispose();
    this.push();
    await this.copyDrivePrompt();
  }


  /** 只有盘上没有任何计划时才现算；用进度通知顶住，避免用户以为按钮没反应 */
  private async createPlanForAuthorization(
    root: string,
    issues: ReturnType<typeof readIssues>
  ): Promise<ReturnType<typeof createUpgradePlan>['plan']> {
    this.log('盘上没有升级计划，开始现算（读取仓库元数据，可能要几十秒）');
    return vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: '质量中心：生成升级计划（读取仓库元数据，可能要几十秒）',
        cancellable: false
      },
      async () => {
        // 先让通知绘制出来，再做同步的重活
        await new Promise((resolve) => setTimeout(resolve, 60));
        return createUpgradePlan(root, issues, { reuse: true, source: 'panel' }).plan;
      }
    );
  }

  private async upgradeNextGroup(): Promise<void> {
    this.log('向导：收到「只升级当前组」');
    const root = this.runner.root();
    const result = this.runner.result;
    if (!root || !result) {
      void vscode.window.showInformationMessage('还没有扫描结果，请先执行扫描。');
      return;
    }
    if (this.deepFixState) {
      void vscode.window.showInformationMessage('当前有修复任务在执行，请稍后再试。');
      return;
    }
    if (this.previewPanel) {
      this.previewPanel.reveal();
      void vscode.window.showInformationMessage('已有预览窗口打开，请先应用或取消。');
      return;
    }
    const pomFile = path.join(root, 'pom.xml');
    const openPom = vscode.workspace.textDocuments.find(
      (document) => document.uri.fsPath.toLowerCase() === pomFile.toLowerCase()
    );
    if (openPom?.isDirty) {
      void vscode.window.showWarningMessage('pom.xml 有未保存的修改，请先保存后再执行升级。');
      return;
    }

    let planFile: ReturnType<typeof createUpgradePlan>['plan'];
    try {
      planFile = createUpgradePlan(root, readIssues(root), { reuse: true, source: 'panel' }).plan;
    } catch (error) {
      void vscode.window.showErrorMessage(
        `生成升级计划失败：${error instanceof Error ? error.message : String(error)}`
      );
      return;
    }
    if (planFile.candidates.length === 0) {
      void vscode.window.showInformationMessage('没有可直接升级的依赖，先重新扫描确认。');
      return;
    }

    const state = checkUpgradePlan(root, planFile.planId);
    const group = state.nextGroup;
    if (!group) {
      const pick = await vscode.window.showInformationMessage(
        `计划 ${planFile.planId} 的候选都已写入。下一步编译并运行测试，确认没有破坏现有功能吗？`,
        { modal: true, detail: '会按策略执行 Maven 编译与测试；失败会保留日志和现场，可回滚到升级前。' },
        '编译并测试',
        '打开交接'
      );
      if (pick === '编译并测试') {
        await this.buildGate();
      } else if (pick === '打开交接') {
        await this.openHandoffFile();
      }
      return;
    }

    const groupCandidates = planFile.candidates.filter((item) => item.group === group);
    const label = PLAN_GROUP_LABEL[group];
    const crossLine = group === 'cross-line';

    const original = fs.readFileSync(pomFile, 'utf8');
    let model = original;
    const entries: UpgradePreviewEntry[] = [];
    for (const item of groupCandidates) {
      const applied = applyUpgrade(model, planCandidateToUpgrade(planFile, item));
      if (!applied) {
        continue;
      }
      model = applied.text;
      entries.push({
        packageName: item.packageName,
        from: item.from,
        to: item.to,
        cveCount: item.cveCount,
        mode: item.mode,
        source: item.source,
        affects: item.affects,
        note: item.note,
        alternatives: [item.to],
        changes: applied.changes
      });
    }
    if (entries.length === 0) {
      void vscode.window.showInformationMessage('这一组在 pom.xml 里没有可定位的改动，请重新生成计划。');
      return;
    }
    const profile = detectProjectProfile(root);
    const projectParts = [
      profile.javaVersion ? `Java ${profile.javaVersion}` : '',
      profile.springBootVersion ? `Spring Boot ${profile.springBootVersion} → ${planFile.project.frameworkTarget ?? '未声明'}` : ''
    ].filter(Boolean);
    const decision = await this.showUpgradePreview(
      entries,
      this.upgradeSkippedDetails(planFile.skipped),
      projectParts.join(' · ')
    );
    if (!decision) {
      this.log('用户取消了依赖升级预览');
      return;
    }
    if (decision.authorize?.length) {
      await this.authorizeManagePackages(root, decision.authorize);
      return;
    }
    const chosen = groupCandidates.filter((item) => decision.packages.includes(item.packageName));
    if (chosen.length === 0) {
      return;
    }

    const current = fs.readFileSync(pomFile, 'utf8');
    const cvesBefore = this.upgradeCveCount();
    this.beginDeepFix('写入 pom', 2);
    this.log(
      `向导升级「${label}」：${chosen.map((item) => `${item.packageName} ${item.from}→${item.to}`).join(', ')}`
    );
    try {
      const applied = applyUpgradePlan(root, {
        planId: planFile.planId,
        write: true,
        expectedHash: hashText(current),
        packages: chosen.map((item) => item.packageName),
        allowCrossLine: crossLine,
        source: 'panel'
      });
      if (!applied.ok) {
        this.deepFixState = null;
        this.push();
        void vscode.window.showErrorMessage(`写入 pom 失败：${applied.reason ?? '未知原因'}`);
        return;
      }

      this.setDeepFixStage('编译与测试');
      const build = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `质量中心：「${label}」已写入，正在编译并测试…`,
          cancellable: false
        },
        () =>
          buildProject(root, (line) => {
            if (/^\[INFO\] (Building|BUILD|---)|^\[ERROR\]/.test(line)) {
              this.log(line.replace(/^\[INFO\]\s*/, ''));
            }
          })
      );
      this.deepFixState = null;
      this.push();

      if (!build.ok) {
        const explanation = explainBuildFailure(root);
        this.log(`「${label}」构建失败：${explanation.cause}\n${explanation.suggestion}`);
        const pick = await vscode.window.showErrorMessage(
          `「${label}」构建失败，已保留现场（未自动回滚）。\n` +
            `原因：${explanation.cause}\n影响：${explanation.impact}\n建议：${explanation.suggestion}`,
          { modal: true },
          '回滚到计划前',
          '查看日志',
          '复制给 AI'
        );
        if (pick === '回滚到计划前') {
          await this.rollbackPlan(planFile.planId);
        } else if (pick === '查看日志') {
          await this.openBuildLog();
        } else if (pick === '复制给 AI') {
          await vscode.env.clipboard.writeText(
            buildAgentPrompt(root, {
              failure: `「${label}」构建失败。原因：${explanation.cause}\n影响：${explanation.impact}\n建议：${explanation.suggestion}`
            })
          );
          void vscode.window.showInformationMessage('已复制给 AI：包含失败原因、当前计划与「一次一组」的硬性规则。');
        }
        return;
      }

      const after = checkUpgradePlan(root, planFile.planId);
      await this.scanAndPush();
      const cvesAfter = this.upgradeCveCount();
      recordUpgradeGate(
        root,
        planFile.planId,
        'panel',
        { name: 'rescan', ok: true, exitCode: 0 },
        { stats: { cvesBefore, cvesAfter, resolved: Math.max(0, cvesBefore - cvesAfter) } }
      );
      if (after.state === 'applied') {
        const pick = await vscode.window.showInformationMessage(
          `「${label}」已升级并通过构建，计划全部落盘。下一步复扫验收。`,
          '复扫验收',
          '打开交接'
        );
        if (pick === '复扫验收') {
          await this.scanAndPush(true);
        } else if (pick === '打开交接') {
          await this.openHandoffFile();
        }
      } else {
        const nextGroup = after.nextGroup;
        const nextCount = nextGroup
          ? planFile.candidates.filter((item) => item.group === nextGroup).length
          : 0;
        const pick = await vscode.window.showInformationMessage(
          `「${label}」已升级并通过构建（${after.appliedCount ?? 0}/${after.total ?? 0}）。` +
            `${nextGroup ? `下一组：${PLAN_GROUP_LABEL[nextGroup]}（${nextCount} 项）。` : ''}`,
          '继续下一组',
          '打开交接',
          '稍后'
        );
        if (pick === '继续下一组') {
          await this.upgradeNextGroup();
        } else if (pick === '打开交接') {
          await this.openHandoffFile();
        }
      }
    } finally {
      if (this.deepFixState) {
        this.deepFixState = null;
        this.push();
      }
    }
  }

  /**
   * 直接依赖都处理完、只剩间接依赖时，打开预览让用户按项授权。
   * 这里不写 pom：授权只更新 upgrade-policy.json，随后重新生成计划。
   */
  private async openPolicyPreview(): Promise<void> {
    const root = this.runner.root();
    if (!root || !this.runner.result) {
      void vscode.window.showInformationMessage('还没有扫描结果，请先执行扫描。');
      return;
    }
    if (this.runner.isRunning || this.deepFixState) {
      void vscode.window.showInformationMessage('当前有任务在执行，请稍后再处理待决定项。');
      return;
    }
    if (this.previewPanel) {
      this.previewPanel.reveal();
      void vscode.window.showInformationMessage('已有预览窗口打开，请先处理完再继续。');
      return;
    }
    let planFile: ReturnType<typeof readUpgradePlan>;
    let planId = '';
    try {
      // 只读当前活动计划，不再按最新 issues 重新生成：否则上一轮报告里的 1 项
      // 会在预览里突然变成 2 项（旧依赖快照复活），用户无法判断哪个才是当前事实。
      const active = checkUpgradePlan(root);
      planId = active.planId;
      planFile = readUpgradePlan(root, planId);
    } catch (error) {
      void vscode.window.showErrorMessage(
        `读取升级计划失败：${error instanceof Error ? error.message : String(error)}。请先生成计划，再处理待授权项。`
      );
      return;
    }
    const skipped = this.upgradeSkippedDetails(planFile.skipped);
    const policySkipped = skipped.filter((item) => /dependencyManagement|策略未授权/.test(item.reason || ''));
    if (!policySkipped.length) {
      void vscode.window.showInformationMessage('当前没有需要按项授权的间接依赖。');
      return;
    }
    const profile = detectProjectProfile(root);
    const projectParts = [
      profile.javaVersion ? `Java ${profile.javaVersion}` : '',
      profile.springBootVersion
        ? `Spring Boot ${profile.springBootVersion} → ${planFile.project.frameworkTarget ?? '未声明'}`
        : '',
      planId ? `计划 ${planId}` : ''
    ].filter(Boolean);
    const decision = await this.showUpgradePreview([], skipped, projectParts.join(' · '));
    if (decision?.authorize?.length) {
      await this.authorizeManagePackages(root, decision.authorize);
    }
  }

  /** 单独跑一次策略门禁：构建 + 写 build-result.json，失败给翻译 */
  private async buildGate(): Promise<void> {
    const root = this.runner.root();
    if (!root) {
      void vscode.window.showInformationMessage('还没有打开项目。');
      return;
    }
    if (this.deepFixState) {
      void vscode.window.showInformationMessage('当前有任务在执行，请稍后再试。');
      return;
    }
    const build = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: '质量中心：编译并测试…',
        cancellable: false
      },
      () =>
        buildProject(root, (line) => {
          if (/^\[INFO\] (Building|BUILD|---)|^\[ERROR\]/.test(line)) {
            this.log(line.replace(/^\[INFO\]\s*/, ''));
          }
        })
    );
    this.push();
    if (!build.ok) {
      const explanation = explainBuildFailure(root);
      const pick = await vscode.window.showErrorMessage(
        `构建失败。\n原因：${explanation.cause}\n影响：${explanation.impact}\n建议：${explanation.suggestion}`,
        { modal: true },
        '查看日志'
      );
      if (pick === '查看日志') {
        await this.openBuildLog();
      }
      return;
    }
    const pick = await vscode.window.showInformationMessage(
      `编译与测试通过（${build.seconds.toFixed(1)} 秒，级别 ${build.gate ?? 'package'}）。`,
      '复扫验收',
      '打开交接'
    );
    if (pick === '复扫验收') {
      await this.scanAndPush(true);
    } else if (pick === '打开交接') {
      await this.openHandoffFile();
    }
  }

  /** 把最近一次构建失败翻译成三段，而不是让用户自己读 Maven 日志 */
  private async showBuildExplanation(): Promise<void> {
    const root = this.runner.root();
    if (!root) {
      return;
    }
    const explanation = explainBuildFailure(root);
    if (explanation.ok) {
      void vscode.window.showInformationMessage(explanation.cause);
      return;
    }
    const pick = await vscode.window.showErrorMessage(
      `原因：${explanation.cause}\n影响：${explanation.impact}\n建议：${explanation.suggestion}`,
      { modal: true },
      '回滚到计划前',
      '查看日志',
      '复制给 AI'
    );
    if (pick === '回滚到计划前') {
      let planId = '';
      try {
        planId = checkUpgradePlan(root).planId;
      } catch {
        planId = '';
      }
      if (planId) {
        await this.rollbackPlan(planId);
      } else {
        void vscode.window.showInformationMessage('没有可回滚的升级计划。');
      }
    } else if (pick === '查看日志') {
      await this.openBuildLog();
    } else if (pick === '复制给 AI') {
      await vscode.env.clipboard.writeText(
        buildAgentPrompt(root, {
          failure: `原因：${explanation.cause}\n影响：${explanation.impact}\n建议：${explanation.suggestion}`
        })
      );
      void vscode.window.showInformationMessage('已复制给 AI。');
    }
  }

  private async rollbackPlan(planId: string): Promise<void> {
    const root = this.runner.root();
    if (!root) {
      return;
    }
    const confirm = await vscode.window.showWarningMessage(
      '回滚会把 pom.xml 恢复到「计划生成前」，已完成的分组也会一起退回。确认继续？',
      { modal: true },
      '回滚到计划前',
      '先不回滚'
    );
    if (confirm !== '回滚到计划前') {
      return;
    }
    const result = revertUpgradePlan(root, planId, { source: 'panel' });
    this.push();
    if (!result.ok) {
      void vscode.window.showErrorMessage(`回滚失败：${result.reason ?? '未知原因'}`);
      return;
    }
    void vscode.window.showInformationMessage('已回滚到计划前快照。重新扫描后会给出新的计划。');
  }

  private async revertLatestPlan(): Promise<void> {
    const root = this.runner.root();
    if (!root) {
      return;
    }
    try {
      const plan = readUpgradePlan(root);
      await this.rollbackPlan(plan.planId);
    } catch (error) {
      void vscode.window.showInformationMessage(
        `没有可回滚的计划：${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  /** 重新检测 MCP：配置是否存在、启动器是否齐全、服务是否响应 tools/list */
  private async refreshMcpStatus(): Promise<void> {
    const root = this.runner.root();
    if (!root) {
      this.mcpStatus = {
        state: 'missing',
        label: 'MCP 未配置',
        detail: '还没有打开项目，无法检测。'
      };
      this.push();
      return;
    }
    this.mcpStatus = { state: 'checking', label: '检测 MCP…', detail: '正在启动 qc.cjs mcp 做协议自检。' };
    this.push();
    try {
      this.mcpStatus = await probeMcp(root);
    } catch (error) {
      this.mcpStatus = {
        state: 'broken',
        label: 'MCP 检测失败',
        detail: error instanceof Error ? error.message : String(error)
      };
    }
    this.push();
    await this.maybePromptMcpInstall();
  }

  /** 面板首次发现 MCP 未配置/异常时提示安装；设置里可关闭 */
  private async maybePromptMcpInstall(): Promise<void> {
    if (this.mcpPrompted) {
      return;
    }
    if (this.mcpStatus.state !== 'missing' && this.mcpStatus.state !== 'broken') {
      return;
    }
    if (!vscode.workspace.getConfiguration('qualityCenter').get<boolean>('mcp.notifyMissing', true)) {
      return;
    }
    this.mcpPrompted = true;
    const pick = await vscode.window.showWarningMessage(
      `质量中心：${this.mcpStatus.label}。${this.mcpStatus.detail}`,
      '生成/修复 MCP 配置',
      '稍后'
    );
    if (pick === '生成/修复 MCP 配置') {
      await this.setupMcp();
    }
  }

  private async setupMcp(): Promise<void> {
    const root = this.runner.root();
    if (!root) {
      return;
    }
    await vscode.commands.executeCommand('qualityCenter.integrateAll');
    await this.refreshMcpStatus();
  }

  private async openMcpConfig(): Promise<void> {
    const root = this.runner.root();
    if (!root) {
      return;
    }
    const candidates = ['.trae/mcp.json', '.cursor/mcp.json', '.vscode/mcp.json', '.mcp.json'];
    const file = candidates.map((item) => path.join(root, item)).find((item) => fs.existsSync(item));
    if (!file) {
      void vscode.window.showInformationMessage('还没有生成 MCP 配置。先点「接入」生成。');
      return;
    }
    await vscode.window.showTextDocument(vscode.Uri.file(file), { preview: true });
  }

  /** 复制“全权推进”指令：AI 按 qc next 循环执行，而不是每步等用户点按钮 */
  private async copyDrivePrompt(): Promise<void> {
    await this.copyScopePrompt('all');
  }

  /**
   * 把「当前阶段 + 收尾阻断 + 待接受风险 + 下一步要求」拼成一段话复制给 AI，
   * 用户贴到 Trae 聊天框即可让 AI 弹出决策项，不用自己复述上下文。
   */
  /** 侧栏「下一步」的作答：落盘 gate-answers.json，AI 下一轮读它，不必再问一遍 */
  private async saveGateAnswer(message: { askId?: string; optionId?: string; note?: string }): Promise<void> {
    const root = this.runner.root();
    if (!root || !message.askId) {
      return;
    }
    try {
      writeGateAnswer(root, message.askId, String(message.optionId ?? ''), message.note);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      this.log(`记录下一步答案失败：${detail}`);
      void vscode.window.showErrorMessage(`记录答案失败：${detail}`);
      return;
    }
    this.log(`下一步答案：${message.askId}=${message.optionId ?? ''}`);
    this.push();
  }

  /** 把已作答的选择拼成一段短指令，复制给 AI；没答完就只复制缺失清单 */
  private async copyGateAnswers(): Promise<void> {
    const root = this.runner.root();
    if (!root) {
      void vscode.window.showInformationMessage('还没有打开项目。');
      return;
    }
    const run = runSnapshot(root);
    const final = readFinalSummary(root, run);
    let next: ReturnType<typeof buildNextAction> | undefined;
    try {
      next = fs.existsSync(path.join(root, 'pom.xml')) ? buildNextAction(root, { writeHandoff: false }) : undefined;
    } catch {
      next = undefined;
    }
    const asks = computeGateAsks(final, next, describeAuthorization(root), root);
    const answers = pruneAnswers(asks, readGateAnswers(root));
    const answered = asks.filter((ask) => answers[ask.id]);
    // 只有“答了什么”不够：AI 还得知道这份授权放行了哪些族，否则会把“已授权可批量”当成“还要你确认”
    let dependencyManagementAllowed = false;
    try {
      dependencyManagementAllowed = Boolean(loadPolicy(root).policy.allowDependencyManagement);
    } catch {
      dependencyManagementAllowed = false;
    }
    const authLines = authorizationBriefLines(root, final?.completionItems, { dependencyManagementAllowed });
    const text = [buildGatePrompt(asks, answers), '', '当前授权范围（决定你能批量改什么）：', ...authLines].join('\n');
    await vscode.env.clipboard.writeText(text);
    // 记一笔“已交付”：面板下次打开才能说清是「选过了但没交出去」还是「已经交给 AI、AI 也跑过」
    markGateDelivered(root, answered.map((ask) => ask.id));
    this.log(`复制下一步答复：已答 ${answered.length}/${asks.filter((ask) => ask.options.length > 0).length}`);
    void vscode.window.showInformationMessage(
      answered.length > 0
        ? `已复制 ${answered.length} 项作答（同时记为已交付），贴给 AI 它就会按选择继续。`
        : '还没有作答：复制的是缺口清单，先选一项再复制更省事。'
    );
    this.push();
  }

  /**
   * 「需要你决定」页：发布策略、构建门禁这类带选项的问题，和授权/决策一样开独立标签，
   * 在页里逐条选、一次确认，不再让侧栏里「点一下就算作答」。
   */
  private async showGatePage(): Promise<void> {
    const root = this.runner.root();
    if (!root) {
      void vscode.window.showInformationMessage('还没有打开项目。');
      return;
    }
    // 打开必写在日志里：点“去设置”没反应时，先看是没收到点击、还是页面没造出来
    this.log(`打开「需要你决定」页：${path.basename(root)}`);
    try {
      if (!this.gatePanel) {
        this.gatePanel = vscode.window.createWebviewPanel(
          'qualityCenterGate',
          '质量中心 · 需要你决定',
          // 固定在第一编辑组：Active 在侧栏有焦点时可能落到看不见的组里，表现就是“点了没新页面”
          vscode.ViewColumn.One,
          { enableScripts: true, retainContextWhenHidden: true }
        );
        this.gatePanel.onDidDispose(() => {
          this.gatePanel = undefined;
        });
        this.gatePanel.webview.onDidReceiveMessage(
          (message: {
            type?: string;
            answers?: Record<string, { optionId?: string; note?: string }>;
            copy?: boolean;
          }) => {
            void this.handleGatePageMessage(message);
          }
        );
      }
      this.renderGatePage(root);
      // 不保留焦点：让新页面真正浮到前面，和“点一下就弹出编辑器标签页”的预期一致
      this.gatePanel.reveal(vscode.ViewColumn.One, false);
      this.log('「需要你决定」页已显示');
    } catch (error) {
      const detail = error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : String(error);
      this.log(`打开「需要你决定」页失败：${detail}`);
      void vscode.window.showErrorMessage(`质量中心：设置页打不开（${detail.split('\n')[0]}），详情见输出 → 质量中心。`);
      throw error;
    }
  }

  /** 这一页只放「有选项、且不需要去授权/决策页」的问题 */
  private gatePageAsks(root: string): GatePageAsk[] {
    const run = runSnapshot(root);
    const final = readFinalSummary(root, run);
    let next: ReturnType<typeof buildNextAction> | undefined;
    try {
      next = fs.existsSync(path.join(root, 'pom.xml')) ? buildNextAction(root, { writeHandoff: false }) : undefined;
    } catch {
      next = undefined;
    }
    const asks = computeGateAsks(final, next, describeAuthorization(root), root);
    const answers = pruneAnswers(asks, readGateAnswers(root));
    return asks
      .filter((ask) => (ask.options || []).length > 0 && !ask.open)
      .map((ask) => ({
        id: ask.id,
        title: ask.title,
        hint: ask.hint,
        options: ask.options.map((option) => ({ id: option.id, label: option.label, detail: option.detail })),
        allowNote: ask.allowNote,
        notePlaceholder: ask.notePlaceholder,
        breakdown: ask.breakdown,
        answer: answers[ask.id]
          ? { optionId: answers[ask.id].optionId, note: answers[ask.id].note, at: answers[ask.id].at }
          : undefined
      }));
  }

  private renderGatePage(root: string): void {
    if (!this.gatePanel) return;
    const asks = this.gatePageAsks(root);
    this.gatePanel.title = asks.length
      ? `质量中心 · 需要你决定（${path.basename(root)}）`
      : `质量中心 · 已定案的内容（${path.basename(root)}）`;
    this.gatePanel.webview.html = getGatePageHtml({
      project: path.basename(root),
      nonce: createNonce(),
      cspSource: this.gatePanel.webview.cspSource,
      signer: os.userInfo().username || 'panel',
      asks,
      retained: this.retainedRows(root),
      incompleteRisks: this.incompleteRiskRows(root)
    });
    this.log(`需要你决定页已渲染：${asks.length} 项`);
  }

  /** 已接受但签字不全的风险：说清缺哪一项，并给一个去决策页补齐的入口 */
  private incompleteRiskRows(root: string): { riskId: string; title: string; missing: string[] }[] {
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(root, '.quality-center', 'final-report.json'), 'utf8')) as {
        risks?: {
          riskId?: string;
          title?: string;
          acceptance?: { status?: string; incomplete?: boolean; mitigation?: string; expiresAt?: string };
        }[];
      };
      const risks = Array.isArray(raw.risks) ? raw.risks : [];
      return risks
        .filter((item) => item.acceptance?.status === 'accepted' && item.acceptance?.incomplete)
        .map((item) => {
          const missing: string[] = [];
          if (!String(item.acceptance?.mitigation ?? '').trim()) missing.push('缓解措施');
          if (!String(item.acceptance?.expiresAt ?? '').trim()) missing.push('到期日');
          return {
            riskId: String(item.riskId ?? ''),
            title: String(item.title ?? ''),
            missing: missing.length ? missing : ['签字信息']
          };
        })
        .filter((row) => row.riskId);
    } catch {
      return [];
    }
  }

  /** 「已决定保留」列表：条数取自账本，依据与期限取自保留决定，两边对不上就说对不上 */  private retainedRows(root: string): {
    id: string;
    label: string;
    count: number;
    reason: string;
    decidedAt?: string;
    reviewBy?: string;
  }[] {
    const decisions = readRetentionDecisions(root).filter((item) => item.status === 'active');
    let families: { id?: string; label?: string; retained?: number }[] = [];
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(root, '.quality-center', 'ledger.json'), 'utf8')) as {
        families?: { id?: string; label?: string; retained?: number }[];
      };
      families = Array.isArray(raw.families) ? raw.families : [];
    } catch {
      families = [];
    }
    const rows = decisions.map((decision) => {
      if (decision.scope === 'family') {
        const family = families.find((item) => item.id === decision.target);
        return {
          id: decision.id,
          label: family?.label ?? decision.target,
          count: Number(family?.retained ?? decision.count),
          reason: decision.reason,
          decidedAt: decision.decidedAt,
          reviewBy: decision.reviewBy
        };
      }
      return {
        id: decision.id,
        label: (decision.scope === 'rule' ? '规则 ' : '位置 ') + decision.target,
        count: decision.count,
        reason: decision.reason,
        decidedAt: decision.decidedAt,
        reviewBy: decision.reviewBy
      };
    });
    return rows.filter((row) => row.count > 0);
  }

  /**
   * 决策文件比账本新时重算一本账：只写 ledger.json，不碰报告、不消耗授权。
   * 面板因此能在“撤销保留”后立刻说清新账，而不是等 AI 再跑一次 finalize。
   */
  private refreshLedger(root: string): void {
    try {
      const dir = path.join(root, '.quality-center');
      const ledgerFile = path.join(dir, 'ledger.json');
      const issuesFile = path.join(dir, 'issues.json');
      const inputs = [issuesFile, path.join(dir, 'retention-decisions.json'), path.join(dir, 'rule-family-decisions.json')];
      const mtimeOf = (file: string): number => {
        try {
          return fs.statSync(file).mtimeMs;
        } catch {
          return 0;
        }
      };
      const ledgerMs = mtimeOf(ledgerFile);
      const newestInput = inputs.reduce((max, file) => Math.max(max, mtimeOf(file)), 0);
      if (ledgerMs && ledgerMs >= newestInput) {
        return;
      }
      const raw = JSON.parse(fs.readFileSync(issuesFile, 'utf8')) as { issues?: unknown[] };
      if (!Array.isArray(raw.issues)) {
        return;
      }
      let accepted: string[] = [];
      let hasAuthorization = false;
      try {
        const authRaw = JSON.parse(fs.readFileSync(path.join(dir, 'authorization.json'), 'utf8')) as {
          static?: { families?: { accepted?: string[] } };
        };
        accepted = authRaw.static?.families?.accepted ?? [];
        hasAuthorization = true;
      } catch {
        hasAuthorization = false;
      }
      const ledger = buildLedger({
        issues: raw.issues as Issue[],
        familyDecisions: readRuleFamilyDecisions(root),
        retention: readRetentionDecisions(root),
        authorizedFamilies: accepted,
        hasAuthorization
      });
      writeLedger(root, ledger);
    } catch {
      // 刷新账本失败不影响面板展示：下一次 finalize 会重写
    }
  }

  private async handleGatePageMessage(message: {
    type?: string;
    answers?: Record<string, { optionId?: string; note?: string }>;
    copy?: boolean;
    id?: string;
  }): Promise<void> {
    if (message.type === 'closeGate') {
      this.gatePanel?.dispose();
      return;
    }
    if (message.type === 'openDecisions') {
      // 补齐签字信息只能在决策页做：本页只负责说清“缺什么”，不重复一遍表单
      await this.showDecisionsPage();
      return;
    }
    if (message.type === 'retainRevoke') {
      const root = this.runner.root();
      if (!root) return;
      const result = revokeRetentionDecision(root, {
        id: String(message.id ?? ''),
        decidedBy: os.userInfo().username || 'panel'
      });
      if (!result.ok) {
        void this.gatePanel?.webview.postMessage({
          type: 'gatePageErrors',
          errors: [String(result.error ?? '撤销失败')]
        });
        return;
      }
      this.log(`已撤销保留决定：${String(message.id ?? '')}`);
      this.refreshLedger(root);
      void vscode.window.showInformationMessage(
        '已撤销这项保留：下一轮质量中心会把它重新算作可执行或待人工，报告数字要等下一次收尾刷新。'
      );
      this.renderGatePage(root);
      this.push();
      return;
    }
    if (message.type !== 'gatePageSave') return;
    const root = this.runner.root();
    if (!root) return;
    if (this.runLocked()) {
      void this.gatePanel?.webview.postMessage({
        type: 'gatePageErrors',
        errors: ['Trae AI 正在执行质量任务：等它结束或接管后再作答。']
      });
      return;
    }
    const entries = Object.entries(message.answers || {});
    if (!entries.length) {
      void this.gatePanel?.webview.postMessage({
        type: 'gatePageErrors',
        errors: ['一个问题都没选：至少选一项（或写一句备注）再保存。']
      });
      return;
    }
    try {
      entries.forEach(([askId, answer]) =>
        writeGateAnswer(root, askId, String(answer.optionId ?? ''), answer.note ? String(answer.note) : undefined)
      );
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      this.log(`保存需要你决定页失败：${detail}`);
      void this.gatePanel?.webview.postMessage({ type: 'gatePageErrors', errors: [`保存失败：${detail}`] });
      return;
    }
    this.log(`需要你决定页保存：${entries.map(([id, answer]) => `${id}=${answer.optionId ?? ''}`).join(', ')}`);
    if (message.copy) {
      await this.copyGateAnswers();
    } else {
      void vscode.window.showInformationMessage(
        `已保存 ${entries.length} 项选择（.quality-center/gate-answers.json），AI 下一轮会按它执行。`
      );
    }
    this.push();
    // 重渲染让卡片显示「已定案」；页面顶部说明与构成保持同一份数据
    this.renderGatePage(root);
  }

  /**
   * 「复制给 AI 继续」：面板只负责收集事实，正文由 `flowPrompt.ts` 的纯函数拼，
   * 这样文案可以直接打印核对，不会出现“面板上这么说、发给 AI 那么说”。
   */
  private async copyFlowPrompt(): Promise<void> {
    const root = this.runner.root();
    if (!root) {
      void vscode.window.showInformationMessage('还没有打开项目。');
      return;
    }
    const run = runSnapshot(root);
    const final = readFinalSummary(root, run);
    const asks = computeGateAsks(final, undefined, describeAuthorization(root), root);
    const answers = pruneAnswers(asks, readGateAnswers(root));
    const stamps = (iso?: string): string => {
      if (!iso) {
        return '';
      }
      const at = new Date(iso);
      if (isNaN(at.getTime())) {
        return '';
      }
      // 只写 MM-DD HH:mm：`12/07` 容易被读成 7 月 12 日，而且这里只需要“哪一刻定的”
      const pad = (value: number): string => String(value).padStart(2, '0');
      return `${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())}`;
    };
    const answered = asks
      .filter((ask) => answers[ask.id])
      .map((ask) => {
        const answer = answers[ask.id];
        const option = ask.options.find((item) => item.id === answer.optionId);
        return {
          title: ask.title,
          // 只写了备注的项别显示成“只写了备注”这种半句话：直接把备注内容当答案
          label: option ? option.label : `备注：${answer.note?.trim() || '（空）'}`,
          ...(option && answer.note ? { note: answer.note } : {}),
          ...(stamps(answer.at) ? { at: stamps(answer.at) } : {})
        };
      });
    const decisions = markDeliveredDecisions(root, readRiskDecisions(root, run?.runId));
    const decided = Object.entries(decisions)
      .filter(([, item]) => item.confirmed && item.option && !item.delivered)
      .map(([riskId, item]) => ({
        riskId,
        text: `${item.custom ? '其他' : `方案 ${item.option}`} —— ${item.text ?? ''}`
      }));
    const deliveredCount = Object.values(decisions).filter((item) => item.confirmed && item.delivered).length;
    const pending = (final?.risks ?? [])
      .filter(
        (risk) =>
          risk.acceptance?.status !== 'accepted' &&
          !(decisions[risk.riskId]?.confirmed && decisions[risk.riskId]?.delivered)
      )
      .map((risk) => ({ riskId: risk.riskId, level: risk.level, title: risk.title }));
    const acceptedRisks = (final?.risks ?? []).filter((risk) => risk.acceptance?.status === 'accepted').length;
    // 已决定保留的族：不抄给 AI，它下一轮又会把这几千项当“可执行未处理”
    const retained = (final?.completionItems ?? [])
      .filter((item) => item.status === 'retained' || item.kind === 'retained')
      .map((item) => ({
        id: item.id,
        count: Number(item.count ?? 0),
        reason: String(item.reason ?? '').replace(/^已决定(不修|保留)：/, ''),
        at: (String(item.reason ?? '').match(/（(\d{4}-\d{2}-\d{2}) 由/) ?? [])[1]
      }))
      .filter((item) => item.count > 0);
    let dependencyManagementAllowed = false;
    try {
      dependencyManagementAllowed = Boolean(loadPolicy(root).policy.allowDependencyManagement);
    } catch {
      dependencyManagementAllowed = false;
    }
    const lines = buildFlowPrompt({
      project: path.basename(root),
      projectPath: root,
      run: run ? { phase: run.phase, status: run.status, lastTool: run.lastTool } : null,
      blockers: final?.readiness?.blockers ?? [],
      conditions: final?.readiness?.conditions ?? [],
      acceptedRisks,
      answers: answered,
      authLines: authorizationBriefLines(root, final?.completionItems, { dependencyManagementAllowed }),
      decided,
      deliveredCount,
      retained,
      pending
    });
    await vscode.env.clipboard.writeText(lines.join('\n'));
    void vscode.window.showInformationMessage('已复制到剪贴板，贴到 AI 窗口即可继续这一轮。');
  }

  /**
   * 交给 AI 做决策辅助：只让它把选项、代价和推荐摆出来，等用户在聊天里拍板。
   * 不允许 AI 自行接受风险或放行门禁，避免把“帮我判断”变成“替我签字”。
   */
  private async askAiDecisions(): Promise<void> {
    const root = this.runner.root();
    if (!root) {
      void vscode.window.showInformationMessage('还没有打开项目。');
      return;
    }
    const run = runSnapshot(root);
    const final = readFinalSummary(root, run);
    const lines: string[] = [
      `质量中心（${path.basename(root)}）这一轮需要我拍板，但我不想逐张判断。请只做分析，不要修改任何文件、不要调用会写盘的 MCP 工具。`
    ];
    if (run) {
      lines.push(`当前阶段：${run.phase}；运行状态：${run.status}。`);
    }
    const blockers = final?.readiness?.blockers ?? [];
    if (blockers.length) {
      lines.push('', `收尾阻断（${blockers.length} 项）：`);
      blockers.forEach((item, i) => lines.push(`${i + 1}. ${item}`));
    }
    const decisions = markDeliveredDecisions(root, readRiskDecisions(root, run?.runId));
    const pending = (final?.risks ?? []).filter(
      (risk) =>
        risk.acceptance?.status !== 'accepted' &&
        !(decisions[risk.riskId]?.confirmed && decisions[risk.riskId]?.delivered)
    );
    const decidedTags = Object.entries(decisions).filter(
      ([, item]) => item.confirmed && item.option && !item.delivered
    );
    const deliveredTags = Object.entries(decisions).filter(
      ([, item]) => item.confirmed && item.delivered
    );
    if (decidedTags.length) {
      lines.push('', `这几张我已经选定方案，不要再改推荐：`);
      decidedTags.forEach(([riskId, item]) => lines.push(`- ${riskId}：方案 ${item.option}`));
    }
    if (deliveredTags.length) {
      lines.push('', `另有 ${deliveredTags.length} 张已经交付执行，不需要重新列方案：`);
      deliveredTags.forEach(([riskId]) => lines.push(`- ${riskId}`));
    }
    if (pending.length) {
      lines.push('', `待接受风险卡（${pending.length} 张）：`);
      pending.forEach((risk) =>
        lines.push(`- ${risk.riskId}（${risk.level}）：${risk.title}；失败表现：${risk.failureMode ?? '未记录'}`)
      );
    }
    lines.push(
      '',
      '请先调用 quality_next 取最新状态。然后对每一项给出：2–3 个可选方案（接受风险 / 驳回并修复 / 延后），每个方案的代价、前提和风险；标明你推荐哪个以及理由。',
      '用编号列表输出，最后只问我“选哪几项”，等我回复编号后再继续。严禁自行接受风险、放行门禁或跳过 verify；也不要直接开跑大扫描。'
    );
    await vscode.env.clipboard.writeText(lines.join('\n'));
    void vscode.window.showInformationMessage('已复制：贴给 AI，它会列方案让你选，不会替你放行。');
  }

  /** 在编辑器里开一页“待决策”：侧栏太窄时，把阻断和风险卡的全部字段摊开看 */
  private async showDecisionsPage(): Promise<void> {
    this.log('收到打开决策页请求');
    try {
      await this.renderDecisionsPage();
      this.log('决策页已渲染');
    } catch (error) {
      this.log(`打开决策页失败：${error instanceof Error ? error.message : String(error)}`);
      void vscode.window.showErrorMessage(
        `打开决策页失败：${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  private async renderDecisionsPage(): Promise<void> {
    const root = this.runner.root();
    if (!root) {
      void vscode.window.showInformationMessage('还没有打开项目。');
      return;
    }
    const run = runSnapshot(root);
    const final = applyAcceptedRisks(root, readFinalSummary(root, run));
    let planNotice: { state?: string; planId?: string } | undefined;
    try {
      const next = buildNextAction(root, { writeHandoff: false });
      if ((next.state === 'stale' || next.state === 'drift') && next.plan) {
        planNotice = { state: next.state, planId: next.plan.planId };
      }
    } catch {
      planNotice = undefined;
    }
    if (!this.decisionsPanel) {
      this.decisionsPanel = vscode.window.createWebviewPanel(
        'qualityCenterDecisions',
        '质量中心 · 待决策',
        vscode.ViewColumn.One,
        { enableScripts: true, retainContextWhenHidden: true }
      );
      this.decisionsPanel.onDidDispose(() => {
        this.decisionsPanel = undefined;
      });
      this.decisionsPanel.webview.onDidReceiveMessage(
        (message: {
          type?: string;
          riskId?: string;
          mitigation?: string;
          expiresAt?: string;
          option?: string;
          optionText?: string;
          text?: string;
          custom?: boolean;
          acceptResidual?: boolean;
        }) => {
          void this.handleDecisionsPageMessage(message);
        }
      );
    }
    this.decisionsPanel.title = `质量中心 · 待决策（${path.basename(root)}）`;
    this.decisionsPanel.webview.html = getDecisionsHtml({
      project: path.basename(root),
      nonce: createNonce(),
      cspSource: this.decisionsPanel.webview.cspSource,
      signer: os.userInfo().username || 'panel',
      decisions: markDeliveredDecisions(root, readRiskDecisions(root, run?.runId)),
      run: run
        ? {
            runId: run.runId,
            phase: run.phase,
            status: run.status,
            lastTool: run.lastTool
          }
        : undefined,
      final,
      next: { blockers: final?.readiness?.blockers },
      plan: planNotice
    });
    this.decisionsPanel.reveal(vscode.ViewColumn.One, false);
  }

  private async handleDecisionsPageMessage(message: {
    type?: string;
    riskId?: string;
    mitigation?: string;
    expiresAt?: string;
    option?: string;
    optionText?: string;
    text?: string;
    custom?: boolean;
    acceptResidual?: boolean;
  }): Promise<void> {
    switch (message.type) {
      case 'closeDecisions':
        this.decisionsPanel?.dispose();
        break;
      case 'refreshDecisions':
        await this.showDecisionsPage();
        break;
      case 'copyAllDecisions':
        await this.copyAllDecisions();
        break;
      case 'copyFlowPrompt':
        await this.copyFlowPrompt();
        break;
      case 'askAiDecisions':
        await this.askAiDecisions();
        break;
      case 'confirmRiskDecision':
        if (message.riskId && message.option) {
          this.confirmRiskDecision(
            message.riskId,
            message.option,
            message.text || message.optionText || '',
            message.custom,
            message.acceptResidual
          );
        }
        break;
      case 'acceptRisk':
        if (message.riskId) {
          this.acceptRisk(
            message.riskId,
            message.mitigation,
            message.expiresAt,
            message.option,
            message.optionText
          );
          await this.showDecisionsPage();
        }
        break;
    }
  }

  /** 按范围复制给 AI：全面 / 只升级 / 收敛 / 代码 / 密钥 / 静态；scopes 支持多选组合 */
  private async copyScopePrompt(
    rawScope: unknown,
    rawScopes?: unknown,
    rawMinSeverity?: unknown,
    rawMode?: unknown
  ): Promise<void> {
    const root = this.runner.root();
    if (!root) {
      void vscode.window.showInformationMessage('还没有打开项目。');
      return;
    }
    const validScopes: AgentScope[] = ['all', 'upgrade', 'consolidation', 'code', 'secrets', 'static'];
    const picked = (Array.isArray(rawScopes) ? rawScopes : [])
      .filter((item): item is AgentScope => validScopes.includes(item as AgentScope));
    const single = validScopes.includes(rawScope as AgentScope) ? (rawScope as AgentScope) : 'all';
    let scopes: AgentScope[] = picked.length ? picked : [single];
    const allScopes: AgentScope[] = ['upgrade', 'consolidation', 'code', 'secrets', 'static'];
    if (scopes.includes('all') || allScopes.every((scope) => scopes.includes(scope))) {
      scopes = ['all'];
    }
    // AI 处理会消费当前升级计划：计划过期/偏离时不能直接交给 AI。
    // 唯一例外是只读的“AI 分析后再决定”，它不写计划、不改 pom。
    if (scopes.includes('all') || scopes.includes('upgrade')) {
      let check: ReturnType<typeof checkUpgradePlan> | undefined;
      try {
        check = checkUpgradePlan(root);
      } catch {
        check = undefined;
      }
      if (check?.state === 'stale') {
        void vscode.window.showWarningMessage(
          '当前升级计划已过期，不能直接交给 AI 处理；请先点「升级计划」或「重新生成」，或用「AI 分析后再决定」先判断方案。'
        );
        return;
      }
      if (check?.state === 'drift') {
        void vscode.window.showWarningMessage(
          '当前升级计划与 pom 已偏离，不能直接交给 AI 处理；请先重新生成计划或回滚，再复制指令。'
        );
        return;
      }
    }
    const severityValues: Severity[] = ['critical', 'high', 'medium', 'low', 'info'];
    const minSeverity: Severity = severityValues.includes(rawMinSeverity as Severity)
      ? rawMinSeverity as Severity
      : 'info';
    const modes = ['safe', 'consult', 'deep'] as const;
    const repairMode = modes.includes(rawMode as (typeof modes)[number])
      ? (rawMode as (typeof modes)[number])
      : 'consult';
    const modeLabel: Record<(typeof modes)[number], string> = {
      safe: '只做可逆小改',
      consult: '语义改动先确认',
      deep: '含跨版本/架构方案，逐组确认'
    };
    const label: Record<AgentScope, string> = {
      all: '全面修复',
      upgrade: '仅升级依赖',
      consolidation: '依赖收敛',
      code: '代码质量',
      secrets: '硬编码密钥',
      static: '静态缺陷'
    };
    const severityLabel: Record<Severity, string> = {
      critical: '严重',
      high: '高危',
      medium: '中危',
      low: '低危',
      info: '全部'
    };
    const final = readFinalSummary(root);
    const previousLines: string[] = [];
    if (final) {
      previousLines.push(
        `- 上一轮收尾：${final.baselineTotal} → ${final.currentTotal} 项（` +
        `${final.totalChange >= 0 ? '+' : ''}${final.totalChange}；消失 ${final.removed} / 新增 ${final.added}）` +
        `${final.stale ? '（历史结果，不代表当前计划）' : ''}`
      );
      if (final.planSkipped?.length) {
        previousLines.push(`- 上一轮待授权间接依赖 ${final.planSkipped.length} 项：`);
        final.planSkipped.slice(0, 8).forEach((item) => {
          previousLines.push(
            `  · ${item.packageName} ${item.installedVersion ?? '?'} → ${item.fixedVersion ?? '?'}` +
            `${item.cveCount ? `（${item.cveCount} CVE）` : ''}`
          );
        });
      }
      if (final.planCrossLine?.length) {
        previousLines.push(`- 上一轮跨大版本待确认 ${final.planCrossLine.length} 项：`);
        final.planCrossLine.slice(0, 8).forEach((item) => {
          previousLines.push(`  · ${item.packageName} ${item.from ?? '?'} → ${item.to}`);
        });
      }
    }
    const previousBlock = previousLines.length
      ? `\n上一轮扫描留给用户确认的问题（历史参考，不要自行扩大授权）：\n${previousLines.join('\n')}\n`
      : '';
    const modeRule: Record<(typeof modes)[number], string> = {
      safe: '只自动写确定性/可逆小改；语义重构、依赖收敛、静态人工项只报告，不主动改。',
      consult: '允许 AI 提出语义重构、依赖收敛、静态人工项的改法；每项先给 diff/风险/回滚，用户确认后才执行。',
      deep: '允许 AI 把跨大版本、架构调整纳入方案；先给计划、兼容性、回滚路径，用户逐组确认后才执行。'
    };
    const confirmBlock = [
      '',
      '需确认项的交互规则：',
      '- 依赖收敛、跨大版本、静态人工项不要只报告或直接跳过；先给「文件/依赖 + 拟改方案或 diff + 风险 + 回滚」，逐条或分批向用户确认。',
      '- 这些项必须分两阶段：第一阶段只输出确认清单，然后停下来等用户回答；不得在同一轮直接调用 quality_* 写盘。',
      '- 用户明确回复「确认 / 继续」后，才立即继续调用 quality_* 执行；不要要求用户重新复制指令或重新选择范围。',
      '- 依赖项确认清单必须多一列「引入路径 + 代码是否仍使用 + 动作」：动作只能是升级 / 锁定 / 排除 / 移除 / 迁移，不能默认全部升级。',
      '- 安全设计、权限模型、数据迁移、外部副作用只报告或只给方案；密钥只报位置，不读原值。',
      `- 当前修复策略：${modeLabel[repairMode]}。${modeRule[repairMode]}`,
      '- git 只能回滚代码，不能回滚已经发生的运行时故障、数据写入、缓存格式变化或外部调用；所以“语义不可逆”项必须先确认，不能拿 git 当免责理由。'
    ].join('\n');
    await vscode.env.clipboard.writeText(
      buildAgentPrompt(root, { mode: 'autopilot', scopes, minSeverity, repairMode }) +
      previousBlock + confirmBlock
    );
    const labelText = scopes.map((scope) => label[scope]).join(' + ');
    const severityText = minSeverity === 'info' ? '全部严重度' : `${severityLabel[minSeverity]}及以上`;
    void vscode.window.showInformationMessage(
      `已复制「${labelText} · ${severityText} · ${modeLabel[repairMode]}」指令：AI 只改所选范围和严重度，非可逆项先确认。`
    );
  }

  /** 失败时要打开真正的构建日志文件，而不是插件输出通道 */
  private async openBuildLog(): Promise<void> {
    const root = this.runner.root();
    if (!root) {
      return;
    }
    const explanation = explainBuildFailure(root);
    if (!explanation.logFile) {
      this.output?.show(true);
      return;
    }
    const file = path.resolve(root, explanation.logFile);
    try {
      const document = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
      await vscode.window.showTextDocument(document, { preview: false });
    } catch {
      this.output?.show(true);
    }
  }

  /** 打开/生成一页交接：新会话、新 Agent 或人接手时先看它 */
  private async openHandoffFile(): Promise<void> {
    this.log('向导：收到「打开交接」');
    const root = this.runner.root();
    if (!root) {
      return;
    }
    try {
      const next = buildNextAction(root, { writeHandoff: true });
      if (!next.handoffFile) {
        return;
      }
      const file = path.resolve(root, next.handoffFile);
      const document = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
      await vscode.window.showTextDocument(document, { preview: false });
    } catch (error) {
      void vscode.window.showErrorMessage(
        `打开交接文件失败：${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  /**
   * 依赖树 + BOM 索引，用于判断版本来源与联动关系。
   * 按 pom 内容哈希缓存，避免每次打开预览都重新跑 Maven。
   */
  private depContextCache?: { key: string; context: UpgradeContext };

  /** 解析依赖树并生成升级方案；进度条按「解析依赖树 → 对齐 BOM 版本」展示两只猫 */
  private async buildUpgradePlan(root: string): Promise<ReturnType<typeof planUpgrades>> {
    this.beginDeepFix('解析依赖树', 2);
    try {
      const context = await this.loadUpgradeContext(root);
      this.setDeepFixStage('对齐 BOM 版本');
      return planUpgrades(root, this.runner.result?.issues ?? [], context);
    } finally {
      this.deepFixState = null;
      this.push();
    }
  }

  private async loadUpgradeContext(root: string): Promise<UpgradeContext> {
    const pomFile = path.join(root, 'pom.xml');
    let pom = '';
    try {
      pom = fs.readFileSync(pomFile, 'utf8');
    } catch {
      return {};
    }
    const key = createHash('sha1').update(pom).digest('hex');
    if (this.depContextCache?.key === key) {
      return this.depContextCache.context;
    }

    // 框架目标走统一的策略文件（.quality-center/upgrade-policy.json + Java 版本推导），
    // 面板与 CLI/MCP 必须同一个口径，否则面板会把 spring-* 逐个推到 7.x。
    const loaded = loadPolicy(root, pom);
    const context: UpgradeContext = {
      frameworkTarget: loaded.frameworkTarget,
      currentJavaVersion: loaded.javaVersion,
      targetJavaVersion: loaded.targetJavaVersion,
      allowDependencyManagement: loaded.policy.allowDependencyManagement,
      dependencyManagementAllowlist: loaded.policy.dependencyManagementAllowlist
    };
    if (loaded.frameworkTarget) {
      this.log(`框架目标版本 ${loaded.frameworkTarget}（${loaded.sources[0] ?? '策略推导'}）`);
    }
    try {
      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: '质量中心：解析依赖树与 BOM 版本…',
          cancellable: false
        },
        async (progress) => {
          progress.report({ message: 'mvn dependency:tree' });
          const outDir = path.join(os.tmpdir(), 'quality-center');
          fs.mkdirSync(outDir, { recursive: true });
          const outFile = path.join(outDir, `dependency-tree-${key.slice(0, 8)}.txt`);
          fs.rmSync(outFile, { force: true });
          const outcome = await run(
            'mvn',
            ['-B', '-q', ...mavenMirrorArgs(), 'dependency:tree', '-Dverbose', `-DoutputFile=${outFile}`],
            root,
            10 * 60_000
          );
          const text = fs.existsSync(outFile)
            ? fs.readFileSync(outFile, 'utf8')
            : `${outcome.stdout}\n${outcome.stderr}`;
          if (outcome.code !== 0 && !text.trim()) {
            this.log('解析依赖树失败，升级预览将只依据扫描结果');
          }
          context.nodes = parseDependencyTree(text);

          progress.report({ message: '读取 BOM 管理版本' });
          const repo = await localRepository(root);
          context.managed = await indexBomManagement(parseBomRefs(pom), repo);
          this.log(
            `依赖树 ${context.nodes.size} 个组件；BOM 索引 ${context.managed.size} 个受管版本`
          );
        }
      );
    } catch (error) {
      this.log(`解析依赖信息失败：${error instanceof Error ? error.message : String(error)}`);
    }
    this.depContextCache = { key, context };
    return context;
  }

  /** 项目画像（Java / Spring Boot / JUnit），按 pom 修改时间缓存，避免每次 push 都重新解析 */
  private profileCache?: { key: string; profile: ProjectProfile };

  private projectProfile(root: string): ProjectProfile {
    try {
      const stat = fs.statSync(path.join(root, 'pom.xml'));
      const key = `${stat.mtimeMs}:${stat.size}`;
      if (this.profileCache?.key === key) {
        return this.profileCache.profile;
      }
      const profile = detectProjectProfile(root);
      this.profileCache = { key, profile };
      return profile;
    } catch {
      return {};
    }
  }

  /** discover 结果与项目无关，缓存一次即可 */
  private discoverCache?: RecipeDefinition[];
  private discoverInFlight?: Promise<RecipeDefinition[]>;

  /** 通过 rewrite:discover 列出类路径上的全部配方，作为精选清单之外的扩展 */
  private async discoverRecipes(root: string): Promise<RecipeDefinition[]> {
    if (this.discoverCache) {
      return this.discoverCache;
    }
    if (this.discoverInFlight) {
      return this.discoverInFlight;
    }
    this.discoverInFlight = (async () => {
      const outcome = await run(
        'mvn',
        [
          '-B',
          ...mavenMirrorArgs(),
          '-Dfile.encoding=UTF-8',
          '-Ddetail=true',
          `-Drewrite.recipeArtifactCoordinates=${DEFAULT_RECIPE_ARTIFACTS.join(',')}`,
          `org.openrewrite.maven:rewrite-maven-plugin:${RECIPE_PLUGIN_VERSION}:discover`
        ],
        root,
        5 * 60_000
      );
      const items = parseDiscoverOutput(`${outcome.stdout}\n${outcome.stderr}`);
      if (outcome.code !== 0 && items.length === 0) {
        throw new Error('rewrite:discover 执行失败');
      }
      const recipes = classifyDiscoveredRecipes(items);
      this.discoverCache = recipes;
      this.log(`discover 发现 ${items.length} 个配方，新增 ${recipes.length} 个可选配方（含官方描述）`);
      return recipes;
    })();
    try {
      return await this.discoverInFlight;
    } finally {
      this.discoverInFlight = undefined;
    }
  }

  /** 开启「显示全部配方」时，后台加载一次 discover 结果并刷新面板 */
  private maybeDiscover(): void {
    const root = this.runner.root();
    const config = vscode.workspace.getConfiguration('qualityCenter');
    if (!root || !config.get<boolean>('openRewrite.showAllRecipes', false) || this.discoverCache) {
      return;
    }
    void this.discoverRecipes(root).then(
      () => this.push(),
      (error) => this.log(`加载全部配方失败：${error instanceof Error ? error.message : String(error)}`)
    );
  }

  /** 面板内设置：写入工作区配置后立即重新扫描 */
  private async saveScanSettings(options?: ScanSettingsInput): Promise<void> {
    if (!options) {
      return;
    }
    const config = vscode.workspace.getConfiguration('qualityCenter');
    const target = vscode.workspace.workspaceFolders?.length
      ? vscode.ConfigurationTarget.Workspace
      : vscode.ConfigurationTarget.Global;
    const updates: [string, boolean | undefined][] = [
      ['checkstyle.enabled', options.checkstyle],
      ['gitleaks.enabled', options.gitleaks],
      ['trivy.enabled', options.trivy],
      ['spotbugs.enabled', options.spotbugs],
      ['qcsec.enabled', options.qcsec],
      ['astgrep.enabled', options.astgrep],
      ['scanOnSave', options.scanOnSave]
    ];
    for (const [key, value] of updates) {
      if (typeof value === 'boolean') {
        await config.update(key, value, target);
      }
    }
    if (Array.isArray(options.recipes)) {
      await config.update('openRewrite.recipes', options.recipes, target);
    }
    if (typeof options.autoRecipes === 'boolean') {
      await config.update('openRewrite.autoRecipes', options.autoRecipes, target);
    }
    if (typeof options.showAllRecipes === 'boolean') {
      await config.update('openRewrite.showAllRecipes', options.showAllRecipes, target);
    }
    if (typeof options.rewriteScan === 'boolean') {
      await config.update('openRewrite.scanEnabled', options.rewriteScan, target);
    }
    // 配方变化后，预演缓存不再可信
    this.fixCache = undefined;
    this.log(
      `扫描设置已更新：${updates
        .filter(([, value]) => typeof value === 'boolean')
        .map(([key, value]) => `${key}=${value}`)
        .join(', ')}` +
        (Array.isArray(options.recipes)
          ? `；配方=${options.recipes.length} 个，自动低风险=${options.autoRecipes !== false}`
          : '')
    );
    this.push();
    this.maybeDiscover();
    void vscode.window.showInformationMessage('扫描设置已保存，下次扫描生效。');
  }

  /** 预演缓存键：HEAD + 工作区改动 + 配方配置，任一变化都会重新 dry-run */
  private async fixPreviewKey(
    root: string,
    statusText: string,
    recipes: string[],
    artifacts: string[],
    version: string
  ): Promise<string> {
    const [head, diff] = await Promise.all([
      run('git', ['rev-parse', 'HEAD'], root, 15_000),
      run('git', ['diff'], root, 30_000)
    ]);
    return createHash('sha1')
      .update(head.stdout.trim())
      .update(statusText)
      .update(diff.stdout)
      .update(recipes.join(','))
      .update(artifacts.join(','))
      .update(version)
      .digest('hex');
  }

  /** 在编辑器区域打开修复预览面板，返回用户勾选的文件；关闭面板视为取消 */
  private showFixPreview(
    patchFile: string | undefined,
    files: string[],
    info: {
      label?: string;
      project: string;
      recipes: string[];
      advice: string[];
      dirtyCount: number;
      selectable: boolean;
    }
  ): Promise<{ files: string[] } | null> {
    const panel = vscode.window.createWebviewPanel(
      'qualityCenter.deepFixPreview',
      '深度修复预览',
      vscode.ViewColumn.Active,
      { enableScripts: true, retainContextWhenHidden: true }
    );
    this.previewPanel = panel;
    panel.webview.html = buildDeepFixPreviewHtml(createNonce(), {
      ...info,
      patchFile,
      files
    });

    return new Promise((resolve) => {
      let settled = false;
      const finish = (value: { files: string[] } | null): void => {
        if (settled) {
          return;
        }
        settled = true;
        if (this.previewPanel === panel) {
          this.previewPanel = undefined;
        }
        resolve(value);
      };
      panel.onDidDispose(() => finish(null));
      panel.webview.onDidReceiveMessage((message: { type?: string; files?: string[] }) => {
        if (message.type === 'cancel') {
          finish(null);
          panel.dispose();
          return;
        }
        if (message.type !== 'apply') {
          return;
        }
        const picks = (message.files ?? []).filter((file) => files.includes(file));
        if (!picks.length) {
          return;
        }
        if (this.runner.isRunning) {
          void vscode.window.showInformationMessage('扫描进行中，请稍后再应用修复。');
          return;
        }
        finish({ files: picks });
        panel.dispose();
      });
    });
  }

  /** 把计划里的 skipped 补齐版本、CVE 与引入方，供升级预览页内联展示；不额外跑 Maven */
  private upgradeSkippedDetails(
    skipped: Array<{
      packageName: string;
      reason: string;
      installedVersion?: string;
      fixedVersion?: string;
      cveCount?: number;
      introducedBy?: string[];
    }>
  ): UpgradePreviewSkipped[] {
    const nodes = this.depContextCache?.context.nodes;
    return skipped.map((item) => {
      const matched = (this.runner.result?.issues ?? []).filter(
        (issue) => (issue.packageName ?? '') === item.packageName
      );
      return {
        packageName: item.packageName,
        reason: item.reason,
        installedVersion:
          item.installedVersion ?? matched.find((issue) => issue.installedVersion)?.installedVersion,
        fixedVersion: item.fixedVersion ?? matched.find((issue) => issue.fixedVersion)?.fixedVersion,
        cveCount: item.cveCount ?? (matched.length || undefined),
        introducedBy: item.introducedBy?.length ? item.introducedBy : nodes?.get(item.packageName)?.dependents
      };
    });
  }

  /** 依赖升级预览页：展示版本来源、冲突与 pom 改动，勾选后执行 */
  private showUpgradePreview(
    entries: UpgradePreviewEntry[],
    skipped: UpgradePreviewSkipped[],
    project: string
  ): Promise<{ packages: string[]; versions: Record<string, string>; authorize?: string[] } | null> {
    const panel = vscode.window.createWebviewPanel(
      'qualityCenter.upgradePreview',
      '依赖升级预览',
      vscode.ViewColumn.Active,
      { enableScripts: true, retainContextWhenHidden: true }
    );
    this.previewPanel = panel;
    panel.webview.html = buildUpgradePreviewHtml(createNonce(), {
      project: project || 'Maven 项目',
      entries,
      skipped
    });

    const known = new Set(entries.map((entry) => entry.packageName));
    const knownSkips = new Set(
      skipped
        .filter((item) => /dependencyManagement|策略未授权/.test(item.reason))
        .map((item) => item.packageName)
    );
    return new Promise((resolve) => {
      let settled = false;
      const finish = (
        value: { packages: string[]; versions: Record<string, string>; authorize?: string[] } | null
      ): void => {
        if (settled) {
          return;
        }
        settled = true;
        if (this.previewPanel === panel) {
          this.previewPanel = undefined;
        }
        resolve(value);
      };
      panel.onDidDispose(() => finish(null));
      panel.webview.onDidReceiveMessage(
        (message: { type?: string; packages?: string[]; versions?: Record<string, string> }) => {
          if (message.type === 'cancel' || message.type === 'back') {
            finish(null);
            panel.dispose();
            return;
          }
          if (message.type === 'authorizeSkips') {
            const picks = (message.packages ?? []).filter((name) => knownSkips.has(name));
            if (!picks.length) {
              return;
            }
            finish({ packages: [], versions: {}, authorize: picks });
            panel.dispose();
            return;
          }
          if (message.type === 'copyAgentPrompt') {
            const root = this.runner.root();
            if (root) {
              void vscode.env.clipboard.writeText(buildAgentPrompt(root));
              void vscode.window.showInformationMessage(
                '已复制给 AI：当前计划、分组顺序与硬性规则都在里面，粘贴到编辑器 AI 对话框即可继续。'
              );
            }
            return;
          }
          if (message.type !== 'apply') {
            return;
          }
          const picks = (message.packages ?? []).filter((name) => known.has(name));
          if (!picks.length) {
            return;
          }
          if (this.runner.isRunning) {
            void vscode.window.showInformationMessage('扫描进行中，请稍后再执行依赖升级。');
            return;
          }
          const versions: Record<string, string> = {};
          for (const name of picks) {
            const version = message.versions?.[name];
            if (version) {
              versions[name] = version;
            }
          }
          finish({ packages: picks, versions });
          panel.dispose();
        }
      );
    });
  }

  /** 说明并让用户按项授权：不直接改 pom，只写策略白名单后重新生成计划 */
  private async showSkippedExplanation(): Promise<void> {
    const root = this.runner.root();
    if (!root) {
      return;
    }
    if (this.runner.isRunning) {
      void vscode.window.showInformationMessage('扫描进行中，请稍后再查看未处理项。');
      return;
    }
    if (this.deepFixState) {
      void vscode.window.showInformationMessage('当前有修复任务在执行，请稍后再查看未处理项。');
      return;
    }
    if (this.previewPanel) {
      this.previewPanel.reveal();
      void vscode.window.showInformationMessage('已有预览窗口打开，请先应用或取消。');
      return;
    }
    const pomFile = path.join(root, 'pom.xml');
    const openPom = vscode.workspace.textDocuments.find(
      (document) => document.uri.fsPath.toLowerCase() === pomFile.toLowerCase()
    );
    if (openPom?.isDirty) {
      void vscode.window.showWarningMessage('pom.xml 有未保存的修改，请先保存后再查看依赖处理方式。');
      return;
    }
    const next = buildNextAction(root, { writeHandoff: false });
    const plan = next.plan;
    if (!plan || !plan.skipped?.length) {
      void vscode.window.showInformationMessage('当前计划没有未处理的依赖项。');
      return;
    }

    // 优先复用已解析的依赖树；没有再显示“引入方未解析”，不在这里额外跑 mvn 阻塞用户
    const nodes = this.depContextCache?.context.nodes;
    const items: SkippedPreviewItem[] = plan.skipped.map((item) => {
      const matched = (this.runner.result?.issues ?? []).filter(
        (issue) => (issue.packageName ?? '') === item.packageName
      );
      return {
        packageName: item.packageName,
        reason: item.reason,
        decision: item.decision,
        installedVersion:
          item.installedVersion ?? matched.find((issue) => issue.installedVersion)?.installedVersion,
        fixedVersion: item.fixedVersion ?? matched.find((issue) => issue.fixedVersion)?.fixedVersion,
        cveCount: item.cveCount ?? (matched.length || undefined),
        introducedBy: item.introducedBy?.length ? item.introducedBy : nodes?.get(item.packageName)?.dependents
      };
    });

    const picks = await this.showSkippedPreview(path.basename(root), plan.planId, plan.directCount ?? plan.total, items);
    if (!picks?.length) {
      return;
    }
    const confirmed = await vscode.window.showWarningMessage(
      `将把这 ${picks.length} 项加入按项白名单（dependencyManagementAllowlist），然后重新生成计划。\n\n只会改 .quality-center/upgrade-policy.json，不会直接改 pom.xml；之后仍会在预览页逐条确认 diff。`,
      { modal: true },
      '授权并重新生成'
    );
    if (confirmed !== '授权并重新生成') {
      return;
    }
    await this.authorizeManagePackages(root, picks);
  }

  private async authorizeManagePackages(root: string, packages: string[]): Promise<void> {
    const authorization = loadAuthorization(root);
    if (authorization.exists) {
      if (!isAuthorizationActive(authorization)) {
        void vscode.window.showErrorMessage(
          `授权文件存在但已失效（${authorization.status}），面板不能继续扩权；请先在“授权并开始”重新授权。`
        );
        return;
      }
      const notGranted = packages.filter((name) => !dependencyManagementGranted(authorization.value, name));
      if (notGranted.length) {
        void vscode.window.showErrorMessage(
          `这些包不在授权清单的 dependencyManagement 里，未修改策略：${notGranted.join(', ')}`
        );
        return;
      }
    }
    const policyFile = path.join(root, '.quality-center', 'upgrade-policy.json');
    let document: Record<string, unknown>;
    if (fs.existsSync(policyFile)) {
      try {
        document = JSON.parse(fs.readFileSync(policyFile, 'utf8')) as Record<string, unknown>;
      } catch {
        void vscode.window.showErrorMessage('upgrade-policy.json 不是合法 JSON，未修改策略。');
        return;
      }
    } else {
      document = defaultPolicyDocument(root) as unknown as Record<string, unknown>;
    }
    const existing = Array.isArray(document.dependencyManagementAllowlist)
      ? document.dependencyManagementAllowlist.filter((item): item is string => typeof item === 'string')
      : [];
    document.dependencyManagementAllowlist = Array.from(new Set([...existing, ...packages])).sort();
    fs.mkdirSync(path.dirname(policyFile), { recursive: true });
    fs.writeFileSync(policyFile, `${JSON.stringify(document, null, 2)}\n`, 'utf8');
    this.depContextCache = undefined;

    try {
      const created = createUpgradePlan(root, readIssues(root), { source: 'panel' });
      const plan = created.plan;
      this.log(
        `按项授权 ${packages.length} 项写 dependencyManagement：` +
          `${plan.candidates.length} 个候选，计划 ${plan.planId}`
      );
      this.push();
      void vscode.window.showInformationMessage(
        `已授权 ${packages.length} 项并重新生成计划 ${plan.planId}：` +
          `${plan.candidates.length} 个候选。仍不会直接改 pom，应用前会逐条展示 diff。`
      );
    } catch (error) {
      this.push();
      void vscode.window.showErrorMessage(
        `策略已写入，但重新生成计划失败：${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  private showSkippedPreview(
    project: string,
    planId: string,
    directCount: number,
    items: SkippedPreviewItem[]
  ): Promise<string[] | null> {
    const panel = vscode.window.createWebviewPanel(
      'qualityCenter.skippedPreview',
      '未自动升级的依赖',
      vscode.ViewColumn.Active,
      { enableScripts: true, retainContextWhenHidden: true }
    );
    this.previewPanel = panel;
    panel.webview.html = buildSkippedPreviewHtml(createNonce(), {
      project: project || 'Maven 项目',
      planId,
      directCount,
      items
    });
    const known = new Set(
      items
        .filter((item) => item.decision === 'policy-denied' || /dependencyManagement|策略未授权/.test(item.reason))
        .map((item) => item.packageName)
    );
    return new Promise((resolve) => {
      let settled = false;
      const finish = (value: string[] | null): void => {
        if (settled) {
          return;
        }
        settled = true;
        if (this.previewPanel === panel) {
          this.previewPanel = undefined;
        }
        resolve(value);
      };
      panel.onDidDispose(() => finish(null));
      panel.webview.onDidReceiveMessage((message: { type?: string; packages?: string[] }) => {
        if (message.type === 'cancel') {
          finish(null);
          panel.dispose();
          return;
        }
        if (message.type !== 'authorize') {
          return;
        }
        const picks = (message.packages ?? []).filter((name) => known.has(name));
        if (!picks.length) {
          return;
        }
        finish(picks);
        panel.dispose();
      });
    });
  }

  /** 自动修复预览页：列出逐行改动，勾选后只应用选中项 */
  private showAutoFixPreview(
    items: AutoFixPreviewItem[],
    project: string,
    skipped: number
  ): Promise<number[] | null> {
    const panel = vscode.window.createWebviewPanel(
      'qualityCenter.autoFixPreview',
      '自动修复预览',
      vscode.ViewColumn.Active,
      { enableScripts: true, retainContextWhenHidden: true }
    );
    this.previewPanel = panel;
    panel.webview.html = buildAutoFixPreviewHtml(createNonce(), { project, items, skipped });

    const known = new Set(items.map((item) => item.id));
    return new Promise((resolve) => {
      let settled = false;
      const finish = (value: number[] | null): void => {
        if (settled) {
          return;
        }
        settled = true;
        if (this.previewPanel === panel) {
          this.previewPanel = undefined;
        }
        resolve(value);
      };
      panel.onDidDispose(() => finish(null));
      panel.webview.onDidReceiveMessage((message: { type?: string; ids?: number[] }) => {
        if (message.type === 'cancel') {
          finish(null);
          panel.dispose();
          return;
        }
        if (message.type !== 'apply') {
          return;
        }
        const picks = (message.ids ?? []).map(Number).filter((id) => known.has(id));
        if (!picks.length) {
          return;
        }
        if (this.runner.isRunning) {
          void vscode.window.showInformationMessage('扫描进行中，请稍后再应用修复。');
          return;
        }
        finish(picks);
        panel.dispose();
      });
    });
  }

  /** 针对单条问题所属规则执行深度修复 */
  private async deepFixRule(id: number): Promise<void> {
    const issue = this.runner.result?.issues[id - 1];
    if (!issue) {
      return;
    }
    const mapping = RULE_RECIPE[issue.rule];
    if (!mapping) {
      void vscode.window.showInformationMessage(`规则 ${issue.rule} 暂未配置深度修复配方。`);
      return;
    }
    await this.deepFix({
      recipes: [mapping.recipe],
      artifacts: mapping.artifact ? [mapping.artifact] : [],
      label: mapping.label
    });
  }

  /** dry-run 预演，返回将改动的文件与补丁路径，不改动代码 */
  private async previewDeepFix(
    root: string,
    recipes: string[],
    artifacts: string[],
    version: string
  ): Promise<{ files: string[]; patchFile?: string } | null> {
    const startedAt = Date.now();
    const encoding = sourceEncoding(root);
    const args = [
      '-B',
      // dryRun 会 fork 到 process-test-classes；跳过测试编译与无关插件，多模块并行解析
      '-T', '1C',
      '-DskipTests',
      '-Dmaven.test.skip=true',
      '-Dcheckstyle.skip=true',
      '-Dspotbugs.skip=true',
      '-Djacoco.skip=true',
      '-Dmaven.javadoc.skip=true',
      ...mavenMirrorArgs(),
      `-Dproject.build.sourceEncoding=${encoding}`,
      `-Drewrite.activeRecipes=${recipes.join(',')}`
    ];
    if (artifacts.length > 0) {
      args.push(`-Drewrite.recipeArtifactCoordinates=${artifacts.join(',')}`);
    }
    args.push(`org.openrewrite.maven:rewrite-maven-plugin:${version}:dryRun`);

    const result = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: '质量中心：预演深度修复（不会改动代码）…',
        cancellable: false
      },
      () => run('mvn', args, root, 20 * 60_000, encodingEnv(encoding))
    );
    if (result.code !== 0) {
      const tail = (result.stderr || result.stdout)
        .split(/\r?\n/)
        .filter(Boolean)
        .slice(-6)
        .join('\n');
      this.log(`预演失败：\n${tail}`);
      return null;
    }

    const output = `${result.stdout}\n${result.stderr}`;
    const files = new Set<string>();
    output.split(/\r?\n/).forEach((line) => {
      const match = line.match(/These recipes would make changes to (.+):\s*$/i);
      if (match) {
        files.add(match[1].trim().split(path.sep).join('/'));
      }
    });

    const candidates: string[] = [];
    const patchLine = output.match(/Patch file available:\s*\r?\n\s*([^\r\n]+)/i);
    if (patchLine) {
      candidates.push(patchLine[1].replace(/^\[[A-Z]+\]\s*/, '').trim());
    }
    candidates.push(path.join(root, 'target', 'rewrite', 'rewrite.patch'));
    const patchFile = candidates.find((file) => {
      try {
        return fs.statSync(file).mtimeMs >= startedAt;
      } catch {
        return false;
      }
    });

    if (files.size === 0 && patchFile) {
      const patch = fs.readFileSync(patchFile, 'utf8');
      patch.split(/\r?\n/).forEach((line) => {
        const match = line.match(/^\+\+\+ b\/(.+)$/);
        if (match) {
          files.add(match[1]);
        }
      });
    }
    this.log(`预演结果：${files.size} 个文件，补丁 ${patchFile ?? '未生成'}`);
    return { files: Array.from(files).sort(), patchFile };
  }

  private async copySuggestion(id: number): Promise<void> {
    const suggestion = this.runner.result?.suggestions[id - 1];
    if (!suggestion) {
      return;
    }
    const text = [
      `### 修复建议：${suggestion.title}`,
      `- 可覆盖问题数：${suggestion.impact}`,
      `- 类别：${suggestion.category}`,
      `- 说明：${suggestion.detail}`
    ].join('\n');
    await vscode.env.clipboard.writeText(text);
    void vscode.window.showInformationMessage('已复制修复建议，可直接粘贴给 AI。');
  }

  async fixAll(): Promise<void> {
    const issues = this.runner.result?.issues ?? [];
    const candidates: Array<{ issue: Issue; id: number }> = [];
    issues.forEach((issue, index) => {
      if (isFixable(issue)) {
        candidates.push({ issue, id: index + 1 });
      }
    });
    if (candidates.length === 0) {
      void vscode.window.showInformationMessage('当前没有可自动修复的问题。');
      return;
    }
    if (this.previewPanel) {
      this.previewPanel.reveal();
      void vscode.window.showInformationMessage('已有预览窗口打开，请先应用或取消。');
      return;
    }

    const root = this.runner.root() ?? '';
    const fileCache = new Map<string, string[]>();
    const seen = new Set<string>();
    const items: AutoFixPreviewItem[] = [];
    let skipped = 0;

    for (const { issue, id } of candidates) {
      const file = issue.file!;
      const line = issue.line!;
      if (!fileCache.has(file)) {
        try {
          fileCache.set(file, fs.readFileSync(file, 'utf8').split(/\r?\n/));
        } catch {
          fileCache.set(file, []);
        }
      }
      const lines = fileCache.get(file)!;
      const text = lines[line - 1];
      const key = `${file}:${line}`;
      if (text === undefined || seen.has(key)) {
        skipped += 1;
        continue;
      }
      const plan = planLineFix(issue.rule ?? '', text);
      if (!plan) {
        skipped += 1;
        continue;
      }
      seen.add(key);
      const rule = issue.rule ?? '';
      items.push({
        id,
        file: root ? path.relative(root, file).split(path.sep).join('/') : file,
        line,
        rule,
        ruleLabel: FIXABLE_RULE_LABELS[rule] ?? rule,
        oldText: text,
        newText: plan.type === 'delete' ? '' : plan.text,
        deleted: plan.type === 'delete'
      });
    }

    if (items.length === 0) {
      void vscode.window.showInformationMessage('没有可预览的自动修复项，请先重新扫描。');
      return;
    }
    items.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);

    const ids = await this.showAutoFixPreview(items, path.basename(root) || 'Maven 项目', skipped);
    if (!ids) {
      this.log('用户取消了自动修复预览');
      return;
    }
    const selected = candidates.filter((item) => ids.includes(item.id)).map((item) => item.issue);
    this.log(`自动修复：应用选中的 ${selected.length} 项（预览共 ${items.length} 项）`);
    await this.applyFixes(selected);
  }

  async fixIssue(id: number): Promise<void> {
    const issue = this.runner.result?.issues[id - 1];
    if (!issue || !isFixable(issue)) {
      return;
    }
    await this.applyFixes([issue]);
  }

  private async applyFixes(targets: Issue[]): Promise<void> {
    const outcome = await applyAutoFixes(targets);
    await this.scanAndPush();
    void vscode.window.showInformationMessage(
      `已修复 ${outcome.applied} 项，跳过 ${outcome.skipped} 项。`
    );
  }

  private releaseWaiverInput(message: {
    index?: number;
    waiver?: ReleaseWaiver;
  }): ReleaseWaiverDraftInput | undefined {
    if (!message.waiver || typeof message.waiver !== 'object') {
      return undefined;
    }
    return {
      ...(typeof message.index === 'number' ? { index: message.index } : {}),
      waiver: message.waiver
    };
  }

  private reply(payload: Record<string, unknown>): void {
    if (this.view) {
      void this.view.webview.postMessage(payload);
    }
  }

  push(override?: { scanning: boolean }): void {
    // 侧栏数据出错时也不能把面板打空：记一条日志，界面维持上一次的样子
    try {
      this.pushNow(override);
    } catch (error) {
      const detail = error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : String(error);
      this.log(`面板数据刷新失败：${detail}`);
    }
  }

  private pushNow(override?: { scanning: boolean }): void {
    if (!this.view) {
      return;
    }
    const result = this.runner.result;
    const root = this.runner.root() ?? '';
    if (root) {
      this.ensureWatchers(root);
      this.refreshLedger(root);
    }
    const config = vscode.workspace.getConfiguration('qualityCenter');
    const toSnapshot = (issue: Issue, index: number): SnapshotIssue => {
      const relative = issue.file ? path.relative(root, issue.file) : '';
      return {
        id: index + 1,
        source: issue.source,
        severity: issue.severity,
        file: relative.split(path.sep).join('/'),
        abs: issue.file ?? '',
        line: issue.line ?? 0,
        rule: issue.rule,
        message: issue.message,
        link: issue.link ?? '',
        fixable: isFixable(issue),
        deepFixable: issue.source === 'checkstyle' && !!RULE_RECIPE[issue.rule],
        packageName: issue.packageName ?? '',
        installedVersion: issue.installedVersion ?? '',
        fixedVersion: issue.fixedVersion ?? '',
        zhSummary: issue.zhSummary ?? '',
        advice: issue.advice ?? '',
        risk: issue.risk ?? '',
        title: issue.title ?? '',
        description: issue.description ?? '',
        cvss: issue.cvss ?? 0,
        cwe: issue.cwe ?? [],
        references: issue.references ?? [],
        publishedAt: issue.publishedAt ?? '',
        category: issue.category ?? ''
      };
    };
    const issues: SnapshotIssue[] = (result?.issues ?? []).map(toSnapshot);
    const ignored: SnapshotIssue[] = (result?.ignored ?? []).map(toSnapshot);
    let next: ReturnType<typeof buildNextAction> | undefined;
    if (root && fs.existsSync(path.join(root, 'pom.xml'))) {
      try {
        // 只算不写：面板每次 push 都刷新，但 handoff.md 由用户点「打开交接」或 AI 调 quality_next 时再落盘
        next = buildNextAction(root, { writeHandoff: false });
      } catch {
        next = undefined;
      }
    }
    const run = root ? runSnapshot(root) : undefined;
    if (run && root) {
      // 面板只能看到“工具调用”，看不到 AI 在 IDE 里读代码/写文件/跑终端；
      // 因此把 MCP 会话是否在线一并交给 webview，避免把“没调工具”说成“没有正在执行的任务”。
      const session = mcpSession(root);
      run.sessionLive = Boolean(session && session.alive);
      run.sessionClient = session ? session.client : undefined;
    }
    const finalBase = root ? readFinalSummary(root, run) : undefined;
    // 收尾后又生成了新计划：旧验收不能代表当前计划，但仍然要能看到上一轮修了什么
    const finalStale = finalBase
      ? finalBase.planId && next?.plan?.planId && finalBase.planId !== next.plan.planId
        ? { ...finalBase, stale: true as const, staleReason: 'new-plan' as const, currentPlanId: next.plan.planId }
        : finalBase
      : undefined;
    const final = root
      ? applyPanelDecisions(root, applyAcceptedRisks(root, finalStale), run?.runId)
      : finalStale;
    const activeProject = this.projects.find((project) => project.id === this.activeProjectId);
    const projectSummaries = this.projects.map((project) => {
      const summary = this.readProjectSummary(project);
      return {
        id: project.id,
        label: project.label,
        kind: project.kind,
        total: summary.total,
        critical: summary.critical,
        high: summary.high,
        scanAt: summary.scanAt,
        hasResult: summary.hasResult,
        dirty: this.projectDirty.has(project.id),
        active: project.id === this.activeProjectId
      };
    });
    const authInfo = root ? describeAuthorization(root) : undefined;
    const gateAsks = root ? computeGateAsks(final, next, authInfo, root) : [];
    const gateAnswers = root ? pruneAnswers(gateAsks, readGateAnswers(root)) : {};
    const gateDelivered = root ? readGateDelivery(root) : undefined;
    const snapshot: Snapshot = {
      type: 'state',
      extensionVersion: this.extensionVersion(),
      run,
      final,
      auth: authInfo,
      gateAsks,
      gateAnswers,
      gateDelivered,
      signer: os.userInfo().username || 'panel',
      releaseEditor: root ? readReleaseWaiverEditor(root) : undefined,
      projects: projectSummaries,
      activeProject: activeProject
        ? { id: activeProject.id, label: activeProject.label, kind: activeProject.kind }
        : undefined,
      scanning: override ? override.scanning : this.runner.isRunning,
      paused: this.runner.isPaused,
      deepFix: this.deepFixState,
      deepScan: this.deepScanResult,
      task: this.taskState,
      next,
      scanStartedAt: this.scanStartedAt,
      scanInputNote: this.scanInputNote,
      scanReused: this.scanReused,
      scanProgress: this.scanProgress,
      finishedAt: result?.finishedAt ?? null,
      issues,
      ignored,
      suggestions: (result?.suggestions ?? []).map((item) => ({
        category: item.category,
        title: item.title,
        detail: item.detail,
        impact: item.impact,
        impactLabel: item.impactLabel
      })),
      errors: (result?.errors ?? []).map((error) => ({
        source: SOURCE_LABEL[error.source],
        message: error.message
      })),
      skipped: (result?.skipped ?? []).map((item) => ({
        source: SOURCE_LABEL[item.source],
        reason: item.reason,
        tool: item.tool
      })),
      missingTools: result?.missingTools ?? [],
      agentFile: this.agentFile,
      buildHint: result?.buildHint,
      upgradeEnabled: config.get<boolean>('dependencyUpgrade.enabled', true),
      scanOptions: {
        checkstyle: config.get<boolean>('checkstyle.enabled', true),
        gitleaks: config.get<boolean>('gitleaks.enabled', true),
        trivy: config.get<boolean>('trivy.enabled', true),
        spotbugs: config.get<boolean>('spotbugs.enabled', true),
        qcsec: config.get<boolean>('qcsec.enabled', true),
        astgrep: config.get<boolean>('astgrep.enabled', true),
        scanOnSave: config.get<boolean>('scanOnSave', true),
        rewriteScan: config.get<boolean>('openRewrite.scanEnabled', false),
        recipes: config.get<string[]>('openRewrite.recipes', []),
        autoRecipes: config.get<boolean>('openRewrite.autoRecipes', true),
        showAllRecipes: config.get<boolean>('openRewrite.showAllRecipes', false)
      },
      recipeLibrary:
        config.get<boolean>('openRewrite.showAllRecipes', false) && this.discoverCache
          ? mergeRecipeLibrary(this.discoverCache)
          : RECIPE_LIBRARY,
      recipesDiscovering: this.discoverInFlight !== undefined,
      mcp: this.mcpStatus,
      projectProfile: root ? this.projectProfile(root) : {}
    };
    void this.view.webview.postMessage(snapshot);
    this.maybeRescanAfterAiRun(root, run);
  }

  /**
   * AI 运行结束是面板最容易“停在旧数据”的时刻：
   * - 正常收尾：finalize 已强制复扫，只需要重新读账本；
   * - AI 只改文件、没调 quality_finalize：面板自动补一次完整扫描，保证用户看到真实结果；
   * - 只对 running → done 且非 manual 的 MCP 运行触发，同一 runId 只补一次。
   */
  private maybeRescanAfterAiRun(
    root: string,
    run: ReturnType<typeof runSnapshot> | undefined
  ): void {
    const previous = this.lastRunObserved;
    this.lastRunObserved = run ? { runId: run.runId, status: run.status } : undefined;
    if (!root || !run || !previous || previous.runId !== run.runId) {
      return;
    }
    if (previous.status !== 'running' || run.status !== 'done') {
      return;
    }
    if (run.mode === 'manual' || run.actor.kind !== 'mcp') {
      return;
    }
    if (this.autoRescannedRuns.has(run.runId)) {
      return;
    }
    this.autoRescannedRuns.add(run.runId);
    const report = path.join(root, '.quality-center', 'final-report.json');
    let reportIsCurrent = false;
    try {
      reportIsCurrent = fs.statSync(report).mtimeMs >= Date.parse(run.startedAt || '');
    } catch {
      reportIsCurrent = false;
    }
    if (reportIsCurrent) {
      this.runner.reloadLedger();
      this.push();
      this.maybeOpenFinalReport(report);
      return;
    }
    if (this.runner.isRunning || this.deepFixState) {
      return;
    }
    void vscode.window.showInformationMessage('AI 已结束但没有收尾报告：面板现在补一次完整复扫。');
    setTimeout(() => {
      if (!this.runner.isRunning && !this.deepFixState) {
        void this.scanAndPush();
      }
    }, 600);
  }

  markdown(): string | undefined {
    const result = this.runner.result;
    const root = this.runner.root();
    if (!result || !root) {
      return undefined;
    }
    return toMarkdown(result, root);
  }

  async copyMarkdown(): Promise<void> {
    const text = this.markdown();
    if (!text) {
      void vscode.window.showInformationMessage('还没有扫描结果，请先执行扫描。');
      return;
    }
    await vscode.env.clipboard.writeText(text);
    void vscode.window.showInformationMessage(
      `已复制 ${this.runner.result?.issues.length ?? 0} 个问题到剪贴板，可直接粘贴给 AI。`
    );
  }

  /** 启动时是否已经从上次结果（.quality-center/issues.json 或缓存）恢复出结果 */
  hasLoadedResult(): boolean {
    return !!this.runner.result;
  }

  /**
   * AI 收尾完成后，把 final-report.md 自动打开在编辑器页签。
   * 只在报告文件变化后触发一次，避免每次 push 都抢焦点；用户仍可手动关闭。
   */
  private maybeOpenFinalReport(reportPath: string): void {
    try {
      const mtime = fs.statSync(reportPath).mtimeMs;
      if (!mtime || mtime <= this.lastFinalReportOpenedAt) {
        return;
      }
      this.lastFinalReportOpenedAt = mtime;
      void this.openFinalReport();
    } catch {
      // 没有报告文件时不弹错；按钮点击时会给出明确提示
    }
  }

  /** 在编辑器页签打开本次扫描报告；面板按钮与扫描完成共用 */
  async openFinalReport(): Promise<void> {
    const root = this.runner.root();
    if (!root) {
      void vscode.window.showInformationMessage('还没有打开的项目。');
      return;
    }
    const reportPath = path.join(root, '.quality-center', 'final-report.md');
    if (!fs.existsSync(reportPath)) {
      void vscode.window.showInformationMessage('还没有最终验收报告；先让 AI 调用 quality_finalize。');
      return;
    }
    try {
      await vscode.commands.executeCommand('markdown.showPreview', vscode.Uri.file(reportPath));
      try {
        await vscode.commands.executeCommand('markdown.preview.refresh');
      } catch {
        // 旧版编辑器没有 refresh 命令时忽略
      }
      return;
    } catch {
      // 没有 Markdown 预览扩展时退回纯文本页签
    }
    try {
      const document = await vscode.workspace.openTextDocument(vscode.Uri.file(reportPath));
      await vscode.window.showTextDocument(document, { preview: true, preserveFocus: true });
    } catch (err) {
      void vscode.window.showWarningMessage(`无法打开最终验收报告：${(err as Error).message}`);
    }
  }

  /** 把“为什么没修、下一步是谁来做”写成一段可粘贴给 AI 的收尾续跑指令 */
  private async copyRemainingPrompt(): Promise<void> {
    const root = this.runner.root();
    if (!root) {
      void vscode.window.showInformationMessage('还没有打开的项目。');
      return;
    }
    const next = buildNextAction(root, { writeHandoff: false });
    const issues = this.runner.result?.issues ?? [];
    const counts = {
      trivy: issues.filter((issue) => issue.source === 'trivy').length,
      spotbugs: issues.filter((issue) => issue.source === 'spotbugs').length,
      astgrep: issues.filter((issue) => issue.source === 'astgrep').length,
      qcsec: issues.filter((issue) => issue.source === 'qcsec').length,
      gitleaks: issues.filter((issue) => issue.source === 'gitleaks').length,
      checkstyle: issues.filter((issue) => issue.source === 'checkstyle').length
    };
    const plan = next.plan;
    const policy = (plan?.skipped ?? []).filter(
      (item) => item.decision === 'policy-denied' || /dependencyManagement|策略未授权/.test(item.reason || '')
    );
    const crossLine =
      plan?.nextGroup === 'cross-line' && (plan.groups.find((group) => group.name === 'cross-line')?.applied ?? 0) === 0
        ? (plan.candidates ?? []).filter((item) => item.group === 'cross-line')
        : [];
    let finalText = '';
    try {
      const raw = JSON.parse(
        fs.readFileSync(path.join(root, '.quality-center', 'final-report.json'), 'utf8')
      ) as Record<string, any>;
      const baseline = raw.baseline as { total?: number } | undefined;
      const current = raw.current as { total?: number } | undefined;
      const delta = raw.delta as { added?: number; removed?: number; totalChange?: number } | undefined;
      const build = raw.build as { ok?: boolean; tests?: { state?: string } } | undefined;
      if (baseline && current) {
        finalText =
          `- 上一轮收尾（仅历史参考，不代表当前计划）：${baseline.total ?? 0} → ${current.total ?? 0} 项（` +
          `${(delta?.totalChange ?? 0) >= 0 ? '+' : ''}${delta?.totalChange ?? 0}；` +
          `消失 ${delta?.removed ?? 0} / 新增 ${delta?.added ?? 0}）\n` +
          `- 构建：${build?.ok === true ? '通过' : '未通过或未记录'}；测试：${build?.tests?.state ?? 'unknown'}\n`;
      }
    } catch {
      finalText = '- 收尾报告尚未生成；先调用 quality_finalize，不要自己数。\n';
    }

    const planLine = next.plan
      ? `- 当前计划：${next.plan.planId}（已落盘 ${next.plan.appliedCount ?? 0}/${next.plan.total ?? 0}，下一组 ${next.plan.nextGroup ?? '—'}）`
      : '- 当前没有升级计划；按 quality_next 的 action 继续。';
    const lines = [
      '质量中心当前状态如下，请继续处理剩余项；上一轮收尾只作历史参考，不要把它当成当前计划。不要重新全量扫描，不要手改 pom，不要跳过测试。',
      finalText.trimEnd(),
      `- 唯一状态机：${next.title}（action=${next.action}）`,
      planLine,
      next.command ? `- 当前唯一命令：${next.command}` : '- 当前无需自动写入；剩余项按下面分类处理。',
      '',
      '剩余项与边界：',
      `- 待授权间接依赖 ${policy.length} 项：这些包由其他依赖带入，当前策略未授权写 dependencyManagement。先逐条查 dependency:tree，写清「引入路径 + 代码是否仍使用 + 动作（升级/锁定/排除/移除/迁移）」；不要默认升级，也不要手改 pom。用户确认后，调用 quality_upgrade_authorize 写白名单并重新生成计划，再按组 apply。`,
      ...policy.slice(0, 8).map(
        (item) =>
          `  · ${item.packageName} ${item.installedVersion ?? '?'} → ${item.fixedVersion ?? '?'}` +
          `${item.cveCount ? `（${item.cveCount} CVE）` : ''}：${item.reason}`
      ),
      crossLine.length
        ? `- 跨大版本 ${crossLine.length} 项：默认不写；只有用户明确确认兼容性后才允许 --allow-cross-line。`
        : '',
      ...crossLine.slice(0, 6).map(
        (item) => `  · ${item.packageName} ${item.from} → ${item.to}${item.cveCount ? `（${item.cveCount} CVE）` : ''}`
      ),
      `- 只报告、需人工判断：依赖漏洞 ${counts.trivy}、SpotBugs ${counts.spotbugs}、AST ${counts.astgrep}、配置安全 ${counts.qcsec}、密钥 ${counts.gitleaks}、代码质量 ${counts.checkstyle}。`,
      '- 静态/安全项里涉及防御性拷贝、构造器注入、权限模型、输入校验、架构调整的，不要为了减少数量强行改；按 quality_center 的 scope 做局部可逆修复，超出边界就列为人工项。',
      '- 密钥：不读、不打印、不提交原值；只报位置和轮换建议，轮换与历史清理由人完成。',
      '',
      '执行要求：',
      '1. 先调用 quality_next 读取最新 state / action / blockers；以它为准，不要沿用上一轮判断。',
      '2. 允许写入的组：quality_upgrade_apply，每组之后 quality_build；失败先 quality_explain，同一组两次失败 quality_upgrade_revert 并停。',
      '3. 静态修复：quality_phase(static_fix) 或 quality_fix，只做可逆小改；每 20 条或 10 分钟 quality_build 一次。',
      '4. 最后 quality_scan 全量复扫 → quality_finalize；汇报修复前/后、剩余与阻塞、改动文件、仍需人工的条目。',
      '5. 遇到 needs-confirm / blocked / 跨大版本 / 密钥轮换，先停：只输出确认清单（范围、动作、风险、回滚），等用户明确确认；未确认前禁止写入。用户确认后立即继续执行，不要要求重新复制指令，也不要绕过。'
    ].filter((line) => line !== '');

    await vscode.env.clipboard.writeText(`${lines.join('\n')}\n`);
    void vscode.window.showInformationMessage('已复制剩余项与边界，可直接粘贴给 AI 继续修复。');
  }

  /**
   * 只报告项不再默认“永远不能碰”：用户可以明确要求 AI 尝试，
   * 但必须先出 diff、逐条确认后才写入；密钥永远排除。
   */
  private async copyReportOnlyPrompt(): Promise<void> {
    const root = this.runner.root();
    if (!root) {
      void vscode.window.showInformationMessage('还没有打开的项目。');
      return;
    }
    const issues = this.runner.result?.issues ?? [];
    const sources = ['spotbugs', 'qcsec', 'astgrep', 'checkstyle'] as const;
    const labels: Record<string, string> = {
      spotbugs: 'SpotBugs 静态缺陷',
      qcsec: '配置安全',
      astgrep: 'AST 语义规则',
      checkstyle: '代码质量'
    };
    const ranks: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3, info: 4 };
    const targets = issues
      .filter((issue) => sources.includes(issue.source as (typeof sources)[number]))
      .sort((a, b) => (ranks[a.severity] ?? 9) - (ranks[b.severity] ?? 9))
      .slice(0, 30);
    const counts = sources
      .map((source) => `${labels[source]} ${issues.filter((issue) => issue.source === source).length}`)
      .join('、');
    const lines = [
      '用户明确要求：尝试修复当前“只报告”项。这不是自动写入授权，任何改动都必须先生成 diff，等用户确认后才写入。',
      `- 范围：${counts}。`,
      '- 不包含密钥：密钥不读取、不打印、不自动改；只保留位置与轮换提醒。',
      '- 不改 pom，不重新全量扫描；以 .quality-center/issues.json 的当前问题为准。',
      '',
      '执行方式：',
      '1. 按严重度从高到低处理；每批最多 5 条，先给问题和改动方案。',
      '2. 每条必须给出：文件:行、规则、diff、风险、验证方式；业务语义/权限模型不明确时直接列为“需人工”，不要猜。',
      '3. 用户逐条确认后才应用；每批后执行 quality_build，失败先 quality_explain，必要时回滚，不把失败带到下一批。',
      '4. 不得为了减少数量改业务逻辑、放宽校验、吞异常或改安全策略；只做能说明原因的最小改动。',
      '5. 用户未确认前禁止写入；结束时列出已改、未改、仍需人工的条目。',
      '',
      '建议先处理的条目：'
    ];
    for (const issue of targets) {
      const location = issue.file ? `${issue.file}${issue.line ? `:${issue.line}` : ''}` : '未定位';
      lines.push(
        `- [${labels[issue.source] ?? issue.source}] ${location} · ${issue.severity} · ${issue.rule || 'rule'}：` +
        `${issue.zhSummary || issue.message}`.slice(0, 160)
      );
    }
    await vscode.env.clipboard.writeText(`${lines.join('\n')}\n`);
    void vscode.window.showInformationMessage(
      '已复制“尝试修复只报告项”指令：AI 会先给 diff，逐条确认后才写入；密钥不在范围内。'
    );
  }

  async openScanReport(): Promise<void> {
    const root = this.runner.root();
    const text = this.markdown();
    if (!root || !text) {
      void vscode.window.showInformationMessage('还没有扫描结果，请先执行扫描。');
      return;
    }
    if (this.runner.isRunning) {
      void vscode.window.showInformationMessage('扫描进行中，完成后会生成并打开最新报告。');
      return;
    }
    const reportPath = path.join(root, '.quality-center', 'report.md');
    try {
      fs.mkdirSync(path.dirname(reportPath), { recursive: true });
      fs.writeFileSync(reportPath, text, 'utf8');
      this.scanReportFile = path.relative(root, reportPath).split(path.sep).join('/');
    } catch (err) {
      void vscode.window.showWarningMessage(`无法写入扫描报告：${(err as Error).message}`);
      return;
    }
    // 固定用当前编辑器组打开预览，避免每次在右侧新开一个编辑器窗口
    try {
      await vscode.commands.executeCommand('markdown.showPreview', vscode.Uri.file(reportPath));
      // 文件刚被重写，主动刷新一次，防止预览复用旧内容
      try {
        await vscode.commands.executeCommand('markdown.preview.refresh');
      } catch {
        // 旧版编辑器没有 refresh 命令时忽略
      }
      return;
    } catch {
      // 没有 Markdown 预览扩展时退回纯文本页签
    }
    try {
      const uri = vscode.Uri.file(reportPath);
      const document = await vscode.workspace.openTextDocument(uri);
      await vscode.window.showTextDocument(document, { preview: true, preserveFocus: true });
    } catch (err) {
      void vscode.window.showWarningMessage(`无法打开扫描报告：${(err as Error).message}`);
    }
  }

  /** 在编辑器展开完整差异：有计划目标快照时直接做左右对比，否则打开全部工作区改动 */
  async openPlanDiff(): Promise<void> {
    const root = this.runner.root();
    if (!root) {
      void vscode.window.showInformationMessage('还没有打开项目。');
      return;
    }
    let check: ReturnType<typeof checkUpgradePlan>;
    try {
      check = checkUpgradePlan(root);
    } catch {
      void vscode.window.showInformationMessage('当前还没有升级计划，先生成计划。');
      return;
    }
    if (check.state !== 'stale' && check.state !== 'drift') {
      void vscode.window.showInformationMessage('当前计划不需要展开差异。');
      return;
    }
    this.log(`打开计划差异：${check.planId}（${check.state}）`);
    const plan = readUpgradePlan(root, check.planId);
    const mismatch = planMismatchPatch(root, plan);
    if (!this.planDiffPanel) {
      this.planDiffPanel = vscode.window.createWebviewPanel(
        'qualityCenterPlanDiff',
        `计划差异报告 · ${plan.planId}`,
        vscode.ViewColumn.One,
        { enableScripts: false, retainContextWhenHidden: true }
      );
      this.planDiffPanel.onDidDispose(() => {
        this.planDiffPanel = undefined;
      });
    }
    this.planDiffPanel.title = `计划差异报告 · ${plan.planId}`;
    this.planDiffPanel.webview.html = renderPlanDiffReport({
      plan,
      state: check.state === 'drift' ? 'drift' : 'stale',
      actualHash: check.actualHash,
      basis: mismatch?.basis ?? 'worktree',
      patch: mismatch?.patch
    });
    this.planDiffPanel.reveal(vscode.ViewColumn.One, true);
  }

  async exportReport(): Promise<void> {
    const text = this.markdown();
    const root = this.runner.root();
    if (!text || !root) {
      void vscode.window.showInformationMessage('还没有扫描结果，请先执行扫描。');
      return;
    }
    const target = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.file(path.join(root, 'quality-report.md')),
      filters: { Markdown: ['md'] },
      saveLabel: '保存报告'
    });
    if (!target) {
      return;
    }
    await vscode.workspace.fs.writeFile(target, Buffer.from(text, 'utf8'));
    const document = await vscode.workspace.openTextDocument(target);
    await vscode.window.showTextDocument(document, { preview: false });
  }
}

export async function openIssue(file: string, line: number): Promise<void> {
  try {
    const document = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
    const editor = await vscode.window.showTextDocument(document, { preview: true });
    if (line > 0) {
      const position = new vscode.Position(Math.max(0, line - 1), 0);
      editor.selection = new vscode.Selection(position, position);
      editor.revealRange(
        new vscode.Range(position, position),
        vscode.TextEditorRevealType.InCenter
      );
    }
  } catch (err) {
    void vscode.window.showWarningMessage(`无法打开文件：${(err as Error).message}`);
  }
}
