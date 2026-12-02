/**
 * 门禁结论读取：CLI、ci gate、status/explain 共用同一份时效判断，避免各写一套。
 * 只读，不写 final-report；真正结论仍由 finalize 生成。
 */
import * as fs from 'fs';
import * as path from 'path';
import {
  readReleaseGateConfig,
  type ReleaseCheck,
  type ReleaseDecision,
  type ReleaseResult
} from './releaseGate';
import { currentScanInputs, describeInputsChange, sameScanInputs } from './scanInputs';

export interface ReleaseGateRemedy {
  action: string;
  command?: string;
  owner: '代码' | '项目配置' | '安全' | '人';
}

const REMEDIES: Record<string, ReleaseGateRemedy> = {
  facts: {
    action: '重新全量扫描，确保 gateFacts 来自未静音/未基线化计数',
    command: 'quality-center scan <目录> --json',
    owner: '项目配置'
  },
  build: {
    action: '修构建失败并重新构建',
    command: 'quality-center build <目录> --json',
    owner: '代码'
  },
  'build-fresh': {
    action: '在最后一次提交后重新构建',
    command: 'quality-center build <目录> --json',
    owner: '代码'
  },
  tests: {
    action: '执行真实测试并达到 release-policy 下限',
    command: 'quality-center build <目录> --json',
    owner: '代码'
  },
  eligible: {
    action: '按授权队列完成剩余批次并写回证据',
    command: 'quality-center queue <目录> --json',
    owner: '人'
  },
  secrets: {
    action: '删除或轮换硬编码密钥，重新扫描',
    command: 'quality-center scan <目录> --json',
    owner: '安全'
  },
  critical: {
    action: '修复 critical 漏洞，重新扫描',
    command: 'quality-center scan <目录> --json',
    owner: '代码'
  },
  'cve-fresh': {
    action: '构建 package 产物、关闭 onlyFixed、更新漏洞库后全量扫描',
    command: 'quality-center scan <目录> --json',
    owner: '项目配置'
  },
  high: {
    action: '修复 high 问题，或按 v2 证据逐条登记豁免',
    command: 'quality-center release-gate validate <目录>',
    owner: '安全'
  },
  awaiting: {
    action: '补充授权范围，或明确该项不在本轮发布范围',
    command: 'quality-center queue <目录> --json',
    owner: '人'
  },
  manual: {
    action: '完成人工判断并写结论，或登记人工豁免',
    command: 'quality-center release-gate validate <目录>',
    owner: '人'
  },
  'unavailable-fix': {
    action: '更换可解析的修复版本，或登记不可用修复豁免',
    command: 'quality-center doctor repos <目录>',
    owner: '项目配置'
  },
  'accepted-risk': {
    action: '核对风险接受是否仍在有效期；过期后重新评估',
    command: 'quality-center status <目录> --json',
    owner: '人'
  },
  'jdk-blocked': {
    action: '升级 JDK 后落盘，或登记平台阻断豁免',
    command: 'quality-center upgrade plan <目录>',
    owner: '项目配置'
  }
};

export function remedyForCheck(check: ReleaseCheck, root: string): ReleaseGateRemedy {
  const base = REMEDIES[check.id] ?? {
    action: '查看检查详情并修复',
    owner: '代码' as const
  };
  return {
    ...base,
    ...(base.command ? { command: base.command.replace('<目录>', root) } : {})
  };
}

export function explainReleaseChecks(
  checks: ReleaseCheck[],
  root: string
): Array<{
  id: string;
  label: string;
  status: ReleaseCheck['status'];
  detail: string;
  remedy: ReleaseGateRemedy;
}> {
  return checks.map((check) => ({
    id: check.id,
    label: check.label,
    status: check.status,
    detail: check.detail,
    remedy: remedyForCheck(check, root)
  }));
}

export interface ReleaseGateEvaluation {
  enabled: boolean;
  configured: boolean;
  invalid?: boolean;
  errors?: string[];
  decision?: ReleaseDecision | null;
  freshness?: 'current' | 'stale' | 'missing';
  staleReason?: string;
  whyNotPass?: string[];
  checks?: ReleaseCheck[];
  release?: ReleaseResult;
  reason?: string;
}

export async function evaluateReleaseGate(root: string): Promise<ReleaseGateEvaluation> {
  const config = readReleaseGateConfig(root);
  if (config.errors.length > 0) {
    return {
      enabled: false,
      configured: true,
      invalid: true,
      errors: config.errors,
      decision: null,
      freshness: 'missing'
    };
  }
  if (!config.value.enabled) {
    return { enabled: false, configured: config.exists, decision: null };
  }
  const finalFile = path.join(root, '.quality-center', 'final-report.json');
  let release: ReleaseResult | undefined;
  if (fs.existsSync(finalFile)) {
    try {
      const payload = JSON.parse(fs.readFileSync(finalFile, 'utf8')) as { release?: ReleaseResult };
      if (payload.release && typeof payload.release === 'object') {
        release = payload.release;
      }
    } catch {
      release = undefined;
    }
  }
  if (!release) {
    return {
      enabled: true,
      configured: true,
      decision: null,
      freshness: 'missing',
      reason: '生产准入门禁已启用，但还没有 final-report.json 的 release 结论：先完成一次 finalize。'
    };
  }
  const basis = release.basis;
  const previousInputs = basis?.inputs;
  let freshness: 'current' | 'stale' = 'current';
  let staleReason = '';
  if (!previousInputs) {
    freshness = 'stale';
    staleReason = 'release 没有登记扫描输入，无法证明报告对应当前代码';
  } else {
    const nowInputs = await currentScanInputs(root);
    if (!sameScanInputs(previousInputs, nowInputs)) {
      freshness = 'stale';
      staleReason = describeInputsChange(previousInputs, nowInputs);
    }
  }
  return {
    enabled: true,
    configured: true,
    decision: release.decision ?? 'DENY',
    freshness,
    ...(staleReason ? { staleReason } : {}),
    whyNotPass: Array.isArray(release.whyNotPass) ? release.whyNotPass.map(String) : [],
    checks: Array.isArray(release.checks) ? release.checks : [],
    release
  };
}
