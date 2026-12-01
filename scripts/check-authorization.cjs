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

// T25：写穿与风险卡
const { previewAuthorization, applyAuthorization, revokeAuthorization, authorizationSummary, readRiskCards } = require(path.join(
  __dirname,
  '..',
  'out',
  'authorize.js'
));
const sprintRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'qc-auth-apply-'));
fs.mkdirSync(path.join(sprintRoot, '.quality-center', 'risk-cards'), { recursive: true });
fs.writeFileSync(
  path.join(sprintRoot, '.quality-center', 'upgrade-policy.json'),
  JSON.stringify(
    {
      schemaVersion: '1',
      runTests: true,
      buildGate: 'package',
      allowDependencyManagement: false,
      dependencyManagementAllowlist: ['existing:artifact']
    },
    null,
    2
  )
);
fs.writeFileSync(
  path.join(sprintRoot, '.quality-center', 'release-policy.json'),
  JSON.stringify({ minExecutedTests: 10, requireTests: true, maxManualItems: 0 }, null, 2)
);
fs.writeFileSync(
  path.join(sprintRoot, '.quality-center', 'risk-cards', 'R-POI-5X-01.json'),
  JSON.stringify(
    {
      riskId: 'R-POI-5X-01',
      level: 'P0',
      title: 'POI 跨大版本',
      change: 'poi-ooxml 3.17 → 5.4.0',
      failureMode: '导出 Excel 报 NoSuchMethodError',
      verification: ['导出冒烟通过']
    },
    null,
    2
  )
);
const applyDocument = base({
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
          compatEvidence: 'dependency:tree 无新增冲突；受影响 API 引用点已逐条核对'
        }
      ]
    },
    dependencyManagement: {
      mode: 'allow-list',
      packages: [{ packageName: 'com.baomidou:mybatis-plus', reason: '间接依赖 CVE，需要锁定版本' }]
    }
  },
  secrets: { mode: 'report-only', rotationConfirmedBy: 'daisd', rotationConfirmedAt: new Date().toISOString() },
  risks: {
    accepted: [
      {
        riskId: 'R-POI-5X-01',
        mitigation: '导出与导入各跑一次冒烟，失败即回滚',
        expiresAt: new Date(Date.now() + 3 * 24 * 3600 * 1000).toISOString()
      }
    ]
  }
});
const compatApi = require(path.join(__dirname, '..', 'out', 'compatibility.js'));
const compatEvidence = compatApi.writeCompatEvidence(
  sprintRoot,
  'org.apache.poi:poi-ooxml',
  '5.4.0',
  'dependency:tree 前后一致；POI 3.x/5.x 受影响 API 清单已逐条核对；导出导入各跑一次冒烟',
  'test'
);
assert.strictEqual(compatEvidence.ok, true, compatEvidence.error);
applyDocument.upgrade.crossLine.packages[0].evidenceId = compatEvidence.value.evidenceId;
const preview = previewAuthorization(sprintRoot, applyDocument);
assert.strictEqual(preview.ok, true, preview.errors.join('; '));
assert.strictEqual(fs.existsSync(path.join(sprintRoot, '.quality-center', 'authorization.json')), false, '预览不得写文件');
const noAck = applyAuthorization(sprintRoot, applyDocument);
assert.strictEqual(noAck.ok, false, '要求样本 diff 时未显式 ack 必须拒绝');
assert.match(noAck.errors.join('; '), /sample-ack/);
const missingCompat = applyDocument.upgrade.crossLine.packages[0].evidenceId;
delete applyDocument.upgrade.crossLine.packages[0].evidenceId;
const noCompat = applyAuthorization(sprintRoot, applyDocument, { sampleAck: true });
assert.strictEqual(noCompat.ok, false, 'cross-line 缺 evidenceId 必须拒绝');
assert.match(noCompat.errors.join('; '), /evidenceId/);
applyDocument.upgrade.crossLine.packages[0].evidenceId = missingCompat;
const applied = applyAuthorization(sprintRoot, applyDocument, { sampleAck: true });
assert.strictEqual(applied.ok, true, applied.errors.join('; '));
const boundAuth = JSON.parse(fs.readFileSync(path.join(sprintRoot, '.quality-center', 'authorization.json'), 'utf8'));
assert.ok(boundAuth.runId, '授权写入时必须绑定 runId，保证一授权一 run');
assert.ok(boundAuth.static.sampleDiffAckAt, '显式 sampleAck 后必须记录确认时间');

// T34：授权 → 工作队列 → 批次写回；只有 verified 且带证据才扣账
boundAuth.static.families.accepted = ['expose-internal'];
fs.writeFileSync(path.join(sprintRoot, '.quality-center', 'authorization.json'), JSON.stringify(boundAuth));
fs.writeFileSync(
  path.join(sprintRoot, '.quality-center', 'issues.json'),
  JSON.stringify({
    generatedAt: new Date().toISOString(),
    issues: [
      { source: 'spotbugs', severity: 'medium', file: path.join(sprintRoot, 'src/A.java'), line: 10, rule: 'EI_EXPOSE_REP', message: 'may expose internal representation' },
      { source: 'spotbugs', severity: 'medium', file: path.join(sprintRoot, 'src/B.java'), line: 20, rule: 'EI_EXPOSE_REP2', message: 'stores external mutable object' }
    ]
  })
);
const queueApi = require(path.join(__dirname, '..', 'out', 'workQueue.js'));
const sampleApi = require(path.join(__dirname, '..', 'out', 'sampleDiff.js'));
const samples = sampleApi.buildSampleDiffs(sprintRoot, ['expose-internal']);
assert.strictEqual(samples.length, 1, '接受的族必须生成样本');
assert.strictEqual(samples[0].items.length, 2, '样本最多 3 条，按实际数量截断');
const sampleFiles = sampleApi.writeSampleDiffFiles(sprintRoot, samples);
assert(fs.existsSync(path.join(sprintRoot, sampleFiles[0])), '样本 diff 必须落盘');
const queue = queueApi.buildWorkQueue(sprintRoot);
assert(queue && queue.items.length === 2, '授权族必须生成 2 条静态项');
assert.strictEqual(queue.batches.length, 1, '同族应合成 1 个批次');
const queueFile = queueApi.writeWorkQueue(sprintRoot, queue);
assert(fs.existsSync(queueFile), '队列要落盘');
assert.strictEqual(queueApi.recordBatchStart(sprintRoot, queue.batches[0].batchId), true, '批次首次推出要记 batch-start');
assert.strictEqual(
  queueApi.readWorkQueue(sprintRoot).batches[0].status,
  'running',
  'batch-start 后批次状态必须是 running'
);
const noEvidence = queueApi.recordBatchResult(sprintRoot, queue.batches[0].batchId, { status: 'verified' });
assert.strictEqual(noEvidence.ok, false, 'verified 不带证据必须拒绝');
const partial = queueApi.recordBatchResult(sprintRoot, queue.batches[0].batchId, {
  status: 'verified',
  evidence: ['部分完成'],
  items: [{ id: queue.batches[0].itemIds[0], status: 'failed' }]
});
assert.strictEqual(partial.queue.batches[0].status, 'failed', '有未 verified 项时整批必须降级 failed');
const done = queueApi.recordBatchResult(sprintRoot, queue.batches[0].batchId, {
  status: 'verified',
  evidence: ['mvn package 通过', '定向复扫 0 条']
});
assert.strictEqual(done.ok, true, done.error);
assert.strictEqual(queueApi.queueSummary(done.queue).remainingBatches, 0, 'verified 后队列必须清空');
const batchHistory = queueApi.readBatchResults(sprintRoot);
assert(batchHistory.length >= 2, '每次批次结果必须追加 batch-results.jsonl');
assert.strictEqual(batchHistory[batchHistory.length - 1].status, 'verified');
assert.strictEqual(queueApi.verifiedBatchItemCount(sprintRoot), 2, '终态 fixed 必须能从未被队列重建丢掉的历史里取回 2 项');
const authEvents = fs
  .readFileSync(path.join(sprintRoot, '.quality-center', 'authorization-events.jsonl'), 'utf8')
  .trim()
  .split(/\r?\n/)
  .map((line) => JSON.parse(line));
assert(authEvents.some((event) => event.event === 'authorization.batch-start'), '事件流必须有 batch-start');
assert(authEvents.some((event) => event.event === 'authorization.batch-result'), '事件流必须有 batch-result');
assert(authEvents.some((event) => event.event === 'authorization.bound' && event.runId), '授权写入即绑定 runId 必须有 bound 事件');

const policy = JSON.parse(fs.readFileSync(path.join(sprintRoot, '.quality-center', 'upgrade-policy.json'), 'utf8'));
assert.strictEqual(policy.runTests, false, '授权写穿 runTests');
assert.strictEqual(policy.allowDependencyManagement, false, '全局 DM 开关必须保持 false');
assert(policy.dependencyManagementAllowlist.includes('com.baomidou:mybatis-plus'));
assert(policy.dependencyManagementAllowlist.includes('existing:artifact'), '已有白名单必须保留');
const release = JSON.parse(fs.readFileSync(path.join(sprintRoot, '.quality-center', 'release-policy.json'), 'utf8'));
assert.strictEqual(release.maxManualItems, 0);
const decisions = JSON.parse(fs.readFileSync(path.join(sprintRoot, '.quality-center', 'rule-family-decisions.json'), 'utf8'));
assert.strictEqual(decisions.families[ruleFamilyIds()[0]].status, 'accepted');
assert.strictEqual(decisions.families[ruleFamilyIds()[0]].decidedBy, 'daisd');
const accepted = JSON.parse(fs.readFileSync(path.join(sprintRoot, '.quality-center', 'accepted-risks.json'), 'utf8'));
assert.strictEqual(accepted.risks[0].riskId, 'R-POI-5X-01');
assert.strictEqual(accepted.risks[0].acceptance.status, 'accepted');
assert.strictEqual(accepted.risks[0].acceptance.mitigation, '导出与导入各跑一次冒烟，失败即回滚');

const reloaded = auth.loadAuthorization(sprintRoot, { now });
assert.strictEqual(reloaded.status, 'active');
assert.strictEqual(reloaded.value.binding.policyFingerprint, auth.policyFingerprint(sprintRoot), '写穿后指纹必须重算');
const summary = authorizationSummary(reloaded.value);
assert(summary.includes('跨大版本'));
assert(summary.includes('poi-ooxml@5.4.0'));
assert(readRiskCards(sprintRoot).some((item) => item.riskId === 'R-POI-5X-01'));

const revokedOutcome = revokeAuthorization(sprintRoot, 'daisd');
assert.strictEqual(revokedOutcome.ok, true);
assert.strictEqual(auth.loadAuthorization(sprintRoot, { now }).status, 'revoked');

// 非 TTY 调用必须拒绝写授权
const { spawnSync } = require('child_process');
const cli = path.join(__dirname, '..', 'out', 'cli.js');
const missingFile = path.join(sprintRoot, 'authorization-template.json');
fs.writeFileSync(missingFile, JSON.stringify(applyDocument));
const nonTty = spawnSync(process.execPath, [cli, 'authorize', sprintRoot, '--file', missingFile], { encoding: 'utf8' });
assert.notStrictEqual(nonTty.status, 0, '非 TTY 不得写授权');
assert(/非交互调用禁止写授权/.test(nonTty.stderr), nonTty.stderr);

// T30：环境失败分类必须“声明 + 签名”同时成立
const { explainBuildFailure } = require(path.join(__dirname, '..', 'out', 'explain.js'));
const envRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'qc-auth-env-'));
fs.writeFileSync(path.join(envRoot, 'pom.xml'), '<project><modelVersion>4.0.0</modelVersion></project>');
fs.mkdirSync(path.join(envRoot, '.quality-center'), { recursive: true });
const envLog = `[ERROR] Tests run: 1, Failures: 1
[ERROR] WxControllerTest.getOpenId -- Failed to load ApplicationContext
[ERROR] Caused by: org.springframework.context.ApplicationContextException
[ERROR] Caused by: java.net.ConnectException: Connection refused
[ERROR] BUILD FAILURE`;
assert.strictEqual(explainBuildFailure(envRoot, envLog).kind, 'unknown', '未声明环境时不得自动归环境');
fs.writeFileSync(path.join(envRoot, '.quality-center', 'test-env.json'), JSON.stringify({ required: true, command: 'mvn -Dtest=WxControllerTest test' }));
assert.strictEqual(explainBuildFailure(envRoot, envLog).kind, 'environment', '声明后命中基础设施签名才归环境');
fs.writeFileSync(path.join(envRoot, '.quality-center', 'test-env.json'), JSON.stringify({ required: false }));
assert.strictEqual(explainBuildFailure(envRoot, envLog).kind, 'unknown', 'required=false 不得归环境');
// T35：跨线 companion 规则与 dependency:tree 版本解析
const compat = require(path.join(__dirname, '..', 'out', 'compatibility.js'));
assert.deepStrictEqual(compat.companionsFor('org.apache.poi:poi-ooxml'), ['org.apache.poi:poi']);
const expanded = compat.expandCompanionTargets([{ packageName: 'org.apache.poi:poi-ooxml', to: '5.4.0' }]);
assert.strictEqual(expanded.length, 2, 'poi-ooxml 必须展开 poi companion');
const tree = `[INFO] +- org.apache.poi:poi:jar:3.17:compile
[INFO] \\- org.apache.poi:poi-ooxml:jar:5.4.0:compile`;
assert.strictEqual(compat.resolvedVersion(tree, 'org.apache.poi:poi'), '3.17');
assert.strictEqual(compat.resolvedVersion(tree, 'org.apache.poi:poi-ooxml'), '5.4.0');

fs.rmSync(envRoot, { recursive: true, force: true });

// T33：同线有修复版本时必须优先同线，只有没有同线修复才允许跨线候选
const { pickFixedVersion } = require(path.join(__dirname, '..', 'out', 'suggest.js'));
assert.strictEqual(pickFixedVersion('4.1.0', ['4.1.5', '5.0.0']), '4.1.5', '同线有修复时不得直接跨大版本');
assert.strictEqual(pickFixedVersion('3.17', ['5.4.0']), '5.4.0', '无同线修复才允许跨线');

fs.rmSync(root, { recursive: true, force: true });
fs.rmSync(sprintRoot, { recursive: true, force: true });
console.log('check-authorization: ok');
