const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { buildRuleFamilies, buildRuleFamilyBacklog, RULE_FAMILY_TABLE, isRuleFamilyId, ruleFamilyIds } = require(path.join(
  __dirname,
  '..',
  'out',
  'ruleFamilies.js'
));
const { applyRuleFamilyDecision, readRuleFamilyDecisions } = require(path.join(
  __dirname,
  '..',
  'out',
  'ruleFamilyState.js'
));

const issues = [
  { source: 'spotbugs', severity: 'info', rule: 'SPRING_ENDPOINT', message: 'marker' },
  ...Array.from({ length: 3 }, (_, i) => ({
    source: 'spotbugs',
    severity: 'medium',
    rule: 'SE_NO_SERIALVERSIONID',
    message: `serial ${i}`
  })),
  { source: 'spotbugs', severity: 'high', rule: 'EI_EXPOSE_REP2', message: 'expose' },
  { source: 'spotbugs', severity: 'high', rule: 'CRLF_INJECTION_LOGS', message: 'log' },
  { source: 'spotbugs', severity: 'low', rule: 'NEW_UNKNOWN_RULE', message: 'unknown' },
  { source: 'trivy', severity: 'high', rule: 'CVE-2020-1', message: 'cve', packageName: 'a:b' }
];

const families = buildRuleFamilies(issues);
const byId = Object.fromEntries(families.map((item) => [item.id, item]));
assert.strictEqual(byId['endpoint-marker'].count, 1);
assert.strictEqual(byId['endpoint-marker'].action, 'informational');
assert.strictEqual(byId['serial-version'].count, 3);
assert.strictEqual(byId['serial-version'].action, 'batch-confirm');
assert.strictEqual(byId['expose-internal'].action, 'batch-confirm');
assert.strictEqual(byId['log-crlf'].action, 'batch-auto');
assert(families.every((item) => item.shadow === true), 'all families must start in shadow mode');
assert(!byId['cve-2020-1'], 'CVE must not enter static rule family table');

const backlog = buildRuleFamilyBacklog(issues);
assert.strictEqual(backlog.length, 1);
assert.strictEqual(backlog[0].source, 'spotbugs');
assert.strictEqual(backlog[0].count, 1);
assert(backlog[0].rules.includes('NEW_UNKNOWN_RULE'));

const topRules = [
  'SPRING_ENDPOINT',
  'SE_NO_SERIALVERSIONID',
  'EI_EXPOSE_REP',
  'EI_EXPOSE_REP2',
  'CRLF_INJECTION_LOGS',
  'SIC_INNER_SHOULD_BE_STATIC_ANON',
  'NP_NULL_ON_SOME_PATH_FROM_RETURN_VALUE',
  'IMPROPER_UNICODE',
  'BEAN_PROPERTY_INJECTION',
  'REC_CATCH_EXCEPTION'
];
const tableRules = RULE_FAMILY_TABLE.flatMap((item) => item.rules);
assert(topRules.every((rule) => tableRules.includes(rule)), `missing rules: ${topRules.filter((rule) => !tableRules.includes(rule))}`);

const { chooseBuildGate } = require(path.join(__dirname, '..', 'out', 'agentOps.js'));
assert.strictEqual(chooseBuildGate('package', { state: 'partial', appliedCount: 1 }), 'compile');
assert.strictEqual(chooseBuildGate('package', { state: 'partial', appliedCount: 2 }), 'compile');
assert.strictEqual(chooseBuildGate('package', { state: 'partial', appliedCount: 3 }), 'package');
assert.strictEqual(chooseBuildGate('package', { state: 'partial', appliedCount: 6 }), 'package');
assert.strictEqual(chooseBuildGate('package', { state: 'partial', appliedCount: 12 }, 4), 'compile');
assert.strictEqual(chooseBuildGate('package', { state: 'applied', appliedCount: 18 }, 5), 'compile');
assert.strictEqual(chooseBuildGate('package', { state: 'applied', appliedCount: 4 }), 'package');
assert.strictEqual(chooseBuildGate('package', undefined), 'package');

// 写入校验：只接受规则表里的 familyId；backlog 规则名与未知 ID 不落盘
assert(isRuleFamilyId('endpoint-marker'), 'known family id must pass validation');
assert(!isRuleFamilyId('NEW_UNKNOWN_RULE'), 'backlog rule name must not be treated as a family');
assert(ruleFamilyIds().length === RULE_FAMILY_TABLE.length);

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'qc-rule-family-'));
try {
  const okCall = applyRuleFamilyDecision(tmpRoot, 'endpoint-marker', 'manual', { decidedBy: 'verify' });
  assert(okCall.ok, 'known family decision must be written');
  assert.strictEqual(readRuleFamilyDecisions(tmpRoot)['endpoint-marker'].status, 'manual');

  const beforeUnknown = fs.readFileSync(path.join(tmpRoot, '.quality-center', 'rule-family-decisions.json'), 'utf8');
  const unknown = applyRuleFamilyDecision(tmpRoot, 'NEW_UNKNOWN_RULE', 'rejected');
  assert(!unknown.ok, 'unknown family id must be rejected');
  assert(unknown.validFamilyIds.includes('endpoint-marker'), 'rejection must return valid family ids');
  const afterUnknown = fs.readFileSync(path.join(tmpRoot, '.quality-center', 'rule-family-decisions.json'), 'utf8');
  assert.strictEqual(beforeUnknown, afterUnknown, 'unknown family id must not write the decision file');

  const badStatus = applyRuleFamilyDecision(tmpRoot, 'endpoint-marker', 'ignored');
  assert(!badStatus.ok, 'unknown status must be rejected');
  assert.strictEqual(
    Object.keys(readRuleFamilyDecisions(tmpRoot)).length,
    1,
    'invalid status must not add or overwrite decisions'
  );
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}

console.log('rule families + build checkpoints: PASS');
