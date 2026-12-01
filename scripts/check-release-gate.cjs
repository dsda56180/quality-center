const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  computeRelease,
  readReleaseGateConfig,
  setReleaseGateEnabled
} = require('../out/releaseGate.js');

function base(overrides = {}) {
  return {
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

  setReleaseGateEnabled(root, true, 'test');
  config = readReleaseGateConfig(root);
  assert.strictEqual(config.value.enabled, true);
  assert.strictEqual(config.value.updatedBy, 'test');
  const file = path.join(root, '.quality-center', 'release-gate.json');
  assert.ok(fs.existsSync(file), '写入 release-gate.json');

  fs.writeFileSync(file, '{bad json', 'utf8');
  config = readReleaseGateConfig(root);
  assert.strictEqual(config.value.enabled, false, '坏文件按关闭处理');
  assert.ok(config.errors.length > 0);

  assert.strictEqual(computeRelease(base()).decision, 'PASS');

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

  console.log('release-gate: all assertions passed');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
