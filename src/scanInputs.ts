/**
 * 扫描输入指纹：pom 内容 + git HEAD + 工作区改动。
 *
 * 动机：重开 IDE 时只要这三样没变，上一次扫描结果仍然成立，不该再花 60-90 秒全量重扫；
 * 反过来，只要 pom 或工作区变了就必须重扫，否则面板显示的仍是旧结果，
 * 也会让「结果对应哪个 pom」无从核对（构建台账/升级计划都按 pomHash 对账）。
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { resolveBinary, run } from './exec';
import type { ScanInputs } from './model';

export type { ScanInputs };

export function pomHashOf(root: string): string {
  try {
    const text = fs.readFileSync(path.join(root, 'pom.xml'), 'utf8');
    return sha256(text);
  } catch {
    return '';
  }
}

function sha256(text: string): string {
  return `sha256:${crypto.createHash('sha256').update(text, 'utf8').digest('hex')}`;
}

const SOURCE_EXT = new Set(['.java', '.kt', '.kts', '.groovy', '.scala']);
const SKIP_DIR = new Set(['.git', '.quality-center', 'target', 'build', 'out', 'node_modules', 'bin']);

/** 非 git 兜底：只取 src 下源文件的最大 mtime 与文件数，不做全文哈希 */
function sourceMaxMtime(root: string): { maxMtime: number; count: number } {
  const src = path.join(root, 'src');
  if (!fs.existsSync(src)) {
    return { maxMtime: 0, count: 0 };
  }
  const stack = [src];
  let maxMtime = 0;
  let count = 0;
  while (stack.length > 0) {
    const dir = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIR.has(entry.name)) {
          stack.push(full);
        }
        continue;
      }
      if (!entry.isFile()) {
        continue;
      }
      if (!SOURCE_EXT.has(path.extname(entry.name).toLowerCase())) {
        continue;
      }
      try {
        const mtime = Math.floor(fs.statSync(full).mtimeMs);
        maxMtime = Math.max(maxMtime, mtime);
        count += 1;
      } catch {
        // 无权限或并发删除：跳过
      }
    }
  }
  return { maxMtime, count };
}

/**
 * 计算当前扫描输入。git 不可用（没装、不是仓库、超时）时用 pomHash + 源文件最大 mtime 兜底，
 * 不因为取不到 git 就把扫描卡住。
 */
export async function currentScanInputs(root: string): Promise<ScanInputs> {
  const inputs: ScanInputs = { pomHash: pomHashOf(root) };
  const source = sourceMaxMtime(root);
  if (source.count > 0) {
    inputs.sourceMaxMtime = source.maxMtime;
    inputs.sourceFileCount = source.count;
  }
  const git = resolveBinary('git');
  if (!git) {
    return inputs;
  }
  try {
    const head = await run(git, ['rev-parse', 'HEAD'], root, 5_000);
    if (head.code === 0 && head.stdout.trim()) {
      inputs.gitHead = head.stdout.trim();
    }
    // 排除 .quality-center：扫描自己会写这个目录，不能让它把「输入已变」误报出来
    const status = await run(
      git,
      ['status', '--porcelain', '--untracked-files=normal', '--', '.', ':(exclude).quality-center'],
      root,
      8_000
    );
    if (status.code === 0) {
      inputs.gitStatusHash = sha256(status.stdout);
    }
  } catch {
    // 不是 git 仓库时保持只有 pomHash
  }
  return inputs;
}

/** 两次输入是否等价：缺 git 字段时退化为 pom + 源文件 mtime */
export function sameScanInputs(left?: ScanInputs, right?: ScanInputs): boolean {
  if (!left || !right) {
    return false;
  }
  if (left.pomHash !== right.pomHash) {
    return false;
  }
  if (left.gitHead || right.gitHead) {
    if (left.gitHead !== right.gitHead) {
      return false;
    }
    // HEAD 相同不代表工作区相同：未提交改动也必须触发重扫
    if (left.gitStatusHash !== undefined || right.gitStatusHash !== undefined) {
      return left.gitStatusHash === right.gitStatusHash;
    }
    return true;
  }
  if (left.gitStatusHash || right.gitStatusHash) {
    return left.gitStatusHash === right.gitStatusHash;
  }
  if (left.sourceMaxMtime !== undefined || right.sourceMaxMtime !== undefined) {
    return left.sourceMaxMtime === right.sourceMaxMtime && left.sourceFileCount === right.sourceFileCount;
  }
  return true;
}

/** 一句话说明「为什么还要重扫」，给日志和面板用 */
export function describeInputsChange(previous: ScanInputs | undefined, next: ScanInputs): string {
  if (!previous) {
    return '没有登记上一次的扫描输入';
  }
  if (!previous.pomHash || !next.pomHash) {
    return 'pom.xml 读不到';
  }
  if (previous.pomHash !== next.pomHash) {
    return 'pom.xml 在扫描后被改过';
  }
  if (previous.gitHead !== next.gitHead) {
    return 'git HEAD 变了';
  }
  if (previous.gitStatusHash !== next.gitStatusHash) {
    return '工作区文件有改动';
  }
  if (
    previous.sourceMaxMtime !== undefined ||
    next.sourceMaxMtime !== undefined
  ) {
    if (previous.sourceMaxMtime !== next.sourceMaxMtime) {
      return '源文件有改动（mtime 变化）';
    }
    if (previous.sourceFileCount !== next.sourceFileCount) {
      return '源文件数量变化';
    }
  }
  return '';
}
