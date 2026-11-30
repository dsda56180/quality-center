const assert = require('assert');
const path = require('path');
const { scanFreshness } = require(path.join(__dirname, '..', 'out', 'scanFreshness.js'));

const fullScanAfterCompile = scanFreshness('compile');
assert.strictEqual(fullScanAfterCompile.cveEvidenceValid, false);
assert(fullScanAfterCompile.warning.includes('不能作为 CVE 验收证据'));

const emptyOnlyAfterCompile = scanFreshness('compile', []);
assert.strictEqual(emptyOnlyAfterCompile.cveEvidenceValid, false, 'empty only means full scan');

const trivyOnlyAfterCompile = scanFreshness('compile', ['trivy']);
assert.strictEqual(trivyOnlyAfterCompile.cveEvidenceValid, false);

const nonTrivyOnlyAfterCompile = scanFreshness('compile', ['checkstyle', 'spotbugs']);
assert.strictEqual(nonTrivyOnlyAfterCompile.cveEvidenceValid, true);
assert.strictEqual(nonTrivyOnlyAfterCompile.warning, undefined);

const fullScanAfterPackage = scanFreshness('package');
assert.strictEqual(fullScanAfterPackage.cveEvidenceValid, true);

const fullScanWithoutBuild = scanFreshness(undefined);
assert.strictEqual(fullScanWithoutBuild.cveEvidenceValid, true);

console.log('scan freshness: PASS');
