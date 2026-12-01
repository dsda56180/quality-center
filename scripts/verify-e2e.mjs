import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);

const here = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.join(here, '..');
const out = (name) => path.join(rootDir, 'out', name);
const fixture = path.join(rootDir, 'fixtures', 'e2e-ready');

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name);
    const to = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDir(from, to);
    else fs.copyFileSync(from, to);
  }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

const now = new Date();
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qc-e2e-ready-'));
copyDir(fixture, root);
const qc = path.join(root, '.quality-center');
const issue = (id, line) => ({
  id,
  source: 'spotbugs',
  sourceLabel: '静态缺陷',
  severity: 'medium',
  severityLabel: '中',
  file: path.join(root, 'src/main/java/demo/App.java'),
  line,
  column: 1,
  rule: 'EI_EXPOSE_REP2',
  message: 'stores external mutable object',
  title: 'EI_EXPOSE_REP2',
  occurrences: 1
});
writeJson(path.join(qc, 'issues.json'), {
  schemaVersion: '2',
  generatedAt: now.toISOString(),
  projectRoot: root,
  summary: { total: 3, critical: 0, high: 0, medium: 3, low: 0, info: 0, checkstyle: 0, gitleaks: 0, trivy: 0, spotbugs: 3, qcsec: 0, astgrep: 0 },
  issues: [issue(1, 10), issue(2, 11), issue(3, 12)]
});
writeJson(path.join(qc, 'build-result.json'), {
  ok: true,
  code: 0,
  at: now.toISOString(),
  gate: 'package',
  pomHash: 'sha256:fixture',
  drift: false,
  tests: { state: 'skipped', total: 0, failures: 0, errors: 0, skipped: 0 }
});

const runApi = require(out('runState.js'));
const authApi = require(out('authorize.js'));
const queueApi = require(out('workQueue.js'));
const finalizeApi = require(out('finalize.js'));
const planApi = require(out('upgradePlanFile.js'));
const compatApi = require(out('compatibility.js'));

runApi.beginRun(root, 'manual', { scopes: ['static'], phase: 'static_fix', force: true });
const doc = {
  schemaVersion: '1',
  authorizationId: `auth-e2e-${Date.now()}`,
  status: 'active',
  grantedAt: now.toISOString(),
  grantedBy: 'fixture',
  expiresAt: new Date(now.getTime() + 7 * 24 * 3600 * 1000).toISOString(),
  runId: null,
  oneRunOnly: true,
  terminalPolicy: 'report-and-finish',
  scopes: ['static'],
  upgrade: {
    runTests: false,
    buildGate: 'package',
    crossLine: { mode: 'allow-list', packages: [] },
    dependencyManagement: { mode: 'allow-list', packages: [] }
  },
  static: {
    families: { accepted: ['expose-internal'], rejected: [], manual: [] },
    maxBatch: 50,
    sampleDiffRequired: true
  },
  release: { maxManualItems: 0, requireTests: false },
  secrets: { mode: 'report-only', rotationConfirmedBy: null, rotationConfirmedAt: null },
  risks: { accepted: [] }
};
const applied = authApi.applyAuthorization(root, doc, { sampleAck: true });
if (!applied.ok) throw new Error(`ready 夹具授权失败：${applied.errors.join('; ')}`);
const queue = queueApi.ensureWorkQueue(root);
if (!queue || queue.batches.length !== 1) throw new Error('ready 夹具应生成 1 个批次');
queueApi.recordBatchStart(root, queue.batches[0].batchId);
const result = queueApi.recordBatchResult(root, queue.batches[0].batchId, {
  status: 'verified',
  evidence: ['fixture: 3 处 EI_EXPOSE_REP2 已改防御性拷贝', 'fixture build ok', 'fixture rescan 0']
});
if (!result.ok) throw new Error(`批次写回失败：${result.error}`);
writeJson(path.join(qc, 'issues.json'), {
  schemaVersion: '2',
  generatedAt: new Date().toISOString(),
  projectRoot: root,
  summary: { total: 0, critical: 0, high: 0, medium: 0, low: 0, info: 0, checkstyle: 0, gitleaks: 0, trivy: 0, spotbugs: 0, qcsec: 0, astgrep: 0 },
  issues: []
});
const final = finalizeApi.finalizeRun(root, { allowPartial: false });
if (!final.ok) throw new Error(`ready 夹具收尾未 ready：${final.reason}`);
if (final.readiness?.level !== 'ready') throw new Error(`ready 夹具应为 ready，实际 ${final.readiness?.level}`);
const replay = finalizeApi.finalizeRun(root, { allowPartial: false });
if (replay.authorization?.status !== 'consumed') throw new Error('重跑 finalize 必须保留已消费授权快照');
if (replay.counts?.eligibleRemaining !== 0) throw new Error(`重跑 finalize 不应把清单外项算成 eligible，实际 ${replay.counts?.eligibleRemaining}`);

// incompatible：跨线 companion 解析不符必须失败
const incompatible = compatApi.verifyCompanionVersions(root, [
  { packageName: 'org.apache.poi:poi-ooxml', to: '5.4.0' }
]);
if (incompatible.ok) throw new Error('incompatible 夹具应检测到 poi companion 版本不符');

// no-auth：同一夹具不授权时，跨线 apply 必须被拒绝
const noAuthRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'qc-e2e-noauth-'));
copyDir(fixture, noAuthRoot);
writeJson(path.join(noAuthRoot, '.quality-center', 'issues.json'), {
  schemaVersion: '2',
  generatedAt: new Date().toISOString(),
  projectRoot: noAuthRoot,
  summary: { total: 1, critical: 1, high: 0, medium: 0, low: 0, info: 0, checkstyle: 0, gitleaks: 0, trivy: 1, spotbugs: 0, qcsec: 0, astgrep: 0 },
  issues: [{
    id: 1, source: 'trivy', sourceLabel: '依赖漏洞', severity: 'critical', severityLabel: '严重',
    file: '', line: 0, column: 0, rule: 'CVE-FIXTURE', message: 'poi-ooxml fixture',
    packageName: 'org.apache.poi:poi-ooxml', installedVersion: '3.17', fixedVersion: '5.4.0', occurrences: 1
  }]
});
const plan = planApi.createUpgradePlan(noAuthRoot, [{
  id: 1, source: 'trivy', sourceLabel: '依赖漏洞', severity: 'critical', severityLabel: '严重',
  file: '', line: 0, column: 0, rule: 'CVE-FIXTURE', message: 'poi-ooxml fixture',
  packageName: 'org.apache.poi:poi-ooxml', installedVersion: '3.17', fixedVersion: '5.4.0', occurrences: 1
}], { source: 'cli' });
if (!plan.planPath) throw new Error(`no-auth 计划生成失败：candidates=${plan.plan?.candidates?.length ?? -1} skipped=${plan.plan?.skipped?.length ?? -1} blocked=${(plan.blockedByPolicy ?? []).join(',')}`);
const applyNoAuth = planApi.applyUpgradePlan(noAuthRoot, { planId: plan.plan.planId, write: true, expectedHash: plan.plan.pomHash });
if (applyNoAuth.ok) throw new Error('no-auth 跨线 apply 必须被拒绝');
if (!/跨|授权|confirm/i.test(applyNoAuth.reason ?? '')) throw new Error(`no-auth 拒绝原因不明确：${applyNoAuth.reason}`);

console.log(`[verify:e2e] 通过：ready=${final.readiness.level} / incompatible=${incompatible.checked.map((item) => item.actual ?? 'none').join(',')} / no-auth=${applyNoAuth.reason}`);
