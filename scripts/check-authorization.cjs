const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const auth = require(path.join(__dirname, '..', 'out', 'authorization.js'));
const { ruleFamilyIds } = require(path.join(__dirname, '..', 'out', 'ruleFamilies.js'));

function base(overrides = {}) {
  const now = Date.now();
  return {
    schemaVersion: '1',
    authorizationId: 'auth-20261201-0915',
    status: 'active',
    grantedAt: new Date(now - 60 * 1000).toISOString(),
    grantedBy: 'daisd',
    expiresAt: new Date(now + 7 * 24 * 3600 * 1000).toISOString(),
    runId: null,
    terminalPolicy: 'report-and-finish',
    scopes: ['upgrade', 'code', 'static', 'secrets'],
    upgrade: {
      runTests: false,
      buildGate: 'package',
      crossLine: {
        mode: 'allow-list',
        packages: [
          {
            packageName: 'org.apache.poi:poi-ooxml',
            to: '5.4.0',
            riskId: 'R-POI-5X-01',
            compatEvidence: 'dependency:tree 前后一致；POI 3.x/5.x 受影响 API 清单已逐条核对'
          }
        ]
      },
      dependencyManagement: {
        mode: 'allow-list',
        packages: [{ packageName: 'com.baomidou:mybatis-plus', reason: '间接依赖 CVE，需要锁定版本' }]
      }
    },
    static: {
      families: { accepted: [ruleFamilyIds()[0]], rejected: [], manual: [] },
      maxBatch: 50,
      sampleDiffRequired: true
    },
    release: { maxManualItems: 0, requireTests: false },
    secrets: { mode: 'report-only', rotationConfirmedBy: null, rotationConfirmedAt: null },
    ...overrides
  };
}

const now = new Date();
const valid = auth.validateAuthorization(base(), { now });
assert.strictEqual(valid.ok, true, valid.errors.join('; '));
const value = valid.value;
assert.strictEqual(value.terminalPolicy, 'report-and-finish');
assert.strictEqual(value.oneRunOnly, true, 'oneRunOnly 默认 true');
assert.strictEqual(value.release.maxManualItems, 0, 'manual 阈值默认 0');
assert.strictEqual(value.static.sampleDiffRequired, true);
assert(auth.crossLineGranted(value, 'org.apache.poi:poi-ooxml', '5.4.0'));
assert(!auth.crossLineGranted(value, 'org.apache.poi:poi-ooxml', '4.1.2'), 'cross-line 必须精确匹配 to');
assert(!auth.crossLineGranted(value, 'org.apache.poi:poi', '5.4.0'), 'cross-line 必须精确匹配包名');
assert(auth.dependencyManagementGranted(value, 'com.baomidou:mybatis-plus'));
assert(!auth.dependencyManagementGranted(value, 'org.apache.poi:poi-ooxml'));
assert.strictEqual(auth.familyGrantFor(value, ruleFamilyIds()[0]), 'accepted');

function expectFail(patch, pattern, label) {
  const result = auth.validateAuthorization(base(patch), { now });
  assert.strictEqual(result.ok, false, `${label}: 应拒绝`);
  assert(
    result.errors.some((item) => pattern.test(item)),
    `${label}: 错误信息应命中 ${pattern}，实际 ${result.errors.join(' | ')}`
  );
}

expectFail({ expiresAt: undefined }, /expiresAt/, '缺 expiresAt');
expectFail({ expiresAt: new Date(Date.now() + 31 * 24 * 3600 * 1000).toISOString() }, /30 天/, '超过 30 天');
expectFail({ grantedBy: '' }, /grantedBy/, '缺授权人');
expectFail(
  {
    upgrade: {
      crossLine: {
        mode: 'allow-list',
        packages: [{ packageName: 'org.apache.poi:poi-ooxml', to: '5.4.0', riskId: 'R-POI-5X-01', compatEvidence: 'mvn -DskipTests package 通过' }]
      },
      dependencyManagement: { mode: 'allow-list', packages: [] }
    }
  },
  /只写了构建通过/,
  '弱兼容证据'
);
expectFail(
  {
    upgrade: {
      crossLine: { mode: 'allow-list', packages: [] },
      dependencyManagement: { mode: 'allow-list', packages: [{ packageName: 'com.baomidou:mybatis-plus' }] }
    }
  },
  /reason/,
  'DM 缺原因'
);
expectFail(
  {
    static: { families: { accepted: ['family-does-not-exist'], rejected: [], manual: [] } },
    upgrade: { crossLine: { mode: 'allow-list', packages: [] }, dependencyManagement: { mode: 'allow-list', packages: [] } }
  },
  /未知族/,
  '未知族'
);
expectFail(
  {
    upgrade: { crossLine: { mode: 'all', packages: [] }, dependencyManagement: { mode: 'allow-list', packages: [] } }
  },
  /allow-list/,
  'crossLine 通配模式'
);
expectFail(
  {
    upgrade: { crossLine: { mode: 'allow-list', packages: [] }, dependencyManagement: { mode: 'allow', packages: [] } }
  },
  /allow-list/,
  'DM 全局开关'
);
expectFail(
  {
    secrets: { mode: 'report-only', rotationConfirmedBy: 'daisd', rotationConfirmedAt: null }
  },
  /同时填写/,
  '密钥确认只填一半'
);
expectFail(
  {
    risks: { accepted: [{ riskId: 'R-POI-5X-01', mitigation: '停机窗口验证兼容', expiresAt: new Date(Date.now() + 45 * 24 * 3600 * 1000).toISOString() }] }
  },
  /30 天/, 
  '风险预接受超过 30 天'
);
expectFail(
  {
    runId: 123
  },
  /runId/,
  'runId 类型错误'
);
expectFail(
  {
    terminalPolicy: 'finish-anyway'
  },
  /terminalPolicy/,
  '未知终态策略'
);
// upgrade.runTests 可省略（表示沿用 policy），但显式给了错误类型必须拒绝
const badRunTests = auth.validateAuthorization(
  base({
    upgrade: {
      runTests: 'false',
      crossLine: { mode: 'allow-list', packages: [] },
      dependencyManagement: { mode: 'allow-list', packages: [] }
    }
  }),
  { now }
);
assert.strictEqual(badRunTests.ok, false);
assert(badRunTests.errors.some((item) => item.includes('runTests')));

const strict = auth.validateAuthorization(
  base({
    risks: { accepted: [{ riskId: 'R-UNKNOWN-01', mitigation: '先做冒烟验证', expiresAt: new Date(Date.now() + 3 * 24 * 3600 * 1000).toISOString() }] }
  }),
  { now, strictRiskCards: true, knownRiskIds: [] }
);
assert.strictEqual(strict.ok, false);
assert(strict.errors.some((item) => item.includes('未落卡')));

// 生命周期与指纹
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qc-auth-'));
fs.mkdirSync(path.join(root, '.quality-center'), { recursive: true });
const fingerprint = auth.policyFingerprint(root);
fs.writeFileSync(path.join(root, '.quality-center', 'upgrade-policy.json'), '{"runTests":false}\n');
const changedFingerprint = auth.policyFingerprint(root);
assert.notStrictEqual(fingerprint, changedFingerprint, '策略文件变化必须改变指纹');

const activated = auth.validateAuthorization(
  base({ binding: { policyFingerprint: changedFingerprint }, expiresAt: new Date(Date.now() + 2 * 24 * 3600 * 1000).toISOString() }),
  { now }
);
assert.strictEqual(activated.ok, true);
auth.writeAuthorization(root, activated.value);
const loaded = auth.loadAuthorization(root, { now });
assert.strictEqual(loaded.status, 'active');

fs.writeFileSync(path.join(root, '.quality-center', 'release-policy.json'), '{"maxManualItems":10}\n');
const drifted = auth.loadAuthorization(root, { now });
assert.strictEqual(drifted.status, 'invalid');
assert.strictEqual(drifted.fingerprintMismatch, true, '指纹不符必须单独标记');

const expired = auth.loadAuthorization(root, { now: new Date(Date.now() + 8 * 24 * 3600 * 1000) });
assert.strictEqual(expired.status, 'expired', '过期优先于指纹漂移判定');

const revokedValue = { ...activated.value, status: 'revoked', binding: {} };
auth.writeAuthorization(root, revokedValue);
assert.strictEqual(auth.loadAuthorization(root, { now }).status, 'revoked');

auth.writeAuthorization(root, activated.value);
const bound = auth.bindAuthorizationRun(root, activated.value, 'run-A');
assert.strictEqual(bound.ok, true);
const conflict = auth.bindAuthorizationRun(root, bound.value, 'run-B');
assert.strictEqual(conflict.ok, false, '一授权一 run 不能换绑');
const consumed = auth.consumeAuthorization(root, bound.value);
assert.strictEqual(consumed.status, 'consumed');
assert.strictEqual(auth.loadAuthorization(root, { now }).status, 'consumed');
assert.strictEqual(auth.loadAuthorization(path.join(root, 'missing'), { now }).exists, false);

fs.rmSync(root, { recursive: true, force: true });
console.log('check-authorization: ok');
