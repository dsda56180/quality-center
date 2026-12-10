#!/usr/bin/env node
/**
 * 一本账检查：确定「保留」是一等公民、撤销能回来、到期会自动失效、
 * 并且分类结果与扫描条数严格守恒（不多也不少，避免数字又各说各话）。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  buildLedger,
  briefLedger,
  addRetentionDecision,
  revokeRetentionDecision,
  readRetentionDecisions
} = require('../out/ledger.js');

function issue(over) {
  return {
    source: 'spotbugs',
    severity: 'medium',
    rule: 'EI_EXPOSE_REP2',
    message: 'x',
    file: '/repo/src/main/java/A.java',
    line: 10,
    ...over
  };
}

const base = [
  issue({ rule: 'EI_EXPOSE_REP' }),
  issue({ rule: 'EI_EXPOSE_REP2' }),
  issue({ rule: 'CRLF_INJECTION_LOGS' }),
  issue({ rule: 'SIC_INNER_SHOULD_BE_STATIC_ANON' }),
  issue({ rule: 'SPRING_ENDPOINT' }),
  issue({ source: 'gitleaks', rule: 'generic-api-key' }),
  issue({ rule: 'NM_FIELD_NAMING_CONVENTION' })
];

const decisions = {
  'expose-internal': { status: 'accepted' },
  'log-crlf': { status: 'accepted' }
};

const withoutRetention = buildLedger({
  issues: base,
  familyDecisions: decisions,
  retention: [],
  authorizedFamilies: ['expose-internal', 'log-crlf', 'inner-anon-static'],
  hasAuthorization: true
});
// 守恒：所有档加起来必须等于扫描条数
const sum = (totals) => Object.values(totals).reduce((a, b) => a + b, 0);
assert.strictEqual(sum(withoutRetention.totals), base.length, '各档合计必须等于扫描条数');
assert.strictEqual(withoutRetention.totals.eligible, 4, '未保留时 expose/log-crlf/inner-anon 都算可执行');
assert.strictEqual(withoutRetention.totals.informational, 1, 'SPRING_ENDPOINT 是信息项');
assert.strictEqual(withoutRetention.totals.external, 1, '密钥走独立流程，不能混进人工');
assert.strictEqual(withoutRetention.totals.manual, 1, 'backlog 规则算人工');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qc-ledger-'));
const root = tmp;
fs.mkdirSync(path.join(root, '.quality-center'), { recursive: true });

const added = addRetentionDecision(root, {
  scope: 'family',
  target: 'expose-internal',
  count: 2,
  reason: '只修安全类型，嵌套 DTO 防御性拷贝会改语义，保留不改',
  decidedBy: 'user'
});
assert.strictEqual(added.ok, true, '保留决定应能写入');

const rejected = addRetentionDecision(root, {
  scope: 'family',
  target: 'not-a-family',
  count: 1,
  reason: '这一族我们决定先不动，等后续版本再统一处理',
  decidedBy: 'user'
});
assert.strictEqual(rejected.ok, false, '未知规则族不能写进账本');
assert(/未知规则族/.test(rejected.error), '错误要说清是哪一步不对');

const tooShort = addRetentionDecision(root, { scope: 'rule', target: 'EI_EXPOSE_REP', reason: '不用', decidedBy: 'user' });
assert.strictEqual(tooShort.ok, false, '没有依据的保留必须被拒：保留不能变成藏问题');
assert(/依据/.test(tooShort.error), '要提示补依据');

const withRetention = buildLedger({
  issues: base,
  familyDecisions: decisions,
  retention: readRetentionDecisions(root),
  authorizedFamilies: ['expose-internal', 'log-crlf', 'inner-anon-static'],
  hasAuthorization: true
});
assert.strictEqual(withRetention.totals.retained, 2, '保留项应落到 retained');
assert.strictEqual(withRetention.totals.eligible, 2, '保留后只剩 log-crlf 与 inner-anon 可执行');
const exposeRow = withRetention.families.find((row) => row.id === 'expose-internal');
assert.strictEqual(exposeRow.retained, 2, '族行要能看出保留了多少');
assert(/防御性拷贝/.test(exposeRow.retainedReason), '族行必须带保留依据，不能只剩数字');

const revoked = revokeRetentionDecision(root, { scope: 'family', target: 'expose-internal', decidedBy: 'user' });
assert.strictEqual(revoked.ok, true, '撤销应成功');
const afterRevoke = buildLedger({
  issues: base,
  familyDecisions: decisions,
  retention: readRetentionDecisions(root),
  authorizedFamilies: ['expose-internal', 'log-crlf', 'inner-anon-static'],
  hasAuthorization: true
});
assert.strictEqual(afterRevoke.totals.retained, 0, '撤销后不能再算保留');
assert.strictEqual(afterRevoke.totals.eligible, 4, '撤销后应回到可执行');

// 到期自动失效：保留不能变成永久豁免
const expired = addRetentionDecision(root, {
  scope: 'rule',
  target: 'CRLF_INJECTION_LOGS',
  count: 1,
  reason: '异常对象当日志参数，保留堆栈优先',
  decidedBy: 'user',
  reviewBy: '2000-01-01'
});
assert.strictEqual(expired.ok, true);
const afterExpire = buildLedger({
  issues: base,
  familyDecisions: decisions,
  retention: readRetentionDecisions(root),
  authorizedFamilies: ['expose-internal', 'log-crlf', 'inner-anon-static'],
  hasAuthorization: true
});
assert.strictEqual(afterExpire.totals.retained, 0, '到期的保留必须自动回到可执行');

fs.rmSync(tmp, { recursive: true, force: true });

// 摘要必须与账本逐项对得上：AI 拿到的是这份摘要，它一旦偏离账本，
// 下一轮又会把“已保留”当成“未处理”，nfdh 那 30 轮 blocked 就是这么来的。
const briefSource = buildLedger({
  issues: base,
  familyDecisions: decisions,
  retention: [
    {
      id: 'ret-family-expose-internal',
      scope: 'family',
      target: 'expose-internal',
      count: 2,
      reason: '只修安全类型，嵌套 DTO 防御性拷贝会改语义，保留不改',
      decidedBy: 'user',
      decidedAt: new Date().toISOString(),
      status: 'active'
    }
  ],
  authorizedFamilies: ['expose-internal', 'log-crlf', 'inner-anon-static'],
  hasAuthorization: true
});
const brief = briefLedger(briefSource, { retention: [] });
assert.strictEqual(brief.actionable, briefSource.totals.eligible, '摘要里的可执行数必须等于账本');
assert.strictEqual(brief.retained, briefSource.totals.retained, '摘要里的保留数必须等于账本');
assert.strictEqual(brief.awaiting, briefSource.totals['awaiting-authorization'], '摘要里的待授权数必须等于账本');
assert.strictEqual(brief.manual, briefSource.totals.manual, '摘要里的人工数必须等于账本');
assert.strictEqual(brief.informational, briefSource.totals.informational, '信息项必须单列，不能混进欠账');
assert(
  brief.retainedFamilies.some((row) => row.id === 'expose-internal' && /防御性拷贝/.test(String(row.reason ?? ''))),
  '保留族必须带依据：只说“已保留”等于没说'
);
assert(
  brief.byFamily.every((row) => row.eligible + row.awaiting + row.manual > 0),
  '摘要不该把没有欠账的族铺出来'
);
console.log('一本账检查通过：保留/撤销/到期/守恒/依据/摘要一致');
