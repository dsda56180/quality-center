const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  computeRelease,
  readReleaseGateConfig,
  setReleaseGateEnabled,
  syncReleaseWaiverLedger
} = require('../out/releaseGate.js');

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
    maxCount: 2,
    reasonCode: 'NO_FIX_AVAILABLE',
    control: 'FEATURE_DISABLED',
    owner: 'owner-a',
    approvedBy: 'approver-b',
    expiresAt: '2030-01-01T00:00:00.000Z',
    ...overrides
  };
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qc-release-gate-'));
try {
  let config = readReleaseGateConfig(root);
  assert.strictEqual(config.exists, false);
  assert.strictEqual(config.value.enabled, false, '默认必须关闭');
  assert.strictEqual(config.value.schemaVersion, '2', '默认配置为 v2');

  setReleaseGateEnabled(root, true, 'test');
  config = readReleaseGateConfig(root);
  assert.strictEqual(config.value.enabled, true);
  assert.strictEqual(config.value.updatedBy, 'test');
  const file = path.join(root, '.quality-center', 'release-gate.json');
  assert.ok(fs.existsSync(file), '写入 release-gate.json');
  assert.strictEqual(config.value.schemaVersion, '2', '切换后写 v2');

  fs.writeFileSync(file, JSON.stringify({ schemaVersion: '1', enabled: true, waivers: [] }), 'utf8');
  config = readReleaseGateConfig(root);
  assert.strictEqual(config.value.schemaVersion, '1', '旧 v1 配置仍可读');
  assert.strictEqual(config.value.enabled, true);

  fs.writeFileSync(file, JSON.stringify({ schemaVersion: '3', enabled: true, waivers: [] }), 'utf8');
  config = readReleaseGateConfig(root);
  assert.strictEqual(config.value.enabled, false, '未知版本按关闭处理');

  fs.writeFileSync(file, '{bad json', 'utf8');
  config = readReleaseGateConfig(root);
  assert.strictEqual(config.value.enabled, false, '坏文件按关闭处理');
  assert.ok(config.errors.length > 0);

  assert.strictEqual(computeRelease(base()).decision, 'PASS');

  const noFacts = computeRelease(base({ factsValid: false }));
  assert.strictEqual(noFacts.decision, 'DENY', '缺少未过滤事实必须 DENY');
  assert.strictEqual(noFacts.checks.find((item) => item.id === 'facts').status, 'fail');
  assert.ok(noFacts.whyNotPass.some((item) => item.includes('gateFacts')));

  const cvePartial = computeRelease(
    base({ cveEvidenceValid: false, cveEvidenceDetail: 'Trivy 仍只统计有修复版本的 CVE' })
  );
  assert.ok(cvePartial.whyNotPass.some((item) => item.includes('onlyFixed') || item.includes('修复版本')));

  const denyHigh = computeRelease(base({ high: 2 }));
  assert.strictEqual(denyHigh.decision, 'DENY');
  assert.ok(denyHigh.whyNotPass.some((item) => item.includes('High')));

  const waiverHigh = computeRelease(base({ high: 2, waivers: [waiver()] }));
  assert.strictEqual(waiverHigh.decision, 'WAIVER');
  assert.strictEqual(waiverHigh.checks.find((item) => item.id === 'high').status, 'waived');
  assert.strictEqual(waiverHigh.waived[0].approvedBy, 'approver-b');

  const expired = computeRelease(
    base({ high: 2, waivers: [waiver({ expiresAt: '2020-01-01T00:00:00.000Z' })] })
  );
  assert.strictEqual(expired.decision, 'DENY');
  assert.ok(expired.whyNotPass.some((item) => item.includes('已过期')));

  const samePerson = computeRelease(
    base({ high: 2, waivers: [waiver({ approvedBy: 'owner-a' })] })
  );
  assert.strictEqual(samePerson.decision, 'DENY');
  assert.ok(samePerson.whyNotPass.some((item) => item.includes('不同的人')));

  const lowMax = computeRelease(
    base({ high: 2, waivers: [waiver({ maxCount: 1 })] })
  );
  assert.strictEqual(lowMax.decision, 'DENY');
  assert.ok(lowMax.whyNotPass.some((item) => item.includes('maxCount')));

  const critical = computeRelease(base({ critical: 1, waivers: [waiver({ check: 'critical' })] }));
  assert.strictEqual(critical.decision, 'DENY');
  assert.strictEqual(critical.checks.find((item) => item.id === 'critical').status, 'fail');

  const noTests = computeRelease(base({ testState: 'skipped', testTotal: 0 }));
  assert.strictEqual(noTests.decision, 'DENY');
  assert.strictEqual(noTests.checks.find((item) => item.id === 'tests').status, 'fail');

  const staleBuild = computeRelease(base({ buildFresh: false }));
  assert.strictEqual(staleBuild.decision, 'DENY');
  assert.strictEqual(staleBuild.checks.find((item) => item.id === 'build-fresh').status, 'fail');

  const manual = computeRelease(
    base({ manual: 3, waivers: [waiver({ check: 'manual', maxCount: 3, reasonCode: 'TEST_ONLY' })] })
  );
  assert.strictEqual(manual.decision, 'WAIVER');

  const cveStale = computeRelease(base({ cveEvidenceValid: false }));
  assert.strictEqual(cveStale.decision, 'DENY');
  assert.strictEqual(cveStale.checks.find((item) => item.id === 'cve-fresh').status, 'fail');
  assert.ok(cveStale.whyNotPass.some((item) => item.includes('Trivy')));

  const jdkDenied = computeRelease(base({ jdkBlocked: 2 }));
  assert.strictEqual(jdkDenied.decision, 'DENY');
  assert.strictEqual(jdkDenied.checks.find((item) => item.id === 'jdk-blocked').status, 'fail');
  const jdkWaived = computeRelease(
    base({
      jdkBlocked: 2,
      waivers: [waiver({ check: 'jdk-blocked', reasonCode: 'PLATFORM_BLOCKED' })]
    })
  );
  assert.strictEqual(jdkWaived.decision, 'WAIVER');

  const v2NoEvidence = computeRelease(
    base({ high: 2, waivers: [waiver()], evidence, requireWaiverEvidence: true })
  );
  assert.strictEqual(v2NoEvidence.decision, 'DENY');
  assert.ok(v2NoEvidence.whyNotPass.some((item) => item.includes('必须带 evidence')));

  const v2Mismatch = computeRelease(
    base({
      high: 2,
      waivers: [waiver({ evidence: { ...evidence, scan: 'e'.repeat(64) } })],
      evidence,
      requireWaiverEvidence: true
    })
  );
  assert.strictEqual(v2Mismatch.decision, 'DENY');
  assert.ok(v2Mismatch.whyNotPass.some((item) => item.includes('证据已变化')));

  const v2Match = computeRelease(
    base({ high: 2, waivers: [waiver({ evidence })], evidence, requireWaiverEvidence: true })
  );
  assert.strictEqual(v2Match.decision, 'WAIVER');
  assert.strictEqual(v2Match.waiverStates[0].status, 'applied');
  assert.deepStrictEqual(v2Match.evidence, evidence);

  const unused = computeRelease(
    base({ high: 0, waivers: [waiver({ evidence })], evidence, requireWaiverEvidence: true })
  );
  assert.strictEqual(unused.decision, 'PASS');
  assert.strictEqual(unused.waiverStates[0].status, 'unused');

  // 台账只写状态变化：granted → invalidated → revoked
  const waiverWithEvidence = waiver({ evidence });
  const stateId = computeRelease(
    base({ high: 2, waivers: [waiverWithEvidence], evidence, requireWaiverEvidence: true })
  ).waiverStates[0].id;
  const granted = syncReleaseWaiverLedger(
    root,
    [waiverWithEvidence],
    [{ id: stateId, check: 'high', status: 'applied' }]
  );
  assert.strictEqual(granted.length, 1);
  assert.strictEqual(granted[0].event, 'granted');
  const grantedAgain = syncReleaseWaiverLedger(
    root,
    [waiverWithEvidence],
    [{ id: stateId, check: 'high', status: 'applied' }]
  );
  assert.strictEqual(grantedAgain.length, 0, '重复 finalize 不重复写 granted');
  const invalidated = syncReleaseWaiverLedger(
    root,
    [waiverWithEvidence],
    [{ id: stateId, check: 'high', status: 'invalid', reason: '证据已变化' }]
  );
  assert.strictEqual(invalidated[0].event, 'invalidated');
  const revoked = syncReleaseWaiverLedger(root, [], []);
  assert.strictEqual(revoked[0].event, 'revoked');
  const ledgerFile = path.join(root, '.quality-center', 'release-waiver-ledger.jsonl');
  assert.strictEqual(fs.readFileSync(ledgerFile, 'utf8').trim().split(/\r?\n/).length, 3);

  console.log('release-gate: all assertions passed');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
