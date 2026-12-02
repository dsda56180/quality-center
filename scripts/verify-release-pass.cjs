const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const repo = path.resolve(__dirname, '..');
const root = path.join(repo, 'fixtures', 'release-pass');
const cli = path.join(repo, 'out', 'cli.js');
const data = path.join(root, '.quality-center');
const generated = [
  'issues.json',
  'report.md',
  'report.sarif',
  'build-result.json',
  'final-report.json',
  'final-report.md',
  'run-state.json',
  'events.jsonl',
  'mcp-calls.jsonl',
  'scan-baseline.json',
  'scan-digest.json',
  'build.log'
];

let passed = 0;
let failed = 0;
function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    console.log(`  ✓ ${name}`);
  } else {
    failed += 1;
    console.error(`  ✗ ${name}${detail ? `\n    ${detail}` : ''}`);
  }
}

function run(args) {
  const result = spawnSync(process.execPath, args, {
    cwd: repo,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    shell: false
  });
  return {
    code: result.status,
    stdout: result.stdout || '',
    stderr: result.stderr || ''
  };
}

fs.rmSync(path.join(root, 'target'), { recursive: true, force: true });
fs.rmSync(path.join(data, 'scans'), { recursive: true, force: true });
for (const name of generated) {
  fs.rmSync(path.join(data, name), { force: true });
}

console.log('quality-center 真实 PASS 夹具 · fixtures/release-pass');

const build = run([cli, 'build', root, '--json']);
const buildResult = JSON.parse(build.stdout.slice(build.stdout.indexOf('{')));
const savedBuild = JSON.parse(fs.readFileSync(path.join(data, 'build-result.json'), 'utf8'));
check('真实 Maven 构建成功', build.code === 0 && buildResult.ok === true, JSON.stringify(buildResult));
check(
  '真实 JUnit 用例执行 10 个且零失败',
  savedBuild.tests?.state === 'executed' &&
    savedBuild.tests?.total === 10 &&
    savedBuild.tests?.failures === 0 &&
    savedBuild.tests?.errors === 0,
  JSON.stringify(savedBuild.tests)
);

const scan = run([cli, 'scan', root, '--json', '--detail', 'summary']);
const scanResult = JSON.parse(scan.stdout.slice(scan.stdout.indexOf('{')));
check('六路扫描零问题', scan.code === 0 && scanResult.summary?.total === 0, JSON.stringify(scanResult.summary));
check('扫描无错误/无跳过', (scanResult.errors || []).length === 0 && (scanResult.skipped || []).length === 0);

const finalize = require(path.join(repo, 'out', 'finalize.js'));
const final = finalize.finalizeRun(root, { eligibleRemaining: 0 });
check('finalize 收尾完成', final.status === 'completed' && final.ok === true, JSON.stringify(final.status));
check('发布就绪度为 ready', final.readiness?.level === 'ready' && (final.readiness?.blockers || []).length === 0);
check(
  '生产准入为 PASS',
  final.release?.decision === 'PASS' && (final.release?.whyNotPass || []).length === 0,
  JSON.stringify(final.release)
);
const checks = final.release?.checks || [];
check(
  '14 项硬/可豁免检查全部通过',
  checks.length === 14 && checks.every((item) => item.status === 'pass'),
  JSON.stringify(checks.filter((item) => item.status !== 'pass'))
);
check(
  '生产准入使用 schemaVersion=2',
  final.release?.schemaVersion === '2'
);
check(
  '四类证据指纹齐全',
  ['build', 'tests', 'scan', 'fixes'].every(
    (key) => typeof final.release?.evidence?.[key] === 'string' && final.release.evidence[key].length >= 32
  ),
  JSON.stringify(final.release?.evidence)
);
check(
  'CVE 证据新鲜度检查通过',
  checks.find((item) => item.id === 'cve-fresh')?.status === 'pass'
);
check(
  '门禁计数来自未过滤事实',
  checks.find((item) => item.id === 'facts')?.status === 'pass' &&
    Boolean(final.current?.gateFacts?.rawBySeverity)
);
check(
  '构建产物已绑定 sha256',
  typeof savedBuild.artifactDigest === 'string' &&
    savedBuild.artifactDigest.length === 64 &&
    Array.isArray(savedBuild.artifacts) &&
    savedBuild.artifacts.every((item) => item.sha256?.length === 64)
);
check(
  'Trivy 全量扫描且漏洞库新鲜',
  final.current?.scanMeta?.trivy?.onlyFixed === false &&
    final.current?.scanMeta?.trivy?.usedBuildArtifacts === true &&
    final.current?.scanMeta?.trivy?.dbFresh === true
);
check(
  'release 登记扫描输入，可复核时效',
  Boolean(final.release?.basis?.inputs?.pomHash)
);
check(
  '测试检查使用真实执行结果 executed/10',
  checks.find((item) => item.id === 'tests')?.actual === 'executed/10'
);
check(
  '构建新鲜度检查通过',
  checks.find((item) => item.id === 'build-fresh')?.status === 'pass'
);

const cliGate = run([cli, 'release-gate', root, '--json', '--require-pass']);
const cliGateResult = JSON.parse(cliGate.stdout.slice(cliGate.stdout.indexOf('{')));
check(
  'CLI --require-pass 读取 PASS 且退出 0',
  cliGate.code === 0 && cliGateResult.decision === 'PASS',
  JSON.stringify({ code: cliGate.code, result: cliGateResult })
);
const report = fs.readFileSync(path.join(data, 'final-report.md'), 'utf8');
check('终态报告渲染“生产准入（通过）”', report.includes('生产准入（通过）'));
check('终态报告渲染证据指纹', report.includes('证据指纹：'));

fs.rmSync(path.join(root, 'target'), { recursive: true, force: true });
console.log(`\n结果：${passed} 通过，${failed} 失败`);
process.exit(failed === 0 ? 0 : 1);
