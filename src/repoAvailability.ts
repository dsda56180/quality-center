/**
 * 升级候选的“版本可解析性”预检。
 *
 * 漏洞库的 fixedVersion 只说明“漏洞在该版本已修复”，不保证该版本已经发布、
 * 或已被当前 Maven 仓库/镜像同步。直接把 fixedVersion 当升级目标，会得到
 * “计划里永远有候选、落盘就 404”的假可执行项。这里在生成计划时查一次
 * maven-metadata.xml，只把仓库真实存在的修复版本写成候选。
 */
import * as childProcess from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { compareVersions } from './suggest';

const metadataCache = new Map<string, string[]>();

function repositoryUrls(root: string): string[] {
  const urls = new Set<string>();
  const pomFile = path.join(root, 'pom.xml');
  if (fs.existsSync(pomFile)) {
    const pom = fs.readFileSync(pomFile, 'utf8');
    for (const match of pom.matchAll(/<url>\s*(https?:\/\/[^<]+)\s*<\/url>/g)) {
      const url = match[1].trim();
      if (!url.includes('0.0.0.0')) {
        urls.add(url.replace(/\/+$/, ''));
      }
    }
  }
  // 私服未声明或不可达时，用公共聚合仓库兜底；仍失败则不做判断，避免离线环境误杀候选。
  urls.add('https://maven.aliyun.com/repository/public');
  return [...urls];
}

function fetchMetadata(url: string): string[] | undefined {
  if (metadataCache.has(url)) {
    return metadataCache.get(url);
  }
  let output = '';
  try {
    output = childProcess.execFileSync(
      'curl',
      ['-fsSL', '--max-time', '8', '--retry', '1', url],
      { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, windowsHide: true }
    );
  } catch {
    return undefined;
  }
  const versions = [...output.matchAll(/<version>\s*([^<]+)\s*<\/version>/g)].map((match) => match[1].trim());
  metadataCache.set(url, versions);
  return versions;
}

export interface VersionAvailability {
  /** 检查是否真的拿到了仓库元数据；false 时不能把候选当成不可用 */
  checked: boolean;
  versions: string[];
  error?: string;
}

/** 查询仓库里该 artifact 的全部版本（合并多个仓库）。 */
export function availableVersions(root: string, packageName: string): VersionAvailability {
  const [groupId, artifactId] = packageName.split(':');
  if (!groupId || !artifactId) {
    return { checked: false, versions: [], error: '坐标不是 group:artifact' };
  }
  const relative = `${groupId.replace(/\./g, '/')}/${artifactId}/maven-metadata.xml`;
  const versions = new Set<string>();
  let checked = false;
  for (const base of repositoryUrls(root)) {
    const found = fetchMetadata(`${base}/${relative}`);
    if (found) {
      checked = true;
      found.forEach((version) => versions.add(version));
    }
  }
  return {
    checked,
    versions: [...versions],
    error: checked ? undefined : '所有仓库都没有返回 maven-metadata.xml'
  };
}

export interface ResolvedUpgradeTarget {
  ok: boolean;
  to?: string;
  reason?: string;
  checked: boolean;
  available: string[];
}

export function choosePublishedTarget(requested: string, alternatives: string[], published: string[]): string | undefined {
  const advisory = [...new Set(
    [requested, ...alternatives]
      .flatMap((value) => value.split(','))
      .map((value) => value.trim())
      .filter(Boolean)
  )].sort((a, b) => compareVersions(b, a));
  return advisory.find((version) => published.includes(version));
}

/**
 * 从 advisory 给出的修复版本里挑一个仓库真实存在的最高版本。
 * 全部不可用时返回 ok=false，让调用方把该项转人工，而不是继续当 eligible。
 */
export function resolveAvailableTarget(
  root: string,
  packageName: string,
  requested: string,
  alternatives: string[]
): ResolvedUpgradeTarget {
  const availability = availableVersions(root, packageName);
  if (!availability.checked) {
    return { ok: true, to: requested, checked: false, available: [], reason: availability.error };
  }
  const chosen = choosePublishedTarget(requested, alternatives, availability.versions);
  if (chosen) {
    return { ok: true, to: chosen, checked: true, available: availability.versions };
  }
  const advisory = [...new Set(
    [requested, ...alternatives]
      .flatMap((value) => value.split(','))
      .map((value) => value.trim())
      .filter(Boolean)
  )].sort((a, b) => compareVersions(b, a));
  const highest = availability.versions.slice().sort((a, b) => compareVersions(b, a))[0];
  return {
    ok: false,
    checked: true,
    available: availability.versions,
    reason:
      `漏洞库修复版本 ${advisory.join(', ')} 在当前仓库未发布/未同步` +
      `${highest ? `；仓库最高可用 ${highest}` : ''}。不自动升级，转人工确认可用修复版本或等待镜像同步`
  };
}
