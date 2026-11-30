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

/**
 * 计算当前扫描输入。git 不可用（没装、不是仓库、超时）时只保留 pomHash，
 * 不因为取不到 git 就把扫描卡住。
 */
export async function currentScanInputs(root: string): Promise<ScanInputs> {
  const inputs: ScanInputs = { pomHash: pomHashOf(root) };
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

/** 两次输入是否等价：缺 git 字段时退化为只比 pom */
export function sameScanInputs(left?: ScanInputs, right?: ScanInputs): boolean {
  if (!left || !right) {
    return false;
  }
  if (left.pomHash !== right.pomHash) {
    return false;
  }
  if (left.gitHead || right.gitHead) {
    return left.gitHead === right.gitHead;
  }
  if (left.gitStatusHash || right.gitStatusHash) {
    return left.gitStatusHash === right.gitStatusHash;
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
  return '';
}
