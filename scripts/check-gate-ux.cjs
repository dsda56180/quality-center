const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  initReleaseGate,
  validateReleaseGateDocument,
  validateReleaseGate,
  preflightReleaseGate
} = require('../out/releaseGateSetup.js');
const { computeRelease, syncReleaseWaiverLedger } = require('../out/releaseGate.js');
const { appendReleaseGateHistory, readReleaseGateHistory } = require('../out/releaseGateHistory.js');
const { explainReleaseChecks } = require('../out/releaseGateReport.js');
const { integrate } = require('../out/integrate.js');

const evidence = {
  build: 'a'.repeat(64),
  tests: 'b'.repeat(64),
  scan: 'c'.repeat(64),
  fixes: 'd'.repeat(64)
};

function base(overrides = {}) {
  return {
    factsValid: true,
    buildOk: true,
    buildFresh: true,
    testState: 'executed',
    testTotal: 10,
    minTests: 10,
    eligible: 0,
    secrets: 0,
    critical: 0,
    high: 0,
    awaiting: 0,
    manual: 0,
    unavailableFix: 0,
    acceptedRisk: 0,
    cveEvidenceValid: true,
    jdkBlocked: 0,
    waivers: [],
    ...overrides
  };
}

function waiver(overrides = {}) {
  return {
    check: 'high',
    covers: ['jdk-blocked'],
    maxCount: 2,
    reasonCode: 'NO_FIX_AVAILABLE',
    control: 'FEATURE_DISABLED',
    owner: 'owner-a',
    approvedBy: 'approver-b',
    expiresAt: '2030-01-01T00:00:00.000Z',
    evidence,
    ...overrides
  };
}

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qc-gate-ux-'));
  try {
    fs.mkdirSync(path.join(root, '.quality-center'), { recursive: true });
    let init = initReleaseGate(root);
    assert.strictEqual(init.created, true);
    assert.strictEqual(init.config.enabled, false);
    assert.strictEqual(init.config.schemaVersion, '2');

    const again = initReleaseGate(root);
    assert.strictEqual(again.created, false, '已有配置不能被 init 覆盖');

    const hardCover = validateReleaseGateDocument({
      schemaVersion: '2',
      enabled: true,
      waivers: [waiver({ covers: ['critical'] })]
    });
    assert.ok(
      hardCover.errors.some((item) => item.code === 'waiver-covers-hard'),
      '硬检查不能被 covers 覆盖'
    );

    const unknown = validateReleaseGateDocument({
      schemaVersion: '2',
      enabled: true,
      waivers: [waiver({ check: 'not-a-check', covers: [] })]
    });
    assert.ok(unknown.errors.some((item) => item.code === 'waiver-check-unknown'));

    const good = validateReleaseGateDocument({
      schemaVersion: '2',
      enabled: true,
      waivers: [waiver()]
    });
    assert.strictEqual(good.errors.length, 0, JSON.stringify(good.errors));

    const config = {
      schemaVersion: '2',
      enabled: true,
      waivers: [waiver()]
    };
    fs.writeFileSync(
      path.join(root, '.quality-center', 'release-gate.json'),
      `${JSON.stringify(config, null, 2)}\n`,
      'utf8'
    );
    const validated = validateReleaseGate(root);
    assert.strictEqual(validated.ok, true, JSON.stringify(validated.errors));

    fs.mkdirSync(path.join(root, '.vscode'), { recursive: true });
    fs.writeFileSync(
      path.join(root, '.vscode', 'settings.json'),
      `${JSON.stringify({ 'qualityCenter.trivy.onlyFixed': true }, null, 2)}\n`,
      'utf8'
    );
    fs.writeFileSync(
      path.join(root, '.quality-center', 'build-result.json'),
      `${JSON.stringify({
        ok: true,
        gate: 'package',
        tests: { state: 'executed', total: 10, failures: 0, errors: 0 }
      }, null, 2)}\n`,
      'utf8'
    );
    fs.writeFileSync(
      path.join(root, '.quality-center', 'issues.json'),
      `${JSON.stringify({
        generatedAt: new Date().toISOString(),
        issues: [],
        scanSources: ['checkstyle', 'gitleaks', 'trivy', 'spotbugs', 'qcsec', 'astgrep'],
        scanMeta: { trivy: { onlyFixed: false, usedBuildArtifacts: true, dbFresh: true } }
      }, null, 2)}\n`,
      'utf8'
    );

    const preflight = await preflightReleaseGate(root);
    assert.strictEqual(preflight.ok, false);
    assert.ok(
      preflight.blockers.some((item) => item.code === 'trivy-only-fixed'),
      'onlyFixed=true 必须被预检拦下'
    );
    const fixed = await preflightReleaseGate(root, { fixSettings: true });
    assert.strictEqual(fixed.ok, true, JSON.stringify(fixed.blockers));
    const settings = JSON.parse(fs.readFileSync(path.join(root, '.vscode', 'settings.json'), 'utf8'));
    assert.strictEqual(settings['qualityCenter.trivy.onlyFixed'], false);

    const covered = computeRelease(
      base({ high: 2, jdkBlocked: 2, waivers: [waiver()], evidence, requireWaiverEvidence: true })
    );
    assert.strictEqual(covered.decision, 'WAIVER');
    assert.deepStrictEqual(covered.waived.map((item) => item.check).sort(), ['high', 'jdk-blocked']);
    assert.strictEqual(
      covered.waiverStates.filter((item) => item.status === 'applied').length,
      2,
      'covers 应产生两条独立生效状态'
    );
    const ledgerEvents = syncReleaseWaiverLedger(root, [waiver()], covered.waiverStates || []);
    assert.strictEqual(ledgerEvents.length, 2, '覆盖两项时应各写一条 granted');
    assert.deepStrictEqual(
      ledgerEvents.map((item) => item.check).sort(),
      ['high', 'jdk-blocked']
    );

    const history = appendReleaseGateHistory(root, covered);
    assert.ok(history, '首次历史应写入');
    const duplicate = appendReleaseGateHistory(root, covered);
    assert.strictEqual(duplicate, undefined, '同一 basis/evidence 不重复写');
    assert.strictEqual(readReleaseGateHistory(root, 10).length, 1);

    const explained = explainReleaseChecks(
      [
        {
          id: 'tests',
          label: '测试',
          status: 'fail',
          actual: 0,
          limit: 10,
          detail: '测试跳过',
          waivable: false
        }
      ],
      root
    );
    assert.ok(explained[0].remedy.command.includes(root));
    assert.ok(explained[0].remedy.action.includes('测试'));

    const ciRoot = path.join(root, 'ci');
    fs.mkdirSync(ciRoot, { recursive: true });
    const result = integrate(ciRoot, { mode: 'auto', check: false, ci: 'github' });
    const workflow = path.join(ciRoot, '.github', 'workflows', 'quality-center-gate.yml');
    assert.ok(fs.existsSync(workflow), '应生成 CI 工作流');
    assert.ok(fs.readFileSync(workflow, 'utf8').includes('ci gate . --json'));
    assert.ok(result.files.some((item) => item.file.includes('quality-center-gate.yml')));

    console.log('gate-ux: all assertions passed');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
