/**
 * 跨大版本兼容：companion 包与落盘后的实际解析版本复核。
 *
 * 单包升级经常“POM 里写对了，树里还是旧版”：poi-ooxml 5.x 但 poi 仍被父依赖锁在 3.x。
 * 这里不预测 Maven 解析，直接在落盘后用 dependency:tree 验证解析结果；不等就回滚。
 */
import * as childProcess from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

/** 已知必须同版推进的 companion；未列出的跨线包只校验自身。 */
const COMPANIONS: Record<string, string[]> = {
  'org.apache.poi:poi-ooxml': ['org.apache.poi:poi'],
  'org.apache.poi:poi-ooxml-lite': ['org.apache.poi:poi', 'org.apache.poi:poi-ooxml'],
  'org.apache.poi:poi': ['org.apache.poi:poi-ooxml'],
  'com.fasterxml.jackson.core:jackson-databind': [
    'com.fasterxml.jackson.core:jackson-core',
    'com.fasterxml.jackson.core:jackson-annotations'
  ],
  'org.apache.logging.log4j:log4j-core': ['org.apache.logging.log4j:log4j-api'],
  'org.apache.logging.log4j:log4j-api': ['org.apache.logging.log4j:log4j-core']
};

export interface CompanionTarget {
  packageName: string;
  to: string;
}

export function companionsFor(packageName: string): string[] {
  return COMPANIONS[packageName] ?? [];
}

export function expandCompanionTargets(items: CompanionTarget[]): CompanionTarget[] {
  const out = new Map<string, CompanionTarget>();
  for (const item of items) {
    out.set(item.packageName, item);
    for (const companion of companionsFor(item.packageName)) {
      if (!out.has(companion)) {
        out.set(companion, { packageName: companion, to: item.to });
      }
    }
  }
  return [...out.values()];
}

function normalize(line: string): string {
  return line
    .replace(/\u001b\[[0-9;]*m/g, '')
    .replace(/^\[[A-Z]+\]\s*/, '')
    .replace(/^[\s|+\-\\]*/, '')
    .trim();
}

/** 从 dependency:tree 行里取 g:a 的版本；行格式 g:a:type:version:scope */
export function resolvedVersion(treeOutput: string, packageName: string): string | undefined {
  const target = packageName.split(':');
  for (const line of treeOutput.split(/\r?\n/)) {
    const text = normalize(line);
    const parts = text.split(':');
    if (parts.length < 5) {
      continue;
    }
    if (parts[0].trim() === target[0] && parts[1].trim() === target[1]) {
      return parts[3]?.trim() || undefined;
    }
  }
  return undefined;
}

export interface CompanionCheck {
  ok: boolean;
  checked: { packageName: string; expected: string; actual?: string; ok: boolean }[];
  error?: string;
  output?: string;
}

/**
 * 落盘后复核：只对传入的跨线候选及其 companion 做依赖树查询。
 * mvn 不可用/命令失败时返回 ok=false（不能拿“没查”当通过）。
 */
export function verifyCompanionVersions(
  root: string,
  items: CompanionTarget[],
  options: { timeoutMs?: number } = {}
): CompanionCheck {
  if (items.length === 0) {
    return { ok: true, checked: [] };
  }
  const targets = expandCompanionTargets(items);
  const includes = targets.map((item) => item.packageName).join(',');
  let output = '';
  try {
    output = childProcess.execFileSync('mvn', ['-B', 'dependency:tree', `-Dincludes=${includes}`], {
      cwd: root,
      encoding: 'utf8',
      timeout: options.timeoutMs ?? 180_000,
      shell: true,
      windowsHide: true,
      maxBuffer: 10 * 1024 * 1024
    });
  } catch (error) {
    const stdout = (error as { stdout?: string }).stdout ?? '';
    return {
      ok: false,
      checked: [],
      error: `dependency:tree 执行失败：${error instanceof Error ? error.message : String(error)}`,
      output: stdout.slice(-2000)
    };
  }
  const checked = targets.map((item) => {
    const actual = resolvedVersion(output, item.packageName);
    return {
      packageName: item.packageName,
      expected: item.to,
      actual,
      ok: Boolean(actual) && actual === item.to
    };
  });
  const mismatch = checked.filter((item) => !item.ok);
  return {
    ok: mismatch.length === 0,
    checked,
    error: mismatch.length
      ? `跨线落盘后解析版本不符：${mismatch
          .map((item) => `${item.packageName} 期望 ${item.expected}，实际 ${item.actual ?? '未解析到'}`)
          .join('；')}`
      : undefined,
    output: output.slice(-2000)
  };
}

export interface CompatEvidence {
  schemaVersion: '1';
  evidenceId: string;
  packageName: string;
  to: string;
  companions: string[];
  evidence: string;
  attestedBy: string;
  generatedAt: string;
  method: 'manual-attestation' | 'machine-check';
  machineCheck?: CompanionCheck;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 在临时 pom 里强制目标版本（依赖存在则改/补 version，否则进 dependencyManagement）。 */
export function forceDependencyVersion(pom: string, packageName: string, to: string): string {
  const [groupId, artifactId] = packageName.split(':');
  const artifact = escapeRegExp(artifactId ?? '');
  let changed = false;
  const dependencyPattern = /<dependency>\s*([\s\S]*?)<\/dependency>/g;
  const rewritten = pom.replace(dependencyPattern, (block, body: string) => {
    if (!new RegExp(`<artifactId>\\s*${artifact}\\s*</artifactId>`).test(body)) {
      return block;
    }
    if (!new RegExp(`<groupId>\\s*${escapeRegExp(groupId ?? '')}\\s*</groupId>`).test(body)) {
      return block;
    }
    changed = true;
    if (/<version>\s*[^<]+\s*<\/version>/.test(body)) {
      return `<dependency>${body.replace(/<version>\s*[^<]+\s*<\/version>/, `<version>${to}</version>`)}</dependency>`;
    }
    return `<dependency>${body.replace(/(<artifactId>\s*[^<]+\s*<\/artifactId>)/, `$1\n      <version>${to}</version>`)}</dependency>`;
  });
  if (changed) {
    return rewritten;
  }
  const managed = `<dependency>\n      <groupId>${groupId}</groupId>\n      <artifactId>${artifactId}</artifactId>\n      <version>${to}</version>\n    </dependency>`;
  if (/<dependencies>/.test(rewritten)) {
    return rewritten.replace(/<dependencies>/, (open) => `${open}\n    ${managed}`);
  }
  return rewritten.replace(/<\/project>/, `  <dependencies>\n    ${managed}\n  </dependencies>\n</project>`);
}

/** 授权前机器复核：把目标版本写进临时 pom，再跑 dependency:tree，避免只靠人工口述。 */
export function probeCompanionVersions(
  root: string,
  packageName: string,
  to: string,
  options: { timeoutMs?: number } = {}
): CompanionCheck {
  const pomFile = path.join(root, 'pom.xml');
  const absoluteRoot = path.resolve(root);
  if (!fs.existsSync(pomFile)) {
    return { ok: false, checked: [], error: '没有找到 pom.xml，无法机器复核' };
  }
  fs.mkdirSync(path.join(absoluteRoot, '.quality-center'), { recursive: true });
  const tempRoot = fs.mkdtempSync(path.join(absoluteRoot, '.quality-center', 'compat-probe-'));
  try {
    const targets = expandCompanionTargets([{ packageName, to }]);
    let pom = fs.readFileSync(pomFile, 'utf8');
    for (const target of targets) {
      pom = forceDependencyVersion(pom, target.packageName, target.to);
    }
    fs.writeFileSync(path.join(tempRoot, 'pom.xml'), pom, 'utf8');
    const includes = targets.map((item) => item.packageName).join(',');
    let output = '';
    try {
      output = childProcess.execFileSync(
        'mvn',
        ['-B', '-f', path.join(tempRoot, 'pom.xml'), 'dependency:tree', `-Dincludes=${includes}`],
        {
          cwd: tempRoot,
          encoding: 'utf8',
          timeout: options.timeoutMs ?? 180_000,
          shell: true,
          windowsHide: true,
          maxBuffer: 10 * 1024 * 1024
        }
      );
    } catch (error) {
      const stdout = (error as { stdout?: string }).stdout ?? '';
      return {
        ok: false,
        checked: [],
        error: `临时 pom dependency:tree 执行失败：${error instanceof Error ? error.message : String(error)}`,
        output: stdout.slice(-2000)
      };
    }
    const checked = targets.map((item) => {
      const actual = resolvedVersion(output, item.packageName);
      return { packageName: item.packageName, expected: item.to, actual, ok: Boolean(actual) && actual === item.to };
    });
    const mismatch = checked.filter((item) => !item.ok);
    return {
      ok: mismatch.length === 0,
      checked,
      error: mismatch.length
        ? `临时 pom 解析版本不符：${mismatch
            .map((item) => `${item.packageName} 期望 ${item.expected}，实际 ${item.actual ?? '未解析到'}`)
            .join('；')}`
        : undefined,
      output: output.slice(-2000)
    };
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

function compatDir(root: string): string {
  return path.join(root, '.quality-center', 'compat');
}

/** 授权前写兼容性证据；id 由包、目标版本与证据内容哈希，改内容即换 id。 */
export function writeCompatEvidence(
  root: string,
  packageName: string,
  to: string,
  evidence: string,
  attestedBy: string,
  options: { machineCheck?: CompanionCheck } = {}
): { ok: boolean; error?: string; value?: CompatEvidence; file?: string } {
  if (!packageName || !to) {
    return { ok: false, error: 'packageName 与 to 必填' };
  }
  if (!evidence || evidence.trim().length < 20) {
    return { ok: false, error: '兼容证据太短：至少写依赖树差异、受影响 API 或冒烟结果之一' };
  }
  if (options.machineCheck && !options.machineCheck.ok) {
    return { ok: false, error: `机器复核未通过：${options.machineCheck.error ?? 'companion 版本不符'}` };
  }
  const companions = companionsFor(packageName);
  const seed = `${packageName}@${to}|${companions.join(',')}|${evidence.trim()}|${attestedBy}|${options.machineCheck ? JSON.stringify(options.machineCheck.checked) : ''}`;
  const evidenceId = `cmp-${crypto.createHash('sha256').update(seed).digest('hex').slice(0, 16)}`;
  const value: CompatEvidence = {
    schemaVersion: '1',
    evidenceId,
    packageName,
    to,
    companions,
    evidence: evidence.trim(),
    attestedBy,
    generatedAt: new Date().toISOString(),
    method: options.machineCheck ? 'machine-check' : 'manual-attestation',
    ...(options.machineCheck ? { machineCheck: options.machineCheck } : {})
  };
  fs.mkdirSync(compatDir(root), { recursive: true });
  const file = path.join(compatDir(root), `${evidenceId}.json`);
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  return { ok: true, value, file };
}

export function readCompatEvidence(root: string, evidenceId: string): CompatEvidence | undefined {
  if (!/^cmp-[0-9a-f]{16}$/.test(evidenceId)) {
    return undefined;
  }
  const file = path.join(compatDir(root), `${evidenceId}.json`);
  if (!fs.existsSync(file)) {
    return undefined;
  }
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as CompatEvidence;
  } catch {
    return undefined;
  }
}
