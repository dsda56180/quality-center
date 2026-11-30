const fs = require('fs');
const os = require('os');
const path = require('path');
const rs = require('../out/runState.js');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qc-runstate-'));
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

  const checks = { delegatedKeepsRunning, buildRestoresPhase, conciseError, activePlanResume };
  console.log(checks, state);
  if (!delegatedKeepsRunning || !buildRestoresPhase || !conciseError || !activePlanResume) {
    process.exit(1);
  }
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
