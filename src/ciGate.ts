/**
 * CI 一体化门禁：不是一个新判定器，只是把 build → scan → finalize → release-gate
 * 固化成一条顺序，避免 CI 脚本自己拼错顺序或漏掉 finalize。
 */
import { buildProject, scanProject } from './agentOps';
import { finalizeRun, type FinalizeResult } from './finalize';
import { evaluateReleaseGate, type ReleaseGateEvaluation } from './releaseGateReport';

function describeScanItem(item: unknown): string {
  if (typeof item === 'string') {
    return item;
  }
  if (item && typeof item === 'object') {
    const record = item as Record<string, unknown>;
    return String(record.message ?? record.reason ?? record.source ?? JSON.stringify(item));
  }
  return String(item);
}

export interface CiGateResult {  ok: boolean;
  exitCode: number;
  steps: Array<{ step: 'scan' | 'build' | 'finalize' | 'gate'; ok: boolean; detail: string }>;
  scan?: { exitCode: number; total: number; seconds: number; errors: string[]; skipped: string[] };
  build?: { ok: boolean; gate?: string; tests?: unknown; artifactDigest?: string };
  finalize?: {
    ok: boolean;
    status?: FinalizeResult['status'];
    releaseConfigError?: string;
    release?: FinalizeResult['release'];
  };
  gate: ReleaseGateEvaluation;
  error?: string;
}

export async function runCiGate(
  root: string,
  options: { requirePass?: boolean; onProgress?: (line: string) => void } = {}
): Promise<CiGateResult> {
  const requirePass = options.requirePass !== false;
  const steps: CiGateResult['steps'] = [];
  const log = (line: string): void => {
    options.onProgress?.(line);
  };

  let build;
  try {
    log('CI 门禁：强制构建 package（忽略本地计划状态）并记录测试');
    build = await buildProject(
      root,
      (line) => {
        if (line.trim()) {
          log(line);
        }
      },
      // CI 的证据必须来自当前提交的 package 产物；不能被项目 buildGate=compile
      // 或本地 upgrade-plan.json 的 partial/drift 状态改写。
      { forceGate: 'package', ignorePlan: true }
    );
    steps.push({
      step: 'build',
      ok: build.ok,
      detail: `${build.gate ?? '未知'}；tests=${JSON.stringify(build.tests ?? null)}`
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    steps.push({ step: 'build', ok: false, detail: message });
    build = undefined;
  }

  let scan;
  try {
    // 顺序必须是 build → scan：Trivy 只有看到 package 产物才能形成完整 CVE 证据。
    log('CI 门禁：全量扫描（Trivy 强制全量）');
    scan = await scanProject({
      root,
      failOn: 'none',
      exportFiles: true,
      onlyFixed: false,
      onProgress: (event) => {
        if (event.type === 'done' && event.error) {
          log(`扫描 ${event.source} 出错：${event.error}`);
        }
      }
    });
    steps.push({
      step: 'scan',
      ok: scan.exitCode === 0,
      detail: `${scan.payload.summary.total} 项；${scan.payload.errors.length} 错误；${scan.payload.skipped.length} 跳过`
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      exitCode: 2,
      steps: [...steps, { step: 'scan', ok: false, detail: message }],
      gate: { enabled: false, configured: false, decision: null },
      error: `扫描失败：${message}`
    };
  }

  let finalize: FinalizeResult | undefined;
  try {
    log('CI 门禁：finalize 生成报告');
    finalize = finalizeRun(root, { eligibleRemaining: 0 });
    steps.push({
      step: 'finalize',
      ok: finalize.ok,
      detail: finalize.ok
        ? `status=${finalize.status ?? 'unknown'}`
        : (finalize.reason ?? 'finalize 未完成')
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    steps.push({ step: 'finalize', ok: false, detail: message });
  }

  const gate = await evaluateReleaseGate(root);
  const gateOk =
    gate.enabled &&
    gate.freshness === 'current' &&
    (gate.decision === 'PASS' || (!requirePass && gate.decision === 'WAIVER'));
  steps.push({
    step: 'gate',
    ok: gateOk,
    detail:
      gate.invalid
        ? `配置无效：${(gate.errors ?? []).join('；')}`
        : gate.freshness === 'missing'
          ? (gate.reason ?? '没有 final-report 的 release 结论')
          : `${gate.decision} / ${gate.freshness}${gate.staleReason ? ` / ${gate.staleReason}` : ''}`
  });

  const exitCode = gateOk
    ? 0
    : gate.invalid || gate.freshness === 'missing'
      ? 2
      : gate.freshness === 'stale'
        ? 2
        : 1;

  return {
    ok: gateOk,
    exitCode,
    steps,
    ...(scan
      ? {
          scan: {
            exitCode: scan.exitCode,
            total: scan.payload.summary.total,
            seconds: Number(scan.seconds.toFixed(1)),
            errors: scan.payload.errors.map((item) => describeScanItem(item)),
            skipped: scan.payload.skipped.map((item) => describeScanItem(item))
          }
        }
      : {}),
    ...(build
      ? {
          build: {
            ok: build.ok,
            gate: build.gate,
            tests: build.tests,
            artifactDigest: build.artifactDigest
          }
        }
      : {}),
    ...(finalize
      ? {
          finalize: {
            ok: finalize.ok,
            status: finalize.status,
            releaseConfigError: finalize.releaseConfigError,
            release: finalize.release
          }
        }
      : {}),
    gate
  };
}
