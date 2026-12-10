#!/usr/bin/env node
/**
 * 升级流程的端到端自检：不依赖任何编辑器的 AI，只用 CLI / MCP 协议验证确定性部分。
 *
 * 覆盖：
 * 1) plan 只读、产物齐全（plan.json / pom.diff）
 * 2) 哈希不符拒绝落盘
 * 3) --write 后 pom 与计划一致，patch 可被 git apply
 * 4) upgrade check 通过
 * 5) integrate 幂等 + 漂移检测
 * 6) MCP tools/list 含升级工具，错误哈希返回 isError
 */
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const availability = require('../out/repoAvailability.js');
const accounting = require('../out/planAccounting.js');
const mavenResolver = require('../out/mavenResolver.js');
const authApi = require('../out/authorization.js');
const authorizeApi = require('../out/authorize.js');
const finalizeApi = require('../out/finalize.js');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'out', 'cli.js');

let passed = 0;
const failures = [];

/** git 不在 PATH 时仍能找到常见安装位置，避免环境差异把 patch 复现检查判成代码失败 */
function findGit() {
  const override = process.env.QC_GIT;
  if (override && fs.existsSync(override)) {
    return override;
  }
  const probe = spawnSync(process.platform === 'win32' ? 'where.exe' : 'which', ['git'], { encoding: 'utf8' });
  const first = (probe.stdout ?? '').split(/\r?\n/).map((line) => line.trim()).find(Boolean);
  if (probe.status === 0 && first && fs.existsSync(first)) {
    return first;
  }
  const candidates = process.platform === 'win32'
    ? [
        'C:\\Program Files\\Git\\cmd\\git.exe',
        'C:\\Program Files (x86)\\Git\\cmd\\git.exe',
        path.join(os.homedir(), 'AppData', 'Local', 'Programs', 'Git', 'cmd', 'git.exe'),
        'D:\\Tools\\Git\\cmd\\git.exe'
      ]
    : ['/usr/bin/git', '/usr/local/bin/git', '/opt/homebrew/bin/git'];
  return candidates.find((candidate) => fs.existsSync(candidate));
}

check(
  '仓库预检：advisory 最高版本不存在时降级到已发布修复版本',
  availability.choosePublishedTarget('5.36.1', ['5.36.0', '5.35.0'], ['5.36.0', '5.35.0']) === '5.36.0'
);
check(
  '仓库预检：advisory 修复版本全部未发布时不允许挑低版本冒充',
  availability.choosePublishedTarget('33.7.2', ['33.7.2'], ['33.5.0-jre']) === undefined
);
check(
  '终态账本：授权快照外新出现的 DM 候选进入 awaiting，不进入 eligible',
  accounting.countPlanDmAwaiting(
    [
      { packageName: 'com.new:dm-only', mode: 'manage' },
      { packageName: 'org.granted:dm', mode: 'manage' },
      { packageName: 'com.old:cross', mode: 'manage', crossLine: true },
      { packageName: 'org.springframework.boot:spring-boot', mode: 'parent' }
    ],
    new Set(),
    true,
    (pkg) => pkg.startsWith('org.granted:')
  ) === 1
);
check(
  '终态账本：没有授权快照时不做授权外推断',
  accounting.countPlanDmAwaiting([{ packageName: 'com.new:dm-only', mode: 'manage' }], new Set(), false, () => false) === 0
);
check(
  '终态账本：unavailable-fix 只收仓库预检项，manual 不混入',
  accounting.selectUnavailableFixes([
    { packageName: 'com.google.guava:guava', decision: 'unavailable-fix', reason: '全部未发布' },
    { packageName: 'a:b', decision: 'manual', reason: '业务判断' }
  ]).length === 1
);
{
  const args = mavenResolver.mavenArtifactArgs('com.google.guava:guava', '33.7.2', true);
  check(
    'Maven Resolver 适配器：离线走 mvn -o，不调用 curl',
    args.includes('dependency:get') &&
      args.includes('-Dartifact=com.google.guava:guava:33.7.2') &&
      args.includes('-Dtransitive=false') &&
      args.includes('-o') &&
      !args.includes('curl')
  );
}
check(
  '仓库缓存：TTL 内的元数据不重新拉取',
  availability.cacheFresh(new Date(Date.now() - 60_000).toISOString(), 24 * 60 * 60 * 1000) === true
);
check(
  '仓库缓存：超过 TTL 的元数据必须失效',
  availability.cacheFresh(new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString(), 24 * 60 * 60 * 1000) === false
);
{
  const cacheRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'qc-repo-cache-'));
  const group = 'com.qc.cachetest';
  const artifact = 'offline-only';
  const url = `https://maven.aliyun.com/repository/public/${group.replace(/\./g, '/')}/${artifact}/maven-metadata.xml`;
  fs.mkdirSync(path.join(cacheRoot, '.quality-center'), { recursive: true });
  fs.writeFileSync(
    path.join(cacheRoot, '.quality-center', 'repo-cache.json'),
    JSON.stringify({
      schemaVersion: 1,
      entries: { [url]: { versions: ['9.9.9'], fetchedAt: new Date().toISOString() } }
    }),
    'utf8'
  );
  const cached = availability.availableVersions(cacheRoot, `${group}:${artifact}`);
  check('仓库缓存：命中持久缓存时 checked=true 且不访问网络', cached.checked === true && cached.versions.includes('9.9.9'));
}

function check(name, condition, detail = '') {
  if (condition) {
    passed += 1;
    console.log(`  ✓ ${name}`);
  } else {
    failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function sha256(text) {
  return `sha256:${crypto.createHash('sha256').update(text, 'utf8').digest('hex')}`;
}

function run(args, options = {}) {
  const result = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', ...options });
  return { code: result.status ?? 2, out: result.stdout ?? '', err: result.stderr ?? '' };
}

const POM = `<?xml version="1.0" encoding="UTF-8"?>
<project xmlns="http://maven.apache.org/POM/4.0.0" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
         xsi:schemaLocation="http://maven.apache.org/POM/4.0.0 https://maven.apache.org/xsd/maven-4.0.0.xsd">
  <modelVersion>4.0.0</modelVersion>
  <parent>
    <groupId>org.springframework.boot</groupId>
    <artifactId>spring-boot-starter-parent</artifactId>
    <version>2.4.2</version>
    <relativePath/>
  </parent>
  <groupId>com.example</groupId>
  <artifactId>demo-upgrade</artifactId>
  <version>1.0.0</version>
  <properties>
    <java.version>8</java.version>
  </properties>
  <dependencies>
    <dependency>
      <groupId>com.alibaba</groupId>
      <artifactId>fastjson</artifactId>
      <version>1.2.83</version>
    </dependency>
    <dependency>
      <groupId>org.springframework.boot</groupId>
      <artifactId>spring-boot-starter-web</artifactId>
    </dependency>
  </dependencies>
</project>
`;

const ISSUES = {
  schemaVersion: '2',
  generatedAt: new Date().toISOString(),
  issues: [
    {
      source: 'trivy',
      severity: 'high',
      rule: 'CVE-2024-22262',
      message: 'spring-web URL 解析漏洞',
      packageName: 'org.springframework:spring-web',
      installedVersion: '5.3.9',
      fixedVersion: '5.3.39'
    },
    {
      source: 'trivy',
      severity: 'critical',
      rule: 'CVE-2023-45648',
      message: 'tomcat 请求走私',
      packageName: 'org.apache.tomcat.embed:tomcat-embed-core',
      installedVersion: '9.0.41',
      fixedVersion: '9.0.83'
    },
    {
      source: 'trivy',
      severity: 'high',
      rule: 'CVE-2022-25845',
      message: 'fastjson 反序列化',
      packageName: 'com.alibaba:fastjson',
      installedVersion: '1.2.83',
      fixedVersion: '2.0.25'
    }
  ],
  ignored: [],
  errors: [],
  skipped: [],
  suggestions: []
};

function prepare() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qc-upgrade-'));
  fs.writeFileSync(path.join(dir, 'pom.xml'), POM, 'utf8');
  fs.mkdirSync(path.join(dir, '.quality-center'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.quality-center', 'issues.json'), JSON.stringify(ISSUES, null, 2), 'utf8');
  return dir;
}

function mcpClient(cwd) {
  const proc = spawn(process.execPath, [CLI, 'mcp'], { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
  let buffer = '';
  const waiters = new Map();
  proc.stdout.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    let index = buffer.indexOf('\n');
    while (index >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      index = buffer.indexOf('\n');
      if (!line) continue;
      try {
        const msg = JSON.parse(line);
        const waiter = waiters.get(msg.id);
        if (waiter) {
          waiters.delete(msg.id);
          waiter(msg);
        }
      } catch {
        /* 忽略非协议输出 */
      }
    }
  });
  let nextId = 1;
  return {
    request(method, params) {
      const id = nextId++;
      proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          waiters.delete(id);
          reject(new Error(`MCP 请求超时：${method}`));
        }, 20000);
        waiters.set(id, (msg) => {
          clearTimeout(timer);
          resolve(msg);
        });
      });
    },
    close() {
      proc.stdin.end();
      proc.kill();
    }
  };
}

async function main() {
  console.log(`quality-center 升级自检 · ${ROOT}\n`);
  const dir = prepare();
  const pomFile = path.join(dir, 'pom.xml');
  const original = fs.readFileSync(pomFile, 'utf8');

  console.log('1) plan：只读、产物齐全');
  const planRun = run(['upgrade', 'plan', dir, '--json']);
  check('plan 退出码 0', planRun.code === 0, planRun.err.trim());
  const plan = planRun.code === 0 ? JSON.parse(planRun.out) : {};
  check('schemaVersion = 4', plan.schemaVersion === '4', String(plan.schemaVersion));
  check('pomHash 与当前 pom 一致', plan.pomHash === sha256(original));
  check('框架目标由策略推导（2.7.18）', plan.project?.frameworkTarget === '2.7.18', String(plan.project?.frameworkTarget));
  check(
    'Spring Boot 候选存在',
    Array.isArray(plan.candidates) &&
      plan.candidates.some((item) => item.groupId === 'org.springframework.boot' && item.mode === 'parent')
  );
  check(
    '候选带目标版本来源与可解析状态',
    Array.isArray(plan.candidates) &&
      plan.candidates.every(
        (item) =>
          ['advisory', 'repo-lower', 'preserved'].includes(item.toSource) &&
          ['published', 'unverified'].includes(item.versionStatus)
      ),
    JSON.stringify(plan.candidates?.map((item) => ({ pkg: item.packageName, src: item.toSource, st: item.versionStatus })))
  );
  const doctorRun = run(['doctor', 'repos', dir, '--json']);
  const doctor = doctorRun.code === 0 || doctorRun.code === 1 ? JSON.parse(doctorRun.out) : {};
  check(
    'doctor repos 输出仓库、缓存与不可用修复清单',
    Array.isArray(doctor.repositories) &&
      doctor.repositories.length > 0 &&
      typeof doctor.cache?.entries === 'number' &&
      Array.isArray(doctor.unavailableFixes),
    `${doctorRun.out}${doctorRun.err}`.trim()
  );

  const reuseRun = run(['upgrade', 'plan', dir, '--reuse', '--json']);
  check('plan --reuse 复用同 hash 的计划', JSON.parse(reuseRun.out).planId === plan.planId);

  const duplicateRun = run(['upgrade', 'plan', dir, '--json']);
  check(
    '已有进行中计划时拒绝再生成第二个',
    duplicateRun.code === 2 && /已有进行中的升级计划/.test(`${duplicateRun.out}${duplicateRun.err}`),
    `${duplicateRun.out}${duplicateRun.err}`.trim()
  );

  // 同一批问题、只是扫描时间变了：仍应命中复用（issuesHash 不含 generatedAt）
  const issuesFile = path.join(dir, '.quality-center', 'issues.json');
  const repayload = JSON.parse(fs.readFileSync(issuesFile, 'utf8'));
  repayload.generatedAt = new Date(Date.now() + 3600_000).toISOString();
  fs.writeFileSync(issuesFile, JSON.stringify(repayload, null, 2), 'utf8');
  const reuseAgain = run(['upgrade', 'plan', dir, '--reuse', '--json']);
  check('重扫时间戳变化不影响复用', JSON.parse(reuseAgain.out).planId === plan.planId, reuseAgain.out.slice(0, 200));

  // 0 候选：不生成计划目录，避免留下 0/0 空计划
  const { createUpgradePlan } = await import(pathToFileURL(path.join(ROOT, 'out', 'upgradePlanFile.js')).href);
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qc-empty-'));
  fs.writeFileSync(path.join(emptyDir, 'pom.xml'), POM, 'utf8');
  const emptyPlan = createUpgradePlan(emptyDir, []);
  check('0 候选不生成计划', emptyPlan.plan.candidates.length === 0 && emptyPlan.planPath === '');
  check(
    '0 候选不生成计划目录（只留事件）',
    !fs.existsSync(path.join(emptyDir, '.quality-center', 'upgrade', emptyPlan.plan.planId))
  );
  const emptyEventFile = path.join(emptyDir, '.quality-center', 'upgrade', 'upgrade-events.jsonl');
  const emptyEvents = fs.existsSync(emptyEventFile)
    ? fs.readFileSync(emptyEventFile, 'utf8').split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line))
    : [];
  check(
    '0 候选也记空计划事件（供策略优化）',
    emptyEvents.some((item) => item.action === 'plan.created' && item.code === 'no-candidates'),
    JSON.stringify(emptyEvents.map((item) => item.code))
  );
  fs.rmSync(emptyDir, { recursive: true, force: true });
  check('pom 未被改动', fs.readFileSync(pomFile, 'utf8') === original);
  check('pom.diff 已生成', fs.existsSync(path.join(dir, '.quality-center', 'upgrade', plan.planId, 'pom.diff')));
  check(
    'plan 带分组与推进顺序',
    Array.isArray(plan.groups) &&
      plan.groups.length >= 2 &&
      plan.groups[0].name === 'framework' &&
      plan.candidates.every((item) => typeof item.group === 'string'),
    JSON.stringify(plan.groups?.map((group) => group.name))
  );
  check(
    'plan 带 total/eligible/blocked 同源计数',
    plan.counts &&
      plan.counts.total === plan.candidates.length + plan.skipped.length &&
      plan.counts.eligible + plan.counts.blocked === plan.counts.total &&
      plan.counts.eligible <= plan.candidates.length,
    JSON.stringify({ counts: plan.counts, candidates: plan.candidates.length, skipped: plan.skipped.length })
  );
  const initialNext = JSON.parse(run(['next', dir, '--json']).out);
  check(
    'next 的进度分母只用 eligible，并单列 blocked',
    initialNext.plan &&
      initialNext.plan.total === plan.counts.total &&
      initialNext.plan.eligible === plan.counts.eligible &&
      initialNext.plan.blockedCount === plan.counts.blocked &&
      typeof initialNext.progress === 'string' &&
      initialNext.progress.includes(`${plan.counts.eligible} 可执行`) &&
      initialNext.progress.includes(`${plan.counts.blocked} 阻塞`),
    JSON.stringify({ plan: initialNext.plan, progress: initialNext.progress })
  );


  const managedDir = prepare();
  const managedPom = POM.replace(
    '<java.version>8</java.version>',
    '<java.version>8</java.version>\n    <okhttp.version>4.1.0</okhttp.version>'
  ).replace(
    '</dependencies>',
    [
      '  <dependency>',
      '    <groupId>com.squareup.okhttp3</groupId>',
      '    <artifactId>okhttp</artifactId>',
      '    <version>${okhttp.version}</version>',
      '  </dependency>',
      '</dependencies>'
    ].join('\n')
  );
  fs.writeFileSync(path.join(managedDir, 'pom.xml'), managedPom, 'utf8');
  fs.writeFileSync(
    path.join(managedDir, '.quality-center', 'issues.json'),
    JSON.stringify(
      {
        ...ISSUES,
        issues: [
          ...ISSUES.issues,
          {
            source: 'trivy',
            severity: 'high',
            rule: 'CVE-2023-0833',
            message: 'okhttp 漏洞',
            packageName: 'com.squareup.okhttp3:okhttp',
            installedVersion: '4.1.0',
            fixedVersion: '4.9.2'
          }
        ]
      },
      null,
      2
    ),
    'utf8'
  );
  const managedPlan = JSON.parse(run(['upgrade', 'plan', managedDir, '--json']).out);
  const managedCandidate = managedPlan.candidates?.find(
    (item) => item.packageName === 'com.squareup.okhttp3:okhttp'
  );
  check(
    '框架 BOM 属性覆盖依赖并入 framework 组',
    managedCandidate?.group === 'framework',
    JSON.stringify({ group: managedCandidate?.group, property: managedCandidate?.property })
  );
  const patch = fs.existsSync(path.join(dir, '.quality-center', 'upgrade', plan.planId, 'pom.diff'))
    ? fs.readFileSync(path.join(dir, '.quality-center', 'upgrade', plan.planId, 'pom.diff'), 'utf8')
    : '';
  check('patch 带统一 diff 头', patch.startsWith('--- a/pom.xml'));

  console.log('2) apply：哈希保护');
  const badHash = run(['upgrade', 'apply', dir, '--plan', plan.planId, '--hash', 'sha256:deadbeef']);
  check('错误哈希被拒绝（退出码 2）', badHash.code === 2);
  check('拒绝后 pom 未变化', fs.readFileSync(pomFile, 'utf8') === original);

  console.log('3) apply：预览 → 落盘');
  const preview = run(['upgrade', 'apply', dir, '--plan', plan.planId, '--hash', plan.pomHash, '--allow-cross-line']);
  check('预览退出码 0', preview.code === 0, preview.err.trim());
  check('预览输出 patch', preview.out.includes('--- a/pom.xml'));
  check('预览不落盘', fs.readFileSync(pomFile, 'utf8') === original);

  const applied = run([
    'upgrade',
    'apply',
    dir,
    '--plan',
    plan.planId,
    '--hash',
    plan.pomHash,
    '--write',
    '--allow-cross-line'
  ]);
  check('落盘退出码 0', applied.code === 0, applied.err.trim());
  const after = fs.readFileSync(pomFile, 'utf8');
  check('pom 已变化', after !== original);
  check('落盘结果哈希与计划一致', sha256(after) === plan.pomHashAfter);
  check('Spring Boot 版本已升到 2.7.18', after.includes('<version>2.7.18</version>'));

  console.log('4) patch 可被 git apply 复现');
  const probe = path.join(os.tmpdir(), `qc-patch-${process.pid}`);
  fs.rmSync(probe, { recursive: true, force: true });
  fs.mkdirSync(probe, { recursive: true });
  fs.writeFileSync(path.join(probe, 'pom.xml'), original, 'utf8');
  const git = findGit();
  if (!git) {
    console.log('  ⚠ 未找到 git，跳过 patch 复现检查（不影响其他断言）；可设 QC_GIT 指定路径');
  } else {
    spawnSync(git, ['init', '-q'], { cwd: probe });
    fs.writeFileSync(path.join(probe, 'pom.diff'), patch, 'utf8');
    const gitArgs = ['-c', 'core.autocrlf=false', 'apply'];
    const gitApply = spawnSync(git, [...gitArgs, '--check', 'pom.diff'], { cwd: probe, encoding: 'utf8' });
    check('git apply --check 通过', gitApply.status === 0, gitApply.stderr?.trim());
    const gitApplyReal = spawnSync(git, [...gitArgs, 'pom.diff'], { cwd: probe, encoding: 'utf8' });
    check('git apply 后内容与落盘一致', gitApplyReal.status === 0 && fs.readFileSync(path.join(probe, 'pom.xml'), 'utf8') === after);
  }

  console.log('5) check 门禁');
  const checkRun = run(['upgrade', 'check', dir, '--plan', plan.planId]);
  check('check 退出码 0', checkRun.code === 0, checkRun.out.trim());
  check('状态为 applied', checkRun.out.includes('applied'));

  console.log('6) integrate：生成、幂等、漂移');
  const plainDir = prepare();
  const autoRun = run(['integrate', plainDir]);
  check('默认 auto 退出码 0', autoRun.code === 0, autoRun.err.trim());
  check('默认不生成 AGENTS.md', !fs.existsSync(path.join(plainDir, 'AGENTS.md')));
  check('默认不生成根 .mcp.json', !fs.existsSync(path.join(plainDir, '.mcp.json')));
  check('默认仍生成数据目录', fs.existsSync(path.join(plainDir, '.quality-center/upgrade-policy.json')));
  check('默认生成发布策略', fs.existsSync(path.join(plainDir, '.quality-center/release-policy.json')));
  check('默认自带忽略清单', fs.existsSync(path.join(plainDir, '.quality-center/.gitignore')));

  const integrateRun = run(['integrate', dir, '--all', '--fallback']);
  check('integrate 退出码 0', integrateRun.code === 0, integrateRun.err.trim());
  for (const rel of [
    '.quality-center/upgrade-policy.json',
    '.quality-center/release-policy.json',
    '.quality-center/.gitignore',
    '.quality-center/bin/qc.cjs',
    '.quality-center/skills/quality-center-java-upgrade/SKILL.md',
    '.trae/rules/quality-center.md',
    '.trae/mcp.json',
    '.cursor/rules/quality-center.mdc',
    '.cursor/mcp.json',
    '.vscode/mcp.json',
    '.github/instructions/quality-center.instructions.md',
    '.mcp.json',
    'AGENTS.md'
  ]) {
    check(`生成 ${rel}`, fs.existsSync(path.join(dir, rel)));
  }
  check('数据目录自带忽略清单', fs.readFileSync(path.join(dir, '.quality-center/.gitignore'), 'utf8').includes('upgrade/'));
  const traeMcp = JSON.parse(fs.readFileSync(path.join(dir, '.trae/mcp.json'), 'utf8'));
  const traeEntry = traeMcp.mcpServers?.['quality-center'];
  check(
    'Trae MCP 使用项目内绝对启动器路径',
    traeEntry?.args?.[0] === path.join(dir, '.quality-center', 'bin', 'qc.cjs') &&
      traeEntry?.cwd === path.resolve(dir) &&
      !JSON.stringify(traeEntry).includes('${workspaceFolder}')
  );
  const vscodeMcp = JSON.parse(fs.readFileSync(path.join(dir, '.vscode/mcp.json'), 'utf8'));
  check('VS Code 用 servers + type=stdio', vscodeMcp.servers?.['quality-center']?.type === 'stdio');

  const checkClean = run(['integrate', dir, '--all', '--fallback', '--check']);
  check('--check 干净时退出码 0', checkClean.code === 0, checkClean.out.trim());

  const policyFile = path.join(dir, '.quality-center', 'upgrade-policy.json');
  const policy = JSON.parse(fs.readFileSync(policyFile, 'utf8'));
  policy.forbiddenPackages = ['com.alibaba:fastjson'];
  fs.writeFileSync(policyFile, `${JSON.stringify(policy, null, 2)}\n`, 'utf8');
  const drift = run(['integrate', dir, '--all', '--fallback', '--check']);
  check('策略变更后 --check 仍为 0（适配器不内嵌策略）', drift.code === 0, drift.out.trim());

  const ruleFile = path.join(dir, '.trae/rules/quality-center.md');
  const MARK = '<!-- 用户手改 -->';
  fs.writeFileSync(ruleFile, `${fs.readFileSync(ruleFile, 'utf8')}\n${MARK}\n`, 'utf8');
  const drift2 = run(['integrate', dir, '--all', '--fallback', '--check']);
  check('规则被手改后 --check 报漂移（退出码 1）', drift2.code === 1);

  const again = run(['integrate', dir, '--all', '--fallback']);
  check('重新生成退出码 0', again.code === 0);
  check('--check 恢复 0', run(['integrate', dir, '--all', '--fallback', '--check']).code === 0);
  check('手改内容被覆盖', !fs.readFileSync(ruleFile, 'utf8').includes(MARK));

  console.log('7) MCP：工具可见 + 哈希拒绝');
  const client = mcpClient(dir);
  const init = await client.request('initialize', { protocolVersion: '2024-11-05' });
  check('initialize 返回 serverInfo', init.result?.serverInfo?.name === 'quality-center');
  const list = await client.request('tools/list', {});
  const names = (list.result?.tools ?? []).map((tool) => tool.name);
  check('tools/list 含 quality_upgrade_plan', names.includes('quality_upgrade_plan'));
  const planTool = (list.result?.tools ?? []).find((tool) => tool.name === 'quality_upgrade_plan');
  check(
    'quality_upgrade_plan 支持 rebasePlanId',
    planTool?.inputSchema?.properties?.rebasePlanId?.type === 'string',
    JSON.stringify(planTool?.inputSchema?.properties ?? {})
  );
  check('tools/list 含 quality_upgrade_apply', names.includes('quality_upgrade_apply'));
  check('tools/list 含 quality_upgrade_authorize', names.includes('quality_upgrade_authorize'));
  check('tools/list 含 quality_upgrade_check', names.includes('quality_upgrade_check'));
  check('tools/list 含 quality_upgrade_revert', names.includes('quality_upgrade_revert'));
  check('tools/list 含 quality_next', names.includes('quality_next'));
  check('tools/list 含 quality_agent_brief', names.includes('quality_agent_brief'));
  check('tools/list 含 quality_explain', names.includes('quality_explain'));
  const briefCall = await client.request('tools/call', {
    name: 'quality_agent_brief',
    arguments: { path: dir }
  });
  const brief = JSON.parse(briefCall.result?.content?.[0]?.text ?? '{}');
  check(
    'MCP brief 返回完整驱动指令与状态',
    brief.prompt?.includes('启动前确认') && typeof brief.next?.state === 'string',
    JSON.stringify({ state: brief.next?.state, promptLength: brief.prompt?.length })
  );
  const autopilotCall = await client.request('tools/call', {
    name: 'quality_agent_brief',
    arguments: { path: dir, mode: 'autopilot' }
  });
  const autopilot = JSON.parse(autopilotCall.result?.content?.[0]?.text ?? '{}');
  check(
    'MCP autopilot 只做一次目标确认并连续执行',
    autopilot.prompt?.includes('目标确认') &&
      autopilot.prompt?.includes('确认后连续执行到收尾') &&
      autopilot.prompt?.includes('不要每完成一组就停下来') &&
      autopilot.prompt?.includes('quality_scan') === true,
    JSON.stringify({ length: autopilot.prompt?.length })
  );
  const badCall = await client.request('tools/call', {
    name: 'quality_upgrade_apply',
    arguments: { path: dir, planId: plan.planId, pomHash: 'sha256:deadbeef', write: false }
  });
  check('MCP 错误哈希返回 isError', badCall.result?.isError === true);
  const checkCall = await client.request('tools/call', {
    name: 'quality_upgrade_check',
    arguments: { path: dir, planId: plan.planId }
  });
  check('MCP check 返回 applied', checkCall.result?.content?.[0]?.text?.includes('"state": "applied"'));

  const statusCall = await client.request('tools/call', { name: 'quality_status', arguments: { path: dir } });
  const status = JSON.parse(statusCall.result?.content?.[0]?.text ?? '{}');
  check('MCP status 带工具状态', Array.isArray(status.tools) && status.tools.length > 0);
  check('MCP status 带扫描计数', status.scan?.hasResult === true && status.scan?.total === 3);
  check('MCP status 带计划进度', status.upgradePlan?.state === 'applied');
  check(
    'MCP status 单列 eligible/blocked',
    status.upgradePlan?.eligible + status.upgradePlan?.blocked === status.upgradePlan?.total,
    JSON.stringify(status.upgradePlan)
  );
  check(
    'MCP status 单列待跨版本确认',
    typeof status.upgradePlan?.pendingConfirm === 'number',
    JSON.stringify(status.upgradePlan)
  );
  check('MCP status 带运行态（事件快照）', typeof status.run?.runId === 'string' && status.run?.status === 'running');
  check(
    'MCP 工具包含 quality_finalize',
    names.includes('quality_finalize') && names.includes('quality_fix_rollback')
  );
  check('MCP 工具包含 quality_rule_family', names.includes('quality_rule_family'));
  check(
    'MCP 工具包含工作队列读写',
    names.includes('quality_work_queue') && names.includes('quality_batch_result')
  );

  const baselineDigest = {
    generatedAt: new Date().toISOString(),
    total: ISSUES.issues.length,
    summary: { total: ISSUES.issues.length, trivy: ISSUES.issues.length, high: 2, critical: 1 },
    keys: ISSUES.issues.map((issue) => [issue.source, issue.rule, issue.package ?? '', issue.file ?? '', issue.line ?? 0].join('|'))
  };
  fs.writeFileSync(
    path.join(dir, '.quality-center', 'scan-baseline.json'),
    JSON.stringify(baselineDigest, null, 2),
    'utf8'
  );
  fs.writeFileSync(
    path.join(dir, '.quality-center', 'build-result.json'),
    JSON.stringify({
      ok: true,
      code: 0,
      at: new Date().toISOString(),
      gate: 'package',
      tests: { state: 'executed', total: 3, failures: 0, errors: 0, skipped: 0 },
      drift: false
    }, null, 2),
    'utf8'
  );
  const finalizeCall = await client.request('tools/call', {
    name: 'quality_finalize',
    arguments: {
      path: dir,
      carryover: [
        { kind: 'failed', target: 'demo:missing-version', reason: '中央仓库不存在，已回滚', action: 'quarantine' },
        { kind: 'manual', target: 'spring-webmvc 6.x', reason: '需要 JDK 17', action: '待用户决定' }
      ]
    }
  });
  const finalized = JSON.parse(finalizeCall.result?.content?.[0]?.text ?? '{}');
  check(
    'finalize 由插件算基线/最终计数',
    finalized.ok === true && finalized.baseline?.total === 3 && finalized.current?.total === 3,
    JSON.stringify({ ok: finalized.ok, baseline: finalized.baseline?.total, current: finalized.current?.total, reason: finalized.reason })
  );
  check(
    'finalize 落盘 carryover 供下一轮复盘',
    finalized.carryover?.length === 2 &&
      fs.readFileSync(path.join(dir, '.quality-center', 'final-report.md'), 'utf8').includes('## 中途失败与待处置')
  );
  check(
    'finalize 落盘 final-report.json / md',
    fs.existsSync(path.join(dir, '.quality-center', 'final-report.json')) &&
      fs.existsSync(path.join(dir, '.quality-center', 'final-report.md'))
  );
  check(
    'finalize 给出三级就绪度与五类计数',
    finalized.status === 'completed' &&
      finalized.readiness?.level === 'conditional' &&
      typeof finalized.counts?.eligibleRemaining === 'number' &&
      finalized.counts.eligibleRemaining === 0,
    JSON.stringify({ status: finalized.status, readiness: finalized.readiness, counts: finalized.counts })
  );
  check(
    'release-gate 关闭时 finalize 不输出 release 字段',
    finalized.release === undefined &&
      !JSON.parse(fs.readFileSync(path.join(dir, '.quality-center', 'final-report.json'), 'utf8')).release &&
      !fs.readFileSync(path.join(dir, '.quality-center', 'final-report.md'), 'utf8').includes('## 生产准入')
  );

  const riskCard = {
    riskId: 'R-REDIS-SERIALIZER-01',
    level: 'P0',
    title: 'Redis 序列化器切换',
    change: 'FastJson2JsonRedisSerializer → GenericJackson2JsonRedisSerializer',
    evidence: ['旧 raw JSON 报 missing type id property @class'],
    impact: ['32 个 key 常量', '116 处 Redis 操作'],
    failureMode: '旧缓存反序列化失败，大屏/告警读写异常',
    options: ['A 暂不切换', 'B 停机清缓存', 'C 双读兼容'],
    recommended: '先 C，不能停机时选 A，不得直接上线',
    rollback: '代码回滚不能恢复已清缓存',
    verification: ['大屏初始化', '告警读写', '日志无 SerializationException'],
    acceptance: { status: 'pending' }
  };
  const pendingRiskCall = await client.request('tools/call', {
    name: 'quality_finalize',
    arguments: { path: dir, eligibleRemaining: 0, risks: [riskCard] }
  });
  const pendingRisk = JSON.parse(pendingRiskCall.result?.content?.[0]?.text ?? '{}');
  check(
    'P0 风险未接受时 finalize 阻断',
    pendingRisk.ok === false && pendingRisk.status === 'blocked' &&
      pendingRisk.readiness?.level === 'blocked' &&
      String(pendingRisk.reason).includes('P0'),
    JSON.stringify({ ok: pendingRisk.ok, status: pendingRisk.status, reason: pendingRisk.reason })
  );

  const acceptedRiskCall = await client.request('tools/call', {
    name: 'quality_finalize',
    arguments: {
      path: dir,
      eligibleRemaining: 0,
      risks: [{
        ...riskCard,
        acceptance: {
          status: 'accepted',
          acceptedBy: 'user',
          acceptedAt: new Date().toISOString(),
          mitigation: '停机窗口清缓存并重灌',
          verification: '大屏/告警/微信推送冒烟通过',
          expiresAt: '2030-12-31'
        }
      }]
    }
  });
  const acceptedRisk = JSON.parse(acceptedRiskCall.result?.content?.[0]?.text ?? '{}');
  check(
    'P0 风险接受后写入 accepted-risks.json 且状态不再是 blocked',
    acceptedRisk.status === 'completed' &&
      acceptedRisk.readiness?.level === 'conditional' &&
      fs.existsSync(path.join(dir, '.quality-center', 'accepted-risks.json')) &&
      fs.existsSync(path.join(dir, '.quality-center', 'risk-audit.jsonl')) &&
      fs.readFileSync(path.join(dir, '.quality-center', 'risk-audit.jsonl'), 'utf8').includes('"event":"accepted"'),
    JSON.stringify({ status: acceptedRisk.status, readiness: acceptedRisk.readiness })
  );

  const expiredRiskCall = await client.request('tools/call', {
    name: 'quality_finalize',
    arguments: {
      path: dir,
      eligibleRemaining: 0,
      risks: [{
        ...riskCard,
        acceptance: {
          status: 'accepted',
          acceptedBy: 'user',
          acceptedAt: new Date().toISOString(),
          mitigation: '停机窗口清缓存并重灌',
          verification: '大屏/告警/微信推送冒烟通过',
          expiresAt: '2020-01-01'
        }
      }]
    }
  });
  const expiredRisk = JSON.parse(expiredRiskCall.result?.content?.[0]?.text ?? '{}');
  check(
    '已接受风险过期后自动降级 blocked',
    expiredRisk.status === 'blocked' && expiredRisk.readiness?.level === 'blocked' &&
      String(expiredRisk.reason).includes('过期'),
    JSON.stringify({ status: expiredRisk.status, readiness: expiredRisk.readiness, reason: expiredRisk.reason })
  );

  const leftoverCall = await client.request('tools/call', {
    name: 'quality_finalize',
    arguments: { path: dir, eligibleRemaining: 1, risks: [riskCard] }
  });
  const leftover = JSON.parse(leftoverCall.result?.content?.[0]?.text ?? '{}');
  check(
    '仍可执行项 > 0 时 finalize 拒绝收尾',
    leftover.ok === false && leftover.status === 'blocked' &&
      leftover.counts?.eligibleRemaining === 1,
    JSON.stringify({ ok: leftover.ok, status: leftover.status, counts: leftover.counts, reason: leftover.reason })
  );

  const endpointDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qc-endpoint-'));
  fs.mkdirSync(path.join(endpointDir, '.quality-center'), { recursive: true });
  fs.writeFileSync(
    path.join(endpointDir, '.quality-center', 'issues.json'),
    JSON.stringify({
      generatedAt: new Date().toISOString(),
      issues: [{
        source: 'spotbugs',
        severity: 'info',
        rule: 'SPRING_ENDPOINT',
        message: 'Spring endpoint marker',
        file: 'DemoController.java',
        line: 1
      }],
      summary: { total: 1, spotbugs: 1, info: 1 }
    }, null, 2),
    'utf8'
  );
  fs.writeFileSync(
    path.join(endpointDir, '.quality-center', 'build-result.json'),
    JSON.stringify({
      ok: true,
      at: new Date().toISOString(),
      tests: { state: 'executed', total: 3, failures: 0, errors: 0, skipped: 0 }
    }, null, 2),
    'utf8'
  );
  const endpointFinalize = await client.request('tools/call', {
    name: 'quality_finalize',
    arguments: { path: endpointDir }
  });
  const endpointResult = JSON.parse(endpointFinalize.result?.content?.[0]?.text ?? '{}');
  check(
    'SPRING_ENDPOINT 标 informational，不计入有效分母',
    endpointResult.current?.informational === 1 && endpointResult.current?.effectiveTotal === 0 &&
      endpointResult.counts?.manual === 0,
    JSON.stringify({ current: endpointResult.current, counts: endpointResult.counts })
  );
  fs.rmSync(endpointDir, { recursive: true, force: true });

  // 规则族未决定时不能当完成；拒绝后转人工，才允许收尾但仍为 conditional
  const familyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qc-family-'));
  fs.mkdirSync(path.join(familyDir, '.quality-center'), { recursive: true });
  fs.writeFileSync(
    path.join(familyDir, '.quality-center', 'issues.json'),
    JSON.stringify({
      generatedAt: new Date().toISOString(),
      issues: [
        { source: 'spotbugs', severity: 'medium', rule: 'SE_NO_SERIALVERSIONID', message: 'serialVersionUID', file: 'A.java', line: 1 },
        { source: 'spotbugs', severity: 'medium', rule: 'SE_NO_SERIALVERSIONID', message: 'serialVersionUID', file: 'B.java', line: 1 }
      ],
      summary: { total: 2, spotbugs: 2, medium: 2 }
    }, null, 2),
    'utf8'
  );
  fs.writeFileSync(
    path.join(familyDir, '.quality-center', 'build-result.json'),
    JSON.stringify({
      ok: true,
      at: new Date().toISOString(),
      tests: { state: 'executed', total: 3, failures: 0, errors: 0, skipped: 0 }
    }, null, 2),
    'utf8'
  );
  const familyPendingCall = await client.request('tools/call', {
    name: 'quality_finalize',
    arguments: { path: familyDir, eligibleRemaining: 0 }
  });
  const familyPending = JSON.parse(familyPendingCall.result?.content?.[0]?.text ?? '{}');
  check(
    '规则族未决定时 finalize 拒绝收尾',
    familyPending.status === 'blocked' && familyPending.counts?.eligibleRemaining === 2 &&
      Array.isArray(familyPending.completion?.items) &&
      familyPending.completion.items.some((item) => item.kind === 'rule-family' && item.id === 'serial-version'),
    JSON.stringify({ status: familyPending.status, counts: familyPending.counts, completion: familyPending.completion })
  );
  await client.request('tools/call', {
    name: 'quality_rule_family',
    arguments: { path: familyDir, familyId: 'serial-version', status: 'rejected', note: '本轮不改序列化版本' }
  });
  const familyRejectedCall = await client.request('tools/call', {
    name: 'quality_finalize',
    arguments: { path: familyDir, eligibleRemaining: 0 }
  });
  const familyRejected = JSON.parse(familyRejectedCall.result?.content?.[0]?.text ?? '{}');
  check(
    '规则族拒绝=决定不做：记成保留、不算人工，可收尾但只能 conditional',
    familyRejected.status === 'completed' && familyRejected.readiness?.level === 'conditional' &&
      familyRejected.counts?.eligibleRemaining === 0 &&
      (familyRejected.completion?.manual ?? 0) === 0 &&
      familyRejected.completion?.retained === 2 &&
      fs.existsSync(path.join(familyDir, '.quality-center', 'rule-family-decisions.json')),
    JSON.stringify({ status: familyRejected.status, readiness: familyRejected.readiness, completion: familyRejected.completion })
  );

  const policyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qc-policy-'));
  fs.mkdirSync(path.join(policyDir, '.quality-center'), { recursive: true });
  fs.writeFileSync(
    path.join(policyDir, '.quality-center', 'issues.json'),
    JSON.stringify({ generatedAt: new Date().toISOString(), issues: [], summary: { total: 0 } }, null, 2),
    'utf8'
  );
  fs.writeFileSync(
    path.join(policyDir, '.quality-center', 'build-result.json'),
    JSON.stringify({
      ok: true,
      at: new Date().toISOString(),
      tests: { state: 'executed', total: 3, failures: 0, errors: 0, skipped: 0 }
    }, null, 2),
    'utf8'
  );
  const defaultPolicyCall = await client.request('tools/call', {
    name: 'quality_finalize',
    arguments: { path: policyDir, eligibleRemaining: 0 }
  });
  const defaultPolicy = JSON.parse(defaultPolicyCall.result?.content?.[0]?.text ?? '{}');
  fs.writeFileSync(
    path.join(policyDir, '.quality-center', 'release-policy.json'),
    JSON.stringify({ minExecutedTests: 2, requireTests: true, maxManualItems: 0 }, null, 2),
    'utf8'
  );
  const customPolicyCall = await client.request('tools/call', {
    name: 'quality_finalize',
    arguments: { path: policyDir, eligibleRemaining: 0 }
  });
  const customPolicy = JSON.parse(customPolicyCall.result?.content?.[0]?.text ?? '{}');
  check(
    '测试门槛由 release-policy.json 决定',
    defaultPolicy.readiness?.level === 'conditional' &&
      customPolicy.readiness?.level === 'ready' && customPolicy.releaseReady === true &&
      customPolicy.runClosed === true,
    JSON.stringify({ default: defaultPolicy.readiness, custom: customPolicy.readiness })
  );
  check(
    'completion 账本与 counts/scopeCoverage 一致',
    customPolicy.completion?.eligibleRemaining === customPolicy.counts?.eligibleRemaining &&
      customPolicy.completion?.manual === customPolicy.counts?.manual &&
      Array.isArray(customPolicy.scopeCoverage) &&
      customPolicy.scopeCoverage.some((item) => item.scope === 'consolidation'),
    JSON.stringify({ completion: customPolicy.completion, counts: customPolicy.counts, scopes: customPolicy.scopeCoverage })
  );

  const manualPolicyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qc-policy-manual-'));
  fs.mkdirSync(path.join(manualPolicyDir, '.quality-center'), { recursive: true });
  fs.writeFileSync(
    path.join(manualPolicyDir, '.quality-center', 'issues.json'),
    JSON.stringify({
      schemaVersion: '2',
      generatedAt: new Date().toISOString(),
      issues: [
        { source: 'spotbugs', severity: 'warning', rule: 'REC_CATCH_EXCEPTION', message: '异常被直接吞掉', file: 'src/main/java/App.java', line: 10 }
      ],
      suggestions: [
        { category: 'duplicate', title: 'JSON 库重复：fastjson、jackson', detail: '建议统一到 Jackson，先改入口再删依赖', impact: 2, impactLabel: '处引用' }
      ],
      summary: { total: 1, spotbugs: 1, warning: 1 }
    }, null, 2),
    'utf8'
  );
  fs.writeFileSync(
    path.join(manualPolicyDir, '.quality-center', 'build-result.json'),
    JSON.stringify({
      ok: true,
      at: new Date().toISOString(),
      tests: { state: 'skipped', total: 0, failures: 0, errors: 0, skipped: 1 }
    }, null, 2),
    'utf8'
  );
  fs.writeFileSync(
    path.join(manualPolicyDir, '.quality-center', 'release-policy.json'),
    JSON.stringify({ requireTests: false, maxManualItems: 2 }, null, 2),
    'utf8'
  );
  fs.writeFileSync(
    path.join(manualPolicyDir, '.quality-center', 'run-state.json'),
    JSON.stringify({
      schemaVersion: '1',
      runId: 'run-policy-manual',
      mode: 'manual',
      scopes: ['all'],
      declaredPhases: ['static_fix'],
      phase: 'static_fix',
      status: 'running',
      actor: { kind: 'mcp' },
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      lastEventSeq: 1,
      revision: '1',
      packageBuilds: 0,
      blocked: []
    }, null, 2),
    'utf8'
  );
  const manualAllowedCall = await client.request('tools/call', {
    name: 'quality_finalize',
    arguments: { path: manualPolicyDir, eligibleRemaining: 0 }
  });
  const manualAllowed = JSON.parse(manualAllowedCall.result?.content?.[0]?.text ?? '{}');
  check(
    'requireTests=false 不强制测试，maxManualItems 放开人工项',
    manualAllowed.readiness?.level === 'ready' && manualAllowed.releaseReady === true &&
      manualAllowed.completion?.manual === manualAllowed.counts?.manual &&
      manualAllowed.completion?.manual === 2 &&
      (manualAllowed.scopeCoverage ?? []).some((item) => item.scope === 'consolidation' && item.openCount === 1),
    JSON.stringify(manualAllowed.readiness)
  );
  fs.writeFileSync(
    path.join(manualPolicyDir, '.quality-center', 'release-policy.json'),
    JSON.stringify({ requireTests: false, maxManualItems: 0 }, null, 2),
    'utf8'
  );
  const manualBlockedCall = await client.request('tools/call', {
    name: 'quality_finalize',
    arguments: { path: manualPolicyDir, eligibleRemaining: 0 }
  });
  const manualBlocked = JSON.parse(manualBlockedCall.result?.content?.[0]?.text ?? '{}');
  check(
    '人工项超过 release-policy.json 阈值时降为 conditional',
    manualBlocked.readiness?.level === 'conditional' &&
      String(manualBlocked.readiness?.conditions ?? '').includes('超过发布策略阈值'),
    JSON.stringify(manualBlocked.readiness)
  );
  // 范围覆盖必须读授权，而不是可能为空的 run-state.scopes；未授权族是 awaiting，不是 not-run
  const coverageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qc-scope-coverage-'));
  fs.mkdirSync(path.join(coverageDir, '.quality-center'), { recursive: true });
  fs.writeFileSync(
    path.join(coverageDir, '.quality-center', 'issues.json'),
    JSON.stringify({
      generatedAt: new Date().toISOString(),
      issues: [
        { source: 'spotbugs', severity: 'medium', rule: 'SE_NO_SERIALVERSIONID', message: 'serialVersionUID', file: 'A.java', line: 1 },
        { source: 'spotbugs', severity: 'medium', rule: 'SE_NO_SERIALVERSIONID', message: 'serialVersionUID', file: 'B.java', line: 1 },
        { source: 'checkstyle', severity: 'low', rule: 'UnusedImports', message: 'unused', file: 'C.java', line: 1 },
        { source: 'gitleaks', severity: 'high', rule: 'generic-api-key', message: 'secret', file: 'application.yml', line: 1 }
      ],
      summary: { total: 4, spotbugs: 2, checkstyle: 1, gitleaks: 1, medium: 2, low: 1, high: 1 }
    }, null, 2),
    'utf8'
  );
  fs.writeFileSync(
    path.join(coverageDir, '.quality-center', 'build-result.json'),
    JSON.stringify({ ok: true, at: new Date().toISOString(), tests: { state: 'skipped', total: 0, failures: 0, errors: 0, skipped: 1 } }, null, 2),
    'utf8'
  );
  const nowIso = new Date().toISOString();
  const coverageAuth = {
    schemaVersion: '1',
    authorizationId: 'auth-scope-coverage',
    status: 'active',
    grantedAt: nowIso,
    grantedBy: 'verify',
    expiresAt: new Date(Date.now() + 2 * 24 * 3600 * 1000).toISOString(),
    runId: null,
    oneRunOnly: false,
    terminalPolicy: 'report-and-finish',
    scopes: ['all'],
    upgrade: {
      runTests: false,
      buildGate: 'package',
      crossLine: { mode: 'allow-list', packages: [] },
      dependencyManagement: { mode: 'allow-list', packages: [] }
    },
    static: {
      families: { accepted: ['unicode-case'], rejected: [], manual: [] },
      maxBatch: 50,
      sampleDiffRequired: false
    },
    release: { maxManualItems: 500, requireTests: false },
    secrets: { mode: 'report-only', rotationConfirmedBy: 'verify', rotationConfirmedAt: nowIso },
    risks: { accepted: [] },
    binding: { policyFingerprint: authApi.policyFingerprint(coverageDir) }
  };
  fs.writeFileSync(
    path.join(coverageDir, '.quality-center', 'authorization.json'),
    JSON.stringify(coverageAuth, null, 2),
    'utf8'
  );
  const coverageResult = finalizeApi.finalizeRun(coverageDir, {});
  const coverageSummary = authorizeApi.authorizationSummary(coverageAuth);
  const staticScope = (coverageResult.scopeCoverage ?? []).find((item) => item.scope === 'static');
  check(
    '授权摘要暴露部分覆盖，不把 all 当成全族全 DM',
    coverageSummary.includes('范围覆盖：静态族 1/') &&
      coverageSummary.includes('dependencyManagement 0 个') &&
      coverageSummary.includes('未列项终态记待授权'),
    coverageSummary
  );
  check(
    '范围覆盖以 authorization.scopes 为准：未授权族记 awaiting，不误判 not-run',
    coverageResult.status === 'completed' &&
      staticScope?.authorizationLevel === 'partial' &&
      staticScope?.authorizedFamilies === 1 &&
      staticScope?.executableOpen === 0 &&
      staticScope?.awaitingCount === 2 &&
      staticScope?.status === 'awaiting-authorization',
    JSON.stringify({ status: coverageResult.status, static: staticScope, readiness: coverageResult.readiness })
  );
  const serialAuth = {
    ...coverageAuth,
    static: {
      families: { accepted: ['serial-version'], rejected: [], manual: [] },
      maxBatch: 50,
      sampleDiffRequired: false
    }
  };
  fs.writeFileSync(
    path.join(coverageDir, '.quality-center', 'authorization.json'),
    JSON.stringify(serialAuth, null, 2),
    'utf8'
  );
  const notRunResult = finalizeApi.finalizeRun(coverageDir, { allowPartial: true });
  const notRunStatic = (notRunResult.scopeCoverage ?? []).find((item) => item.scope === 'static');
  check(
    '已授权静态项未进阶段仍是 not-run，finalize 阻断',
    notRunResult.status === 'blocked' &&
      notRunStatic?.executableOpen === 2 &&
      notRunStatic?.status === 'not-run',
    JSON.stringify({ status: notRunResult.status, static: notRunStatic, readiness: notRunResult.readiness })
  );

  fs.rmSync(coverageDir, { recursive: true, force: true });
  fs.rmSync(familyDir, { recursive: true, force: true });
  fs.rmSync(policyDir, { recursive: true, force: true });
  fs.rmSync(manualPolicyDir, { recursive: true, force: true });

  // 旧扫描结果不得收尾：否则 AI 改完文件直接 finalize，面板永远看不到复扫
  const issuesPath = path.join(dir, '.quality-center', 'issues.json');
  const staleIssues = JSON.parse(fs.readFileSync(issuesPath, 'utf8'));
  staleIssues.generatedAt = '2020-01-01T00:00:00.000Z';
  fs.writeFileSync(issuesPath, JSON.stringify(staleIssues, null, 2), 'utf8');
  const staleFinalize = await client.request('tools/call', { name: 'quality_finalize', arguments: { path: dir } });
  const staleResult = JSON.parse(staleFinalize.result?.content?.[0]?.text ?? '{}');
  check('finalize 拒绝早于源码变更的旧扫描', staleResult.ok === false && String(staleResult.reason).includes('扫描结果早于源码'));
  fs.writeFileSync(issuesPath, JSON.stringify(ISSUES, null, 2), 'utf8');

  const grouped = await client.request('tools/call', {
    name: 'quality_upgrade_plan',
    arguments: { path: dir, group: 'framework', reuse: true, top: 1 }
  });
  const groupedPlan = JSON.parse(grouped.result?.content?.[0]?.text ?? '{}');
  if (groupedPlan.empty) {
    check(
      'MCP plan 无可升级项时返回 empty（不生成第二个计划）',
      groupedPlan.candidateCount === 0 && typeof groupedPlan.hint === 'string',
      JSON.stringify(groupedPlan)
    );
  } else {
    check(
      'MCP plan 默认按组返回',
      groupedPlan.groupShown === 'framework' &&
        Array.isArray(groupedPlan.candidates) &&
        groupedPlan.candidates.every((item) => item.group === 'framework') &&
        groupedPlan.patchPreview === undefined,
      JSON.stringify({ group: groupedPlan.groupShown, n: groupedPlan.candidates?.length })
    );
  }
  const gateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qc-release-gate-e2e-'));
  fs.mkdirSync(path.join(gateDir, '.quality-center'), { recursive: true });
  fs.writeFileSync(
    path.join(gateDir, '.quality-center', 'issues.json'),
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        inputs: { pomHash: '' },
        issues: [],
        summary: { total: 0 },
        gateFacts: {
          rawTotal: 0,
          rawBySeverity: { critical: 0, high: 0, medium: 0, low: 0, info: 0 },
          rawBySource: {},
          mutedTotal: 0,
          ignoredTotal: 0
        },
        scanMeta: {
          mute: [],
          aggregate: false,
          trivy: { version: 'test', usedBuildArtifacts: true, onlyFixed: false, dbFresh: true }
        }
      },
      null,
      2
    ),
    'utf8'
  );
  fs.writeFileSync(
    path.join(gateDir, '.quality-center', 'build-result.json'),
    JSON.stringify(
      { ok: true, gate: 'package', at: new Date().toISOString(), tests: { state: 'executed', total: 10, failures: 0, errors: 0, skipped: 0 } },
      null,
      2
    ),
    'utf8'
  );
  fs.writeFileSync(
    path.join(gateDir, '.quality-center', 'release-gate.json'),
    JSON.stringify({ schemaVersion: '2', enabled: true, waivers: [] }, null, 2),
    'utf8'
  );
  const gateOnCall = await client.request('tools/call', {
    name: 'quality_finalize',
    arguments: { path: gateDir, eligibleRemaining: 0 }
  });
  const gateOn = JSON.parse(gateOnCall.result?.content?.[0]?.text ?? '{}');
  check(
    'release-gate 开启时 finalize 输出 PASS 并写入报告',
    gateOn.release?.decision === 'PASS' &&
      fs.readFileSync(path.join(gateDir, '.quality-center', 'final-report.md'), 'utf8').includes('## 生产准入（通过）'),
    JSON.stringify({ decision: gateOn.release?.decision, why: gateOn.release?.whyNotPass })
  );
  const gateCli = JSON.parse(run(['release-gate', gateDir, '--json']).out);
  check(
    'release-gate CLI 读回当前 PASS',
    gateCli.enabled === true && gateCli.decision === 'PASS' && gateCli.freshness === 'current',
    JSON.stringify(gateCli)
  );
  // finalize 后改源码/pom，旧 PASS 必须变成 STALE，而不是继续放行。
  fs.writeFileSync(path.join(gateDir, 'pom.xml'), '<project/>', 'utf8');
  const staleGate = run(['release-gate', gateDir, '--json', '--require-pass']);
  const staleGateJson = JSON.parse(staleGate.out);
  check(
    '源码/pom 改动后 release-gate 返回 STALE 且退出 2',
    staleGate.code === 2 && staleGateJson.freshness === 'stale',
    JSON.stringify({ code: staleGate.code, result: staleGateJson })
  );
  const badGateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qc-release-bad-config-'));
  fs.mkdirSync(path.join(badGateDir, '.quality-center'), { recursive: true });
  fs.writeFileSync(
    path.join(badGateDir, '.quality-center', 'release-gate.json'),
    '{bad json',
    'utf8'
  );
  const badGate = run(['release-gate', badGateDir, '--json']);
  const badGateJson = JSON.parse(badGate.out);
  check(
    '损坏配置不再静默关闭，CLI 明确失败并退出 2',
    badGate.code === 2 && badGateJson.invalid === true && Array.isArray(badGateJson.errors),
    JSON.stringify({ code: badGate.code, result: badGateJson })
  );
  fs.rmSync(badGateDir, { recursive: true, force: true });

  // 只扫静态来源时，Trivy 不在本轮证据里；即使构建到 package，也不能把 CVE 判成清零。
  const noTrivyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qc-release-gate-no-trivy-'));
  fs.mkdirSync(path.join(noTrivyDir, '.quality-center'), { recursive: true });
  fs.writeFileSync(
    path.join(noTrivyDir, '.quality-center', 'issues.json'),
    JSON.stringify(
      { generatedAt: new Date().toISOString(), scanSources: ['checkstyle'], issues: [], summary: { total: 0 } },
      null,
      2
    ),
    'utf8'
  );
  fs.writeFileSync(
    path.join(noTrivyDir, '.quality-center', 'build-result.json'),
    JSON.stringify(
      { ok: true, gate: 'package', at: new Date().toISOString(), tests: { state: 'executed', total: 10, failures: 0, errors: 0, skipped: 0 } },
      null,
      2
    ),
    'utf8'
  );
  fs.writeFileSync(
    path.join(noTrivyDir, '.quality-center', 'release-gate.json'),
    JSON.stringify({ schemaVersion: '2', enabled: true, waivers: [] }, null, 2),
    'utf8'
  );
  const noTrivyFinalCall = await client.request('tools/call', {
    name: 'quality_finalize',
    arguments: { path: noTrivyDir, eligibleRemaining: 0 }
  });
  const noTrivyFinal = JSON.parse(noTrivyFinalCall.result?.content?.[0]?.text ?? '{}');
  check(
    '只扫非 Trivy 来源时 release-gate 不判 PASS',
    noTrivyFinal.release?.decision === 'DENY' &&
      (noTrivyFinal.release?.whyNotPass || []).some((item) => item.includes('Trivy')),
    JSON.stringify({ decision: noTrivyFinal.release?.decision, why: noTrivyFinal.release?.whyNotPass })
  );
  fs.rmSync(noTrivyDir, { recursive: true, force: true });

  // 证据绑定豁免的完整闭环：DENY → 带证据 WAIVER → 移除后 revoked。
  const waiveDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qc-release-waive-'));
  fs.mkdirSync(path.join(waiveDir, '.quality-center'), { recursive: true });
  fs.writeFileSync(
    path.join(waiveDir, '.quality-center', 'issues.json'),
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        inputs: { pomHash: '' },
        scanSources: ['checkstyle', 'gitleaks', 'trivy', 'spotbugs', 'qcsec', 'astgrep'],
        issues: [{ source: 'trivy', severity: 'high', rule: 'CVE-2024-0001', file: '', line: 0, package: 'commons-io:commons-io', installedVersion: '2.11.0' }],
        summary: { total: 1, high: 1, trivy: 1 },
        gateFacts: {
          rawTotal: 1,
          rawBySeverity: { critical: 0, high: 1, medium: 0, low: 0, info: 0 },
          rawBySource: { trivy: 1 },
          mutedTotal: 0,
          ignoredTotal: 0
        },
        scanMeta: {
          mute: [],
          aggregate: false,
          trivy: { version: 'test', usedBuildArtifacts: true, onlyFixed: false, dbFresh: true }
        }
      },
      null,
      2
    ),
    'utf8'
  );
  fs.writeFileSync(
    path.join(waiveDir, '.quality-center', 'build-result.json'),
    JSON.stringify(
      { ok: true, gate: 'package', at: new Date().toISOString(), tests: { state: 'executed', total: 10, failures: 0, errors: 0, skipped: 0 } },
      null,
      2
    ),
    'utf8'
  );
  const waiveGatePath = path.join(waiveDir, '.quality-center', 'release-gate.json');
  fs.writeFileSync(waiveGatePath, JSON.stringify({ schemaVersion: '2', enabled: true, waivers: [] }, null, 2), 'utf8');
  const waiveCall = async () =>
    JSON.parse(
      (
        await client.request('tools/call', {
          name: 'quality_finalize',
          arguments: { path: waiveDir, eligibleRemaining: 0 }
        })
      ).result?.content?.[0]?.text ?? '{}'
    );
  const beforeWaive = await waiveCall();
  check(
    '证据绑定豁免前为 DENY',
    beforeWaive.release?.decision === 'DENY' && beforeWaive.release?.evidence?.build,
    JSON.stringify({ decision: beforeWaive.release?.decision })
  );
  fs.writeFileSync(
    waiveGatePath,
    JSON.stringify(
      {
        schemaVersion: '2',
        enabled: true,
        waivers: [
          {
            check: 'high',
            maxCount: 1,
            reasonCode: 'FALSE_POSITIVE',
            control: 'RUNTIME_MONITOR',
            owner: 'owner-a',
            approvedBy: 'approver-b',
            expiresAt: '2030-01-01T00:00:00.000Z',
            evidence: beforeWaive.release.evidence
          }
        ]
      },
      null,
      2
    ),
    'utf8'
  );
  const afterWaive = await waiveCall();
  check(
    '带同批证据的豁免生效为 WAIVER',
    afterWaive.release?.decision === 'WAIVER' &&
      afterWaive.release?.waiverStates?.[0]?.status === 'applied',
    JSON.stringify({ decision: afterWaive.release?.decision, states: afterWaive.release?.waiverStates })
  );
  const ledgerAfterWaive = fs
    .readFileSync(path.join(waiveDir, '.quality-center', 'release-waiver-ledger.jsonl'), 'utf8')
    .trim()
    .split(/\r?\n/);
  check('豁免首次生效写一条 granted', ledgerAfterWaive.length === 1 && ledgerAfterWaive[0].includes('"granted"'));
  await waiveCall();
  check(
    '重复 finalize 不重复写台账',
    fs
      .readFileSync(path.join(waiveDir, '.quality-center', 'release-waiver-ledger.jsonl'), 'utf8')
      .trim()
      .split(/\r?\n/).length === 1
  );
  fs.writeFileSync(waiveGatePath, JSON.stringify({ schemaVersion: '2', enabled: true, waivers: [] }, null, 2), 'utf8');
  const afterRevoke = await waiveCall();
  const ledgerAfterRevoke = fs
    .readFileSync(path.join(waiveDir, '.quality-center', 'release-waiver-ledger.jsonl'), 'utf8')
    .trim()
    .split(/\r?\n/);
  check(
    '移除豁免后记 revoked 且回到 DENY',
    afterRevoke.release?.decision === 'DENY' &&
      ledgerAfterRevoke.length === 2 &&
      ledgerAfterRevoke[1].includes('"revoked"'),
    JSON.stringify({ decision: afterRevoke.release?.decision, lines: ledgerAfterRevoke.length })
  );
  await waiveCall();
  check(
    '移除后重复 finalize 不再写 revoked',
    fs
      .readFileSync(path.join(waiveDir, '.quality-center', 'release-waiver-ledger.jsonl'), 'utf8')
      .trim()
      .split(/\r?\n/).length === 2
  );
  fs.rmSync(waiveDir, { recursive: true, force: true });
  fs.writeFileSync(
    path.join(gateDir, '.quality-center', 'release-gate.json'),
    JSON.stringify({ schemaVersion: '2', enabled: false, waivers: [] }, null, 2),
    'utf8'
  );
  const gateOffCall = await client.request('tools/call', {
    name: 'quality_finalize',
    arguments: { path: gateDir, eligibleRemaining: 0 }
  });
  const gateOff = JSON.parse(gateOffCall.result?.content?.[0]?.text ?? '{}');
  check(
    'release-gate 关闭时 finalize 不输出 release 且报告不留标题',
    gateOff.release === undefined &&
      !fs.readFileSync(path.join(gateDir, '.quality-center', 'final-report.md'), 'utf8').includes('## 生产准入'),
    JSON.stringify({ release: gateOff.release })
  );
  const gateStatus = JSON.parse(run(['status', gateDir, '--json']).out);
  check(
    'release-gate 关闭时 status 不输出 release',
    gateStatus.release === undefined,
    JSON.stringify({ release: gateStatus.release })
  );
  const gateCliOff = JSON.parse(run(['release-gate', gateDir, '--json']).out);
  check(
    'release-gate 关闭时 CLI 不计算',
    gateCliOff.enabled === false && gateCliOff.decision === null,
    JSON.stringify(gateCliOff)
  );
  fs.rmSync(gateDir, { recursive: true, force: true });

  const secretDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qc-release-gate-secret-'));
  fs.mkdirSync(path.join(secretDir, '.quality-center'), { recursive: true });
  fs.writeFileSync(
    path.join(secretDir, '.quality-center', 'issues.json'),
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        issues: [{ source: 'gitleaks', severity: 'high', rule: 'generic-api-key', file: 'application.yml', line: 3 }],
        summary: { total: 1, gitleaks: 1, high: 1 }
      },
      null,
      2
    ),
    'utf8'
  );
  fs.writeFileSync(
    path.join(secretDir, '.quality-center', 'build-result.json'),
    JSON.stringify(
      { ok: true, gate: 'package', at: new Date().toISOString(), tests: { state: 'executed', total: 10, failures: 0, errors: 0, skipped: 0 } },
      null,
      2
    ),
    'utf8'
  );
  fs.writeFileSync(
    path.join(secretDir, '.quality-center', 'release-gate.json'),
    JSON.stringify({ schemaVersion: '2', enabled: true, waivers: [] }, null, 2),
    'utf8'
  );
  const secretCall = await client.request('tools/call', {
    name: 'quality_finalize',
    arguments: { path: secretDir, eligibleRemaining: 0 }
  });
  const secretResult = JSON.parse(secretCall.result?.content?.[0]?.text ?? '{}');
  check(
    '无 plan 时 gitleaks 仍进入 release 硬门禁',
    secretResult.release?.decision === 'DENY' &&
      secretResult.release.checks.find((item) => item.id === 'secrets')?.actual === 1 &&
      secretResult.readiness?.blockers?.some((item) => item.includes('密钥')),
    JSON.stringify({ release: secretResult.release, readiness: secretResult.readiness })
  );
  fs.rmSync(secretDir, { recursive: true, force: true });

  client.close();

  console.log('8) 分组推进：跨线拒绝 → 逐组落盘 → 回滚');
  const dir2 = prepare();
  const plan2 = JSON.parse(run(['upgrade', 'plan', dir2, '--json']).out);
  const pom2 = path.join(dir2, 'pom.xml');
  const original2 = fs.readFileSync(pom2, 'utf8');
  check('计划里存在跨大版本候选', plan2.candidates.some((item) => item.crossLine));
  const deny = run([
    'upgrade',
    'apply',
    dir2,
    '--plan',
    plan2.planId,
    '--hash',
    plan2.pomHash,
    '--write',
    '--group',
    'cross-line'
  ]);
  check('跨线组默认被拒绝（退出码 2）', deny.code === 2, deny.out.trim());
  check('拒绝后 pom 未变化', fs.readFileSync(pom2, 'utf8') === original2);

  const fw = run([
    'upgrade',
    'apply',
    dir2,
    '--plan',
    plan2.planId,
    '--hash',
    plan2.pomHash,
    '--write',
    '--group',
    'framework',
    '--json'
  ]);
  const fwResult = fw.code === 0 ? JSON.parse(fw.out) : {};
  check('框架组落盘成功', fw.code === 0, fw.err.trim());
  check('只落了框架组（partial + nextGroup）', fwResult.partial === true && !!fwResult.nextGroup, JSON.stringify(fwResult.nextGroup));
  check('框架组后 Spring Boot = 2.7.18', fs.readFileSync(pom2, 'utf8').includes('<version>2.7.18</version>'));
  const partialCheck = run(['upgrade', 'check', dir2, '--plan', plan2.planId]);
  check('check 报 partial', partialCheck.code === 1 && partialCheck.out.includes('partial'), partialCheck.out.trim());

  const rev = run(['upgrade', 'revert', dir2, '--plan', plan2.planId]);
  check('回滚退出码 0', rev.code === 0, rev.err.trim());
  check('回滚后 pom 与计划前一致', fs.readFileSync(pom2, 'utf8') === original2);
  const afterRevert = run(['upgrade', 'check', dir2, '--plan', plan2.planId]);
  check('回滚后 check 回到 pending', afterRevert.out.includes('pending'), afterRevert.out.trim());
  check('pending 用进度符号而不是失败叉号', !afterRevert.out.trimStart().startsWith('✗') && afterRevert.out.includes('待落盘'), afterRevert.out.trim());

  const replay = run([
    'upgrade',
    'apply',
    dir2,
    '--plan',
    plan2.planId,
    '--hash',
    plan2.pomHash,
    '--write',
    '--group',
    'framework'
  ]);
  check('回滚后可重新推进', replay.code === 0, replay.err.trim());

  console.log('9) scan 摘要：默认不带全量、delta 只比变化');
  const { digestScan } = await import(pathToFileURL(path.join(ROOT, 'out', 'scanDigest.js')).href);
  const baseIssue = (over) => ({
    id: 1,
    source: 'trivy',
    severity: 'high',
    severityLabel: '高危',
    rule: 'CVE-2024-0001',
    file: '',
    abs: '',
    line: 0,
    column: 0,
    message: 'm',
    zhSummary: '说明',
    advice: '',
    fixable: false,
    package: 'a:b',
    installedVersion: '1.0.0',
    fixedVersion: '1.0.1',
    cvss: 7.5,
    cwe: [],
    ...over
  });
  const dir3 = prepare();
  const payloadA = {
    schemaVersion: '2',
    generatedAt: '2026-01-01T00:00:00.000Z',
    projectRoot: dir3,
    summary: { total: 3 },
    issues: [baseIssue({ id: 1 }), baseIssue({ id: 2, rule: 'CVE-2' }), baseIssue({ id: 3, rule: 'CVE-3' })],
    ignored: [],
    suggestions: [],
    errors: [],
    skipped: [],
    missingTools: [],
    buildHint: '',
    files: { issuesJson: '.quality-center/issues.json' },
    nextActions: []
  };
  const digestA = digestScan(dir3, payloadA, { top: 2 });
  check('summary 不带全量 issues', digestA.body.issues === undefined);
  check('summary 只给 Top N', digestA.body.top.length === 2 && digestA.body.issueCount === 3);
  check('摘要提示明细位置', typeof digestA.body.detailHint === 'string' && digestA.body.files?.issuesJson);

  const payloadB = {
    ...payloadA,
    generatedAt: '2026-01-02T00:00:00.000Z',
    summary: { total: 3 },
    issues: [baseIssue({ id: 1 }), baseIssue({ id: 4, rule: 'CVE-4' }), baseIssue({ id: 5, rule: 'CVE-5' })]
  };
  const digestB = digestScan(dir3, payloadB, { delta: true });
  check('delta 统计新增/消失', digestB.body.delta.added === 2 && digestB.body.delta.removed === 2, JSON.stringify(digestB.body.delta));
  check('delta 带基线时间', digestB.body.delta.baseline === payloadA.generatedAt);

  const { projectStatus } = await import(pathToFileURL(path.join(ROOT, 'out', 'status.js')).href);
  const statusDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qc-status-'));
  fs.writeFileSync(path.join(statusDir, 'pom.xml'), '<project/>');
  const projectStat = projectStatus(statusDir);
  check('status 一屏给出 pom 哈希', typeof projectStat.pom.hash === 'string' && projectStat.pom.hash.startsWith('sha256:'));
  check('status 列出三个工具', projectStat.tools.length === 3);
  check('status 未扫描时 hasResult=false', projectStat.scan.hasResult === false);
  check('status 未扫描时引导先扫描', projectStat.nextStep.includes('扫描'), projectStat.nextStep);
  fs.rmSync(statusDir, { recursive: true, force: true });

  console.log('10) 下一动作状态机 + 交接文件 + 失败翻译');
  const nextDir = prepare();
  const next1 = JSON.parse(run(['next', nextDir, '--json']).out);
  check(
    '未计划时 next 指向 plan',
    next1.state === 'no-plan' && next1.action === 'plan' && next1.command.includes('upgrade plan'),
    JSON.stringify({ state: next1.state, action: next1.action })
  );
  check('next 刷新 handoff.md', fs.existsSync(path.join(nextDir, '.quality-center', 'handoff.md')));
  const handoff = fs.readFileSync(path.join(nextDir, '.quality-center', 'handoff.md'), 'utf8');
  check('handoff 含下一步与硬性规则', handoff.includes('## 下一步') && handoff.includes('一次只推进一组'));

  run(['upgrade', 'plan', nextDir, '--reuse', '--json']);
  const next2 = JSON.parse(run(['next', nextDir, '--json']).out);
  check(
    '计划后 next 只指向 framework 组',
    next2.action === 'apply' &&
      next2.plan?.nextGroup === 'framework' &&
      next2.command.includes('--group framework') &&
      next2.command.includes('--write'),
    JSON.stringify({ action: next2.action, group: next2.plan?.nextGroup })
  );
  check('next 命令带当前 pomHash', next2.command.includes(next2.pom.hash));

  const overrideDir = prepare();
  fs.writeFileSync(
    path.join(overrideDir, 'pom.xml'),
    POM.replace('<java.version>8</java.version>', '<java.version>8</java.version>\n    <okhttp.version>4.1.0</okhttp.version>'),
    'utf8'
  );
  run(['upgrade', 'plan', overrideDir, '--reuse', '--json']);
  const overrideNext = JSON.parse(run(['next', overrideDir, '--json']).out);
  check(
    '框架组落盘前预检属性覆盖',
    overrideNext.warnings?.some((item) => item.code === 'property-override' && item.message.includes('okhttp.version')),
    JSON.stringify(overrideNext.warnings)
  );

  const explainDir = prepare();
  fs.writeFileSync(
    path.join(explainDir, '.quality-center', 'build.log'),
    [
      '[INFO] BUILD FAILURE',
      '[ERROR] Non-resolvable import POM: Could not find artifact com.squareup.okhttp3:okhttp-bom:pom:4.1.0 in central',
      '[ERROR] @ org.springframework.boot:spring-boot-dependencies:2.7.18'
    ].join('\n'),
    'utf8'
  );
  fs.writeFileSync(
    path.join(explainDir, 'pom.xml'),
    POM.replace('<java.version>8</java.version>', '<java.version>8</java.version>\n    <okhttp.version>4.1.0</okhttp.version>'),
    'utf8'
  );
  const explain = JSON.parse(run(['explain', explainDir, '--json']).out);
  check(
    'explain 识别属性覆盖 BOM',
    explain.kind === 'property-collision' && explain.cause.includes('okhttp.version') && explain.suggestion.includes('family'),
    JSON.stringify({ kind: explain.kind, cause: explain.cause })
  );

  const failureFindDir = prepare();
  fs.writeFileSync(
    path.join(failureFindDir, '.quality-center', 'build.log'),
    [
      '[INFO] BUILD FAILURE',
      '[ERROR] Non-resolvable import POM: Failure to find com.squareup.okhttp3:okhttp-bom:pom:4.1.0 in https://maven.aliyun.com/repository/public/ was cached in the local repository',
      '[ERROR] @ org.springframework.boot:spring-boot-dependencies:2.7.18'
    ].join('\n'),
    'utf8'
  );
  fs.writeFileSync(
    path.join(failureFindDir, 'pom.xml'),
    POM.replace('<java.version>8</java.version>', '<java.version>8</java.version>\n    <okhttp.version>4.1.0</okhttp.version>'),
    'utf8'
  );
  const failureFind = JSON.parse(run(['explain', failureFindDir, '--json']).out);
  check(
    'explain 识别 Maven Failure to find',
    failureFind.kind === 'property-collision' && failureFind.cause.includes('okhttp.version'),
    JSON.stringify({ kind: failureFind.kind, cause: failureFind.cause })
  );

  const failureDir = prepare();
  const failurePlan = JSON.parse(run(['upgrade', 'plan', failureDir, '--json']).out);
  run([
    'upgrade',
    'apply',
    failureDir,
    '--plan',
    failurePlan.planId,
    '--hash',
    failurePlan.pomHash,
    '--write',
    '--allow-cross-line'
  ]);
  fs.writeFileSync(
    path.join(failureDir, '.quality-center', 'build-result.json'),
    JSON.stringify({
      ok: false,
      code: 1,
      at: new Date().toISOString(),
      seconds: 1,
      pomHash: sha256(fs.readFileSync(path.join(failureDir, 'pom.xml'), 'utf8'))
    }),
    'utf8'
  );
  const nextFail = JSON.parse(run(['next', failureDir, '--json']).out);
  check(
    '构建失败时 next 先给 explain',
    nextFail.state === 'build-failed' && nextFail.action === 'explain',
    JSON.stringify({ state: nextFail.state, action: nextFail.action })
  );

  const verifyDir = prepare();
  const verifyPlan = JSON.parse(run(['upgrade', 'plan', verifyDir, '--json']).out);
  run([
    'upgrade',
    'apply',
    verifyDir,
    '--plan',
    verifyPlan.planId,
    '--hash',
    verifyPlan.pomHash,
    '--write',
    '--allow-cross-line'
  ]);
  fs.writeFileSync(
    path.join(verifyDir, '.quality-center', 'build-result.json'),
    JSON.stringify({
      ok: true,
      code: 0,
      at: new Date().toISOString(),
      seconds: 1,
      pomHash: sha256(fs.readFileSync(path.join(verifyDir, 'pom.xml'), 'utf8'))
    }),
    'utf8'
  );
  const nextVerify = JSON.parse(run(['next', verifyDir, '--json']).out);
  check(
    '构建通过后 next 指向复扫验收',
    nextVerify.state === 'verify' && nextVerify.action === 'rescan',
    JSON.stringify({ state: nextVerify.state, action: nextVerify.action })
  );

  const promptRun = run(['prompt', nextDir, '--drive']);
  const drivePrompt = promptRun.out;
  check('CLI prompt 输出全权推进指令', promptRun.code === 0 && drivePrompt.includes('你已被授权驱动'));
  check('全权推进包含循环与退出条件', drivePrompt.includes('执行循环') && drivePrompt.includes('退出条件'));
  check('全权推进要求逐轮重取状态', drivePrompt.includes('每轮都重新 qc next') && drivePrompt.includes('原样执行 next 返回的 command'));
  check('全权推进禁止手改 pom 与跳测试', drivePrompt.includes('禁止手改') && drivePrompt.includes('跳过测试'));
  check(
    '全权推进启动前先确认 JDK 与门禁',
    drivePrompt.includes('启动前确认') &&
      drivePrompt.includes('JDK') &&
      drivePrompt.includes('buildGate') &&
      drivePrompt.includes('未回答不得执行 apply'),
    drivePrompt.slice(0, 300)
  );
  check(
    '回答冲突时调整策略并重新生成计划',
    drivePrompt.includes('用户回答与当前计划冲突') &&
      drivePrompt.includes('upgrade-policy.json') &&
      drivePrompt.includes('targetJavaVersion') &&
      drivePrompt.includes('qc upgrade plan .') &&
      drivePrompt.includes('不要 `--reuse`'),
    drivePrompt.slice(0, 900)
  );

  console.log('\n11) 源码升 JDK：策略改 targetJavaVersion 后生成新计划');
  const java17Dir = prepare();
  fs.writeFileSync(
    path.join(java17Dir, '.quality-center', 'upgrade-policy.json'),
    JSON.stringify(
      {
        schemaVersion: '1',
        frameworkTargets: { '8': '2.7.18', '17': '3.2.12' },
        targetJavaVersion: '17',
        allowNextFrameworkLine: true,
        forbiddenPackages: [],
        buildGate: 'package',
        mavenArgs: [],
        runTestsOnNextLine: true
      },
      null,
      2
    ),
    'utf8'
  );
  const java17PlanRun = run(['upgrade', 'plan', java17Dir, '--json']);
  const java17Plan = java17PlanRun.code === 0 ? JSON.parse(java17PlanRun.out) : {};
  check('Java 17 计划生成成功', java17PlanRun.code === 0, java17PlanRun.err.trim());
  check('计划目标 Java = 17', java17Plan.project?.javaVersion === '17', String(java17Plan.project?.javaVersion));
  check('计划框架目标 = 3.2.12', java17Plan.project?.frameworkTarget === '3.2.12', String(java17Plan.project?.frameworkTarget));
  check(
    '计划包含 java.version 属性迁移',
    Array.isArray(java17Plan.candidates) &&
      java17Plan.candidates.some(
        (item) => item.packageName === 'java.version' && item.mode === 'project-property' && item.to === '17'
      ),
    JSON.stringify(java17Plan.candidates?.map((item) => item.packageName) ?? [])
  );
  check(
    'java.version 与框架同组落盘',
    java17Plan.groups?.find((group) => group.name === 'framework')?.candidates.includes('java.version') === true,
    JSON.stringify(java17Plan.groups ?? [])
  );
  check(
    '授权的 Boot 3 父 POM 与 Java 版本同组，不再要求跨线确认',
    java17Plan.groups?.find((group) => group.name === 'framework')?.candidates.includes('org.springframework.boot:spring-boot-starter-parent') === true &&
      java17Plan.candidates?.find((item) => item.packageName === 'java.version')?.crossLine === false,
    JSON.stringify(java17Plan.candidates ?? [])
  );
  const java17Diff = fs.readFileSync(path.join(java17Dir, '.quality-center', 'upgrade', java17Plan.planId, 'pom.diff'), 'utf8');
  check('pom.diff 含 8 → 17', java17Diff.includes('-    <java.version>8</java.version>') && java17Diff.includes('+    <java.version>17</java.version>'));

  console.log('\n12) 升级过程事件日志：plan / apply / 门禁 / 回滚都留档');
  const logDir = prepare();
  const logPlan = JSON.parse(run(['upgrade', 'plan', logDir, '--json']).out);
  const eventFile = path.join(logDir, '.quality-center', 'upgrade', 'upgrade-events.jsonl');
  const readEvents = () =>
    fs
      .readFileSync(eventFile, 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  const indexFile = path.join(logDir, '.quality-center', 'upgrade', 'index.json');
  const readIndex = () => JSON.parse(fs.readFileSync(indexFile, 'utf8'));

  check('plan 后写入事件流', fs.existsSync(eventFile));
  const createdEvent = readEvents().find((item) => item.action === 'plan.created' && item.planId === logPlan.planId);
  check(
    'plan.created 带来源与候选计数',
    createdEvent?.source === 'cli' && createdEvent?.stats?.candidates === logPlan.candidates.length,
    JSON.stringify(createdEvent?.stats)
  );
  check(
    'index.json 汇总计划为 pending',
    readIndex().plans?.find((item) => item.planId === logPlan.planId)?.state === 'pending'
  );

  run(['upgrade', 'apply', logDir, '--plan', logPlan.planId, '--hash', 'sha256:deadbeef', '--write']);
  const failEvent = readEvents().find((item) => item.action === 'apply.fail');
  check('错误哈希记为 apply.fail + pom-drift', failEvent?.code === 'pom-drift', String(failEvent?.code));

  run(['upgrade', 'apply', logDir, '--plan', logPlan.planId, '--hash', logPlan.pomHash, '--group', 'framework']);
  check(
    '预览记为 apply.preview（未落盘）',
    readEvents().some((item) => item.action === 'apply.preview' && item.durationMs !== undefined)
  );

  const writeRun = run([
    'upgrade',
    'apply',
    logDir,
    '--plan',
    logPlan.planId,
    '--hash',
    logPlan.pomHash,
    '--write',
    '--allow-cross-line',
    '--json'
  ]);
  const writeResult = writeRun.code === 0 ? JSON.parse(writeRun.out) : {};
  const writeEvent = readEvents().find((item) => item.action === 'apply.write');
  check(
    '落盘事件带包名与结果哈希',
    writeEvent?.packages?.length === writeResult.applied?.length && writeEvent?.hashAfter === writeResult.hashAfter,
    JSON.stringify({ packages: writeEvent?.packages, hashAfter: writeEvent?.hashAfter })
  );
  check(
    'index 随落盘推进到 applied',
    readIndex().plans?.find((item) => item.planId === logPlan.planId)?.state === 'applied'
  );

  const { recordUpgradeGate } = await import(pathToFileURL(path.join(ROOT, 'out', 'upgradeEvents.js')).href);
  recordUpgradeGate(
    logDir,
    logPlan.planId,
    'cli',
    { name: 'build', ok: false, exitCode: 1, durationMs: 1234, outputTail: 'BUILD FAILURE' },
    { stats: { cvesBefore: 5, cvesAfter: 2, resolved: 3 } }
  );
  const gateEvent = readEvents().find((item) => item.action === 'gate.result');
  check(
    '门禁结果落事件流（退出码/耗时/前后漏洞数）',
    gateEvent?.gate?.name === 'build' &&
      gateEvent?.gate?.exitCode === 1 &&
      gateEvent?.stats?.cvesBefore === 5 &&
      gateEvent?.stats?.resolved === 3,
    JSON.stringify(gateEvent?.gate)
  );
  const gatesFile = JSON.parse(
    fs.readFileSync(path.join(logDir, '.quality-center', 'upgrade', logPlan.planId, 'gates.json'), 'utf8')
  );
  check('gates.json 按计划留档', gatesFile.length === 1 && gatesFile[0].exitCode === 1);

  const revertRun = run(['upgrade', 'revert', logDir, '--plan', logPlan.planId]);
  check('回滚退出码 0', revertRun.code === 0, revertRun.err.trim());
  const revertEvent = readEvents().find((item) => item.action === 'revert.ok');
  check(
    '回滚事件保留步骤轨迹',
    revertEvent?.ok === true && Array.isArray(revertEvent?.steps) && revertEvent.steps.length > 0,
    JSON.stringify(revertEvent?.steps?.length)
  );
  check(
    'index 标记 reverted',
    readIndex().plans?.find((item) => item.planId === logPlan.planId)?.state === 'reverted'
  );

  const logRun = run(['upgrade', 'log', logDir, '--json']);
  const logPayload = logRun.code === 0 ? JSON.parse(logRun.out) : {};
  check(
    'upgrade log 读回事件与索引',
    logRun.code === 0 && logPayload.events?.length > 0 && logPayload.index?.plans?.length > 0
  );

  console.log('\n13) 计划过期 vs 漂移：0 落盘改 pom 只提示，不再永久阻塞');
  const staleDir = prepare();
  const stalePlan = JSON.parse(run(['upgrade', 'plan', staleDir, '--json']).out);
  const stalePom = path.join(staleDir, 'pom.xml');
  const staleOriginal = fs.readFileSync(stalePom, 'utf8');
  // 模拟用户 / AI 直接手改 pom（不走 apply）：加一行注释就会换哈希
  fs.writeFileSync(stalePom, staleOriginal.replace('</project>', '  <!-- 手工改动 -->\n</project>'), 'utf8');
  const staleCheck = run(['upgrade', 'check', staleDir]);
  check(
    '0 落盘改 pom 判 stale 而不是 drift',
    staleCheck.code === 1 && staleCheck.out.includes('stale'),
    staleCheck.out.trim()
  );
  check(
    'stale 提示直接 --replace 重新定基线',
    staleCheck.out.includes('--replace') && /不必回滚/.test(staleCheck.out),
    staleCheck.out.trim()
  );
  const staleNext = JSON.parse(run(['next', staleDir, '--json']).out);
  check('next 的 state = stale', staleNext.state === 'stale', String(staleNext.state));
  check(
    'stale 只占提示位，不占阻塞位',
    (staleNext.blockers || []).length === 0 &&
      (staleNext.warnings || []).some((item) => item.code === 'plan-stale'),
    JSON.stringify({ blockers: staleNext.blockers, warnings: staleNext.warnings })
  );
  check(
    'stale 的唯一动作是重新生成计划',
    staleNext.action === 'plan' && /upgrade plan . --replace/.test(staleNext.command || ''),
    staleNext.command
  );
  check('stale 仍能识别旧计划的 0 进度', staleNext.plan?.appliedCount === 0 && staleNext.plan?.planId === stalePlan.planId);
  check(
    'stale 卡带 hunk 数与前 3 处差异',
    staleNext.plan?.diffSummary &&
      staleNext.plan.diffSummary.hunks >= 1 &&
      Array.isArray(staleNext.plan.diffSummary.items) &&
      staleNext.plan.diffSummary.items.length >= 1 &&
      staleNext.plan.diffSummary.items.slice(0, 3).every(
        (item) => item.file === 'pom.xml' && Number.isInteger(item.line) && typeof item.old === 'string' && typeof item.new === 'string'
      ),
    JSON.stringify(staleNext.plan?.diffSummary)
  );
  const stalePlanDir = path.join(staleDir, '.quality-center', 'upgrade', stalePlan.planId);
  check(
    '计划落盘前后 pom 快照，供完整差异展开',
    fs.existsSync(path.join(stalePlanDir, 'pom.before.xml')) &&
      fs.existsSync(path.join(stalePlanDir, 'pom.after.xml'))
  );
  check(
    'stale 差异以计划目标快照为基线',
    staleNext.plan?.diffSummary?.basis === 'plan',
    JSON.stringify(staleNext.plan?.diffSummary?.basis)
  );
  check(
    'stale 仍带计划历史',
    Array.isArray(staleNext.plan?.history) &&
      staleNext.plan.history.length >= 1 &&
      staleNext.plan.history.some((item) => item.active === true),
    JSON.stringify(staleNext.plan?.history)
  );

  const driftDir = prepare();
  const driftPlan = JSON.parse(run(['upgrade', 'plan', driftDir, '--json']).out);
  const driftPom = path.join(driftDir, 'pom.xml');
  run([
    'upgrade',
    'apply',
    driftDir,
    '--plan',
    driftPlan.planId,
    '--hash',
    driftPlan.pomHash,
    '--write',
    '--group',
    'framework'
  ]);
  // 已有落盘后再手改 pom：这才是有覆盖风险的漂移，必须继续拦
  fs.appendFileSync(driftPom, '<!-- 落盘后又手改 -->\n', 'utf8');
  const driftCheck = run(['upgrade', 'check', driftDir]);
  check(
    '已有落盘后改 pom 仍是 drift',
    driftCheck.code === 1 && driftCheck.out.includes('drift'),
    driftCheck.out.trim()
  );
  const driftNext = JSON.parse(run(['next', driftDir, '--json']).out);
  check(
    'drift 仍然是阻塞项',
    driftNext.state === 'drift' && (driftNext.blockers || []).some((item) => item.code === 'pom-drift'),
    JSON.stringify(driftNext.blockers)
  );
  check('drift 卡也带 diffSummary', driftNext.plan?.diffSummary?.hunks >= 1, JSON.stringify(driftNext.plan?.diffSummary));

  console.log('\n14) rebase：保留目标版本，只重算当前版本');
  const rebaseDir = prepare();
  const rebasePlan = JSON.parse(run(['upgrade', 'plan', rebaseDir, '--json']).out);
  const rebasePom = path.join(rebaseDir, 'pom.xml');
  const rebaseOriginal = fs.readFileSync(rebasePom, 'utf8');
  // 0 落盘后手改 pom：Boot 父版本从 2.4.2 改到 2.5.0，目标仍是计划里的 2.7.18
  fs.writeFileSync(rebasePom, rebaseOriginal.replace('<version>2.4.2</version>', '<version>2.5.0</version>'), 'utf8');
  const rebasedRun = run(['upgrade', 'plan', rebaseDir, '--rebase', rebasePlan.planId, '--json']);
  check('rebase 退出码 0', rebasedRun.code === 0, rebasedRun.err.trim());
  const rebasedPlan = JSON.parse(rebasedRun.out);
  check('rebase 生成新 planId', rebasedPlan.planId && rebasedPlan.planId !== rebasePlan.planId);
  const rebasedBoot = rebasedPlan.candidates?.find(
    (item) => item.groupId === 'org.springframework.boot' && item.mode === 'parent'
  );
  check(
    'rebase 只重算 currentVersion，目标版本保留',
    rebasedBoot?.from === '2.5.0' && rebasedBoot?.to === '2.7.18',
    JSON.stringify(rebasedBoot)
  );
  check(
    'rebase 保留原 skipped 原因',
    (rebasePlan.skipped || []).every((item) =>
      (rebasedPlan.skipped || []).some((nextItem) => nextItem.packageName === item.packageName && nextItem.reason === item.reason)
    ),
    JSON.stringify({ before: rebasePlan.skipped, after: rebasedPlan.skipped })
  );
  const rebasedCheck = run(['upgrade', 'check', rebaseDir, '--json']);
  check(
    'rebase 后状态回到 pending',
    rebasedCheck.code === 1 && /\bpending\b/.test(rebasedCheck.out),
    rebasedCheck.out.slice(0, 200)
  );
  const rebaseLog = JSON.parse(run(['upgrade', 'log', rebaseDir, '--json']).out);
  const rebasedIndex = rebaseLog.index?.plans?.find((item) => item.planId === rebasedPlan.planId);
  const oldIndex = rebaseLog.index?.plans?.find((item) => item.planId === rebasePlan.planId);
  check(
    'index.json 标记 active/superseded',
    rebasedIndex?.active === true && oldIndex?.active === false && oldIndex?.state === 'superseded',
    JSON.stringify({ old: oldIndex, next: rebasedIndex })
  );
  fs.rmSync(path.join(rebaseDir, '.quality-center', 'upgrade', rebasePlan.planId, 'superseded.json'), {
    force: true
  });
  const legacyLog = JSON.parse(run(['upgrade', 'log', rebaseDir, '--json']).out);
  const legacyPlans = legacyLog.index?.plans || [];
  const legacyActive = legacyPlans.filter((item) => item.active);
  const legacyOld = legacyPlans.find((item) => item.planId === rebasePlan.planId);
  check(
    '旧索引无 superseded 标记时收敛为单一活动计划',
    legacyActive.length === 1 &&
      legacyActive[0].planId === rebasedPlan.planId &&
      legacyOld?.state === 'superseded' &&
      legacyOld?.supersededBy === rebasedPlan.planId,
    JSON.stringify({ active: legacyActive.map((item) => item.planId), old: legacyOld })
  );
  const rebaseNext = JSON.parse(run(['next', rebaseDir, '--json']).out);
  check(
    '面板历史只把新计划标为活动',
    rebaseNext.plan?.planId === rebasedPlan.planId &&
      (rebaseNext.plan.history || []).some((item) => item.planId === rebasePlan.planId && item.active === false) &&
      (rebaseNext.plan.history || []).some((item) => item.planId === rebasedPlan.planId && item.active === true),
    JSON.stringify(rebaseNext.plan?.history)
  );

  // 启动扫描复用判定：同样的输入不重扫，pom 变了才重扫
  const scanInputs = await import(pathToFileURL(path.join(ROOT, 'out', 'scanInputs.js')).href);
  const inputsBefore = await scanInputs.currentScanInputs(driftDir);
  check(
    '扫描输入指纹等于当前 pom 哈希',
    inputsBefore.pomHash === sha256(fs.readFileSync(driftPom, 'utf8')),
    inputsBefore.pomHash
  );
  const inputsAfter = await scanInputs.currentScanInputs(driftDir);
  check('输入未变 → 判定可复用，不再重扫', scanInputs.sameScanInputs(inputsBefore, inputsAfter));
  check(
    'git HEAD 相同但工作区改了 → 必须重扫',
    !scanInputs.sameScanInputs(
      { pomHash: 'sha256:p', gitHead: 'head-a', gitStatusHash: 'status-a' },
      { pomHash: 'sha256:p', gitHead: 'head-a', gitStatusHash: 'status-b' }
    )
  );
  fs.appendFileSync(driftPom, '<!-- 再改一次 -->\n', 'utf8');
  const inputsChanged = await scanInputs.currentScanInputs(driftDir);
  check('pom 改了 → 判定必须重扫', !scanInputs.sameScanInputs(inputsBefore, inputsChanged));
  check(
    '重扫原因写清是 pom 改动',
    scanInputs.describeInputsChange(inputsBefore, inputsChanged) === 'pom.xml 在扫描后被改过',
    scanInputs.describeInputsChange(inputsBefore, inputsChanged)
  );
  check('旧结果没有登记输入时按“必须重扫”处理', !scanInputs.sameScanInputs(undefined, inputsBefore));
  const srcDir = path.join(driftDir, 'src', 'main', 'java');
  fs.mkdirSync(srcDir, { recursive: true });
  const javaFile = path.join(srcDir, 'Demo.java');
  fs.writeFileSync(javaFile, 'class Demo {}\n', 'utf8');
  const sourceA = await scanInputs.currentScanInputs(driftDir);
  check(
    '非 git 兜底登记源文件最大 mtime',
    typeof sourceA.sourceMaxMtime === 'number' && sourceA.sourceMaxMtime > 0 && sourceA.sourceFileCount === 1,
    JSON.stringify(sourceA)
  );
  fs.utimesSync(javaFile, new Date(Date.now() + 5000), new Date(Date.now() + 5000));
  const sourceB = await scanInputs.currentScanInputs(driftDir);
  check('非 git 下源文件 mtime 变化 → 必须重扫', !scanInputs.sameScanInputs(sourceA, sourceB));
  check(
    '非 git 重扫原因写清是源文件 mtime',
    scanInputs.describeInputsChange(sourceA, sourceB).includes('源文件'),
    scanInputs.describeInputsChange(sourceA, sourceB)
  );

  console.log(`\n结果：${passed} 通过，${failures.length} 失败`);
  if (failures.length) {
    failures.forEach((item) => console.log(`  ✗ ${item}`));
    process.exitCode = 1;
  }
}

const RULE_INSTRUCTION_HEAD = '用户手改';

main().catch((error) => {
  console.error(error);
  process.exitCode = 2;
});



