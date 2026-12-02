/**
 * 一屏状态：工具就绪、最近扫描、升级计划进度、pom 哈希。
 *
 * 动机：AI 判断「要不要重扫 / 计划走到哪」原本要分别调 tools_status、report、check 三次，
 * 每次都带一份不小的返回体；这里合成一次调用，减少往返与重复 token。
 */
import * as fs from 'fs';
import * as path from 'path';
import { toolsStatusPayload } from './agentOps';
import { checkUpgradePlan, hashText, readUpgradePlan } from './upgradePlanFile';
import { readDigest } from './scanDigest';
import { readRunState, runSnapshot } from './runState';
import { readReleaseGateConfig } from './releaseGate';
import { readReleaseGateHistory, releaseGateHistoryStats } from './releaseGateHistory';
import { sameScanInputs, type ScanInputs } from './scanInputs';

export interface ProjectStatus {
  tools: { id: string; found: boolean; path: string; installable: boolean }[];
  scan: Record<string, unknown>;
  upgradePlan: Record<string, unknown> | null;
  run: Record<string, unknown> | null;
  pom: { file: string; hash: string };
  /** 只在 final-report.json 里存在 release 时返回；门禁关闭时不输出。 */
  release?: {
    decision: 'PASS' | 'WAIVER' | 'DENY';
    whyNotPass: string[];
    waived: number;
  };
  /** 门禁自身的状态摘要：即使没有 final-report 或配置无效也能读到，不伪造 PASS。 */
  releaseGate?: {
    enabled: boolean;
    configured: boolean;
    invalid: boolean;
    errors: string[];
    lastDecision?: 'PASS' | 'WAIVER' | 'DENY';
    finalizedAt?: string;
    ageSeconds?: number;
    freshness?: 'current' | 'stale' | 'unknown';
    historyCount: number;
    historyWarnAt: number;
    historyWarning?: string;
  };
  nextStep: string;
}

export function projectStatus(
  root: string,
  options: { currentInputs?: ScanInputs } = {}
): ProjectStatus {
  const tools = toolsStatusPayload().tools.map((tool) => ({
    id: tool.id,
    found: tool.found,
    path: tool.path,
    installable: tool.installable
  }));

  const issuesFile = path.join(root, '.quality-center', 'issues.json');
  let scan: Record<string, unknown> = { hasResult: false };
  if (fs.existsSync(issuesFile)) {
    try {
      const payload = JSON.parse(fs.readFileSync(issuesFile, 'utf8')) as {
        generatedAt?: string;
        issues?: unknown[];
        summary?: unknown;
      };
      scan = {
        hasResult: true,
        generatedAt: payload.generatedAt,
        total: Array.isArray(payload.issues) ? payload.issues.length : 0,
        summary: payload.summary,
        issuesFile: path.relative(root, issuesFile)
      };
    } catch {
      scan = { hasResult: false, error: 'issues.json 无法解析，建议重新扫描' };
    }
  }
  scan.deltaBaseline = readDigest(root)?.generatedAt ?? null;

  let upgradePlan: Record<string, unknown> | null = null;
  try {
    const check = checkUpgradePlan(root);
    const plan = readUpgradePlan(root);
    upgradePlan = {
      planId: check.planId,
      state: check.state,
      appliedCount: check.appliedCount,
      total: check.counts?.total ?? check.total,
      eligible: check.counts?.eligible ?? check.total,
      blocked: check.counts?.blocked ?? 0,
      pendingConfirm: plan.candidates.filter((item) => item.group === 'cross-line').length,
      nextGroup: check.nextGroup
    };
  } catch {
    upgradePlan = null;
  }

  let pomHash = '';
  try {
    pomHash = hashText(fs.readFileSync(path.join(root, 'pom.xml'), 'utf8'));
  } catch {
    pomHash = '';
  }

  const runState = readRunState(root);
  const runSnap = runSnapshot(root);  const run = runState
    ? {
        runId: runState.runId,
        mode: runState.mode,
        phase: runState.phase,
        status: runState.status,
        updatedAt: runState.updatedAt,
        lastTool: runState.lastTool,
        blocked: runState.blocked,
        baselineTotal: runState.baselineTotal,
        build: runState.build,
        closed: Boolean(runSnap?.closed),
        open: Boolean(runSnap?.open),
        needsContinue: Boolean(runSnap?.needsContinue),
        idleMinutes: runSnap?.idleMinutes ?? 0,
        closedAt: runState.closedAt
      }
    : null;

  let nextStep = '';
  if (runState?.status !== 'done' && runState?.blocked.length) {
    nextStep = `运行已阻塞：${runState.blocked.map((item) => item.message).join('；')}`;
  } else if (!scan.hasResult) {
    nextStep = '还没有扫描结果：先跑一次全量 scan，再生成升级计划';
  } else if ((scan.total ?? 0) === 0) {
    nextStep = '最近一次扫描 0 条问题：无需依赖升级；改过 pom 后再复扫确认';
  } else if (upgradePlan && (upgradePlan.eligible ?? 0) === 0) {
    nextStep = `当前计划 ${String(upgradePlan.planId)} 没有可执行候选（${String(upgradePlan.blocked ?? 0)} 项阻塞）：重新全量扫描后再 plan（上一次可能只跑了局部扫描）`;
  } else if (!upgradePlan) {
    nextStep = '还没有升级计划：先 quality_upgrade_plan 生成计划，再按 groups 顺序 apply';
  } else if (upgradePlan.state === 'stale') {
    nextStep = `计划 ${String(upgradePlan.planId)} 已过期：pom 在计划生成后被改过（0 项落盘），用 upgrade plan --replace 重新定基线，不要回滚`;
  } else if (upgradePlan.state === 'applied') {
    nextStep = `计划 ${String(upgradePlan.planId)} 已全部落盘：跑 quality_build 与 delta 复扫确认`;
  } else {
    nextStep = `计划 ${String(upgradePlan.planId)} 处于 ${String(upgradePlan.state)}；${
      upgradePlan.eligible != null
        ? `已落盘 ${upgradePlan.appliedCount ?? 0}/${upgradePlan.eligible} 可执行（${upgradePlan.blocked ?? 0} 项被策略/JDK 挡下，需人工）+ `
        : ''
    }按 groups 顺序推进，别重新 plan`;
  }

  // 未收尾的 run 不能被读成“已经结束”：空闲超过阈值时把续跑方式写进 nextStep
  if (runState && run && run.needsContinue && (run.idleMinutes ?? 0) >= 30) {
    nextStep += `（本轮 ${runState.runId} 未收尾，已空闲 ${run.idleMinutes} 分钟：继续会复用该 run 与基线，不新建、不重建基线；确认无后续动作再显式收尾）`;
  }


  let release: ProjectStatus['release'];
  let releaseGate: ProjectStatus['releaseGate'];
  const gateConfig = readReleaseGateConfig(root);
  const history = readReleaseGateHistory(root, 10);
  const historyStats = releaseGateHistoryStats(root);
  if (gateConfig.errors.length > 0 || gateConfig.value.enabled) {
    releaseGate = {
      enabled: gateConfig.value.enabled,
      configured: gateConfig.exists,
      invalid: gateConfig.errors.length > 0,
      errors: gateConfig.errors,
      historyCount: historyStats.count,
      historyWarnAt: historyStats.warnAt,
      ...(historyStats.warning ? { historyWarning: historyStats.warning } : {})
    };
  }
  const finalFile = path.join(root, '.quality-center', 'final-report.json');
  if (fs.existsSync(finalFile)) {
    try {
      const finalReport = JSON.parse(fs.readFileSync(finalFile, 'utf8')) as Record<string, unknown>;
      const verifiedAt = typeof finalReport.verifiedAt === 'string' ? finalReport.verifiedAt : '';
      const raw = finalReport.release as Record<string, unknown> | undefined;
      if (raw && typeof raw === 'object') {
        release = {
          decision:
            raw.decision === 'PASS' || raw.decision === 'WAIVER' ? raw.decision : 'DENY',
          whyNotPass: Array.isArray(raw.whyNotPass)
            ? raw.whyNotPass.map((item) => String(item))
            : [],
          waived: Array.isArray(raw.waived) ? raw.waived.length : 0
        };
        if (releaseGate) {
          const basis = raw.basis as { inputs?: ScanInputs; finalizedAt?: string } | undefined;
          releaseGate.lastDecision = release.decision;
          if (basis?.finalizedAt) {
            releaseGate.finalizedAt = basis.finalizedAt;
            const age = Date.parse(basis.finalizedAt);
            if (Number.isFinite(age)) {
              releaseGate.ageSeconds = Math.max(0, Math.round((Date.now() - age) / 1000));
            }
          }
          releaseGate.freshness = 'unknown';
          if (basis?.inputs) {
            const currentInputs = options.currentInputs ?? readCurrentInputs(root);
            releaseGate.freshness = currentInputs && sameScanInputs(basis.inputs, currentInputs)
              ? 'current'
              : 'stale';
          }
        }
      }
      // 报告损坏时不把 releaseGate 当成 PASS；保持 invalid/unknown 更安全。
      if (verifiedAt && releaseGate && !releaseGate.finalizedAt) {
        const age = Date.parse(verifiedAt);
        if (Number.isFinite(age)) {
          releaseGate.ageSeconds = Math.max(0, Math.round((Date.now() - age) / 1000));
        }
      }
    } catch {
      // final-report.json 损坏时不让 status 失败；发布结论宁可缺失，也不伪造。
    }
  }

  return {
    tools,
    scan,
    upgradePlan,
    run,
    pom: { file: 'pom.xml', hash: pomHash },
    ...(release ? { release } : {}),
    ...(releaseGate ? { releaseGate } : {}),
    nextStep
  };
}

function readCurrentInputs(root: string): ScanInputs | undefined {
  try {
    const raw = JSON.parse(
      fs.readFileSync(path.join(root, '.quality-center', 'issues.json'), 'utf8')
    ) as { inputs?: ScanInputs };
    return raw.inputs;
  } catch {
    return undefined;
  }
}
