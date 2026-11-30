const fs = require('fs');
const os = require('os');
const path = require('path');
const rs = require('../out/runState.js');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qc-runstate-'));
const cliRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'qc-runstate-cli-'));
let cliScanPhase = false;
try {
  rs.setRunActor({ kind: 'cli' });
  rs.beginRun(cliRoot, 'manual', { phase: 'idle' });
  rs.beginTool(cliRoot, 'cli:scan', { root: cliRoot });
  cliScanPhase = rs.readRunState(cliRoot)?.phase === 'baseline_scan';
} finally {
  fs.rmSync(cliRoot, { recursive: true, force: true });
}
try {
  rs.setRunActor({ kind: 'mcp', client: 'Trae' });
  rs.beginRun(root, 'autopilot', { phase: 'fix' });
  rs.beginTool(root, 'quality_fix', { write: true });
  // CLI 兜底命令不能把整轮 AI 收尾
  rs.setRunActor({ kind: 'cli' });
  rs.finishRun(root, 'done');
  let state = rs.readRunState(root);
  const delegatedKeepsRunning = state && state.status === 'running' && state.phase !== 'done';

  rs.setRunActor({ kind: 'mcp', client: 'Trae' });
  rs.recordScan(root, { generatedAt: new Date().toISOString(), total: 10, bySource: { spotbugs: 10 } });
  rs.setPhase(root, 'done');
  rs.beginTool(root, 'quality_build', {});
  state = rs.readRunState(root);
  const buildRestoresPhase = state && state.phase === 'static_fix';

  const rawError = JSON.stringify({
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          ok: false,
          exitCode: 1,
          gate: 'package',
          tests: { state: 'executed', total: 3, failures: 0, errors: 1 }
        })
      }
    ]
  });
  rs.endTool(root, 'quality_build', { ok: false, durationMs: 10, error: rawError });
  state = rs.readRunState(root);
  const conciseError = state && state.lastToolError === '执行失败 · exitCode 1 · gate package · 测试 executed：3 个，失败 0，错误 1';

  // 活动计划存在时，30 分钟窗口外也要复用 runId/基线，不能重新开 run 把“修复前”清掉
  const runIdBeforeResume = state.runId;
  rs.patchRun(root, { planId: 'up-resume-test' }, 'test.plan');
  const stateFile = path.join(root, '.quality-center', 'run-state.json');
  const persisted = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  persisted.updatedAt = new Date(Date.now() - 5 * 60 * 60_000).toISOString();
  fs.writeFileSync(stateFile, JSON.stringify(persisted, null, 2), 'utf8');
  const resumed = rs.beginRun(root, 'autopilot', { phase: 'fix' });
  const activePlanResume = resumed.runId === runIdBeforeResume && resumed.planId === 'up-resume-test';

  // 失败的 package 不占成功 package 配额；只有 ok=true 且 gate=package 才累加
  rs.recordBuild(root, { ok: false, gate: 'package' });
  const afterFailedPackage = rs.readRunState(root).packageBuilds;
  rs.recordBuild(root, { ok: true, gate: 'package' });
  const afterOkPackage = rs.readRunState(root).packageBuilds;
  const failedPackageNotCounted = afterFailedPackage === 0 && afterOkPackage === 1;

  const checks = { delegatedKeepsRunning, buildRestoresPhase, conciseError, activePlanResume, failedPackageNotCounted, cliScanPhase };

  // 未收尾：没有 closedAt 就是开着，不能被当作完成
  const beforeFinish = rs.runSnapshot(root);
  const openNeedsContinue = Boolean(beforeFinish && beforeFinish.open && beforeFinish.needsContinue && !beforeFinish.closed);

  // 空闲超过阈值：要给出继续提示，但继续仍然复用 runId（不新建、不重建基线）
  const persisted2 = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  persisted2.updatedAt = new Date(Date.now() - 45 * 60_000).toISOString();
  delete persisted2.planId; // 没有活动计划时也必须复用，避免“隔夜回来”重建基线
  fs.writeFileSync(stateFile, JSON.stringify(persisted2, null, 2), 'utf8');
  const idleSnap = rs.runSnapshot(root);
  const idleHint = Boolean(idleSnap && idleSnap.idleMinutes >= 30 && idleSnap.continueHint);
  const runIdBeforeIdle = persisted2.runId;
  const resumedIdle = rs.beginRun(root, 'autopilot', { phase: 'fix' });
  const idleResumeSameRun = resumedIdle.runId === runIdBeforeIdle;

  // 显式收尾：写 closedAt，之后不再是 needsContinue；ensureRun 必须开新一轮
  rs.setRunActor({ kind: 'mcp', client: 'Trae' });
  rs.finishRun(root, 'done');
  const closedSnap = rs.runSnapshot(root);
  const closedAfterFinish = Boolean(closedSnap && closedSnap.closed && !closedSnap.needsContinue && closedSnap.closedAt);
  const restarted = rs.ensureRun(root, { kind: 'manual' }, 'autopilot');
  const closedStartsNewRun = restarted.runId !== closedSnap.runId && !restarted.closedAt;

  Object.assign(checks, { openNeedsContinue, idleHint, idleResumeSameRun, closedAfterFinish, closedStartsNewRun });
  console.log(checks, state);
  if (Object.values(checks).some((value) => value !== true)) {
    process.exit(1);
  }
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
