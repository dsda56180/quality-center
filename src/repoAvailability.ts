/**
 * 升级候选的“版本可解析性”预检。
 *
 * 漏洞库的 fixedVersion 只说明“漏洞在该版本已修复”，不保证该版本已经发布、
 * 或已被当前 Maven 仓库/镜像同步。直接把 fixedVersion 当升级目标，会得到
 * “计划里永远有候选、落盘就 404”的假可执行项。这里在生成计划时查一次
 * maven-metadata.xml，只把仓库真实存在的修复版本写成候选。
 *
 * 元数据默认持久化到 `.quality-center/repo-cache.json`，TTL 内不重复拉取；
 * `--refresh-repo` 可强制刷新。拉取失败且没有未过期缓存时返回 checked=false，
 * 不把离线环境当成“版本不存在”。
 */
import * as childProcess from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { compareVersions } from './suggest';
import { firstExistingWithMaven } from './mavenResolver';

const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
const CACHE_SCHEMA_VERSION = 1;

interface RepoCacheEntry {
  versions: string[];
  fetchedAt: string;
  /** 超时/403/DNS 失败：短 TTL 内直接返回 unknown，避免每个包重复等 8 秒 */
  unreachable?: boolean;
}
const UNREACHABLE_TTL_MS = 10 * 60 * 1000;

interface RepoCacheFile {
  schemaVersion: number;
  entries: Record<string, RepoCacheEntry>;
}

const memoryCache = new Map<string, RepoCacheEntry>();
const fileCache = new Map<string, RepoCacheFile>();
/** 同一计划内某个仓库基址超时/403 后，后续包不再重复等 8 秒；仅本进程有效。 */
const unreachableBases = new Map<string, number>();

export interface RepoAvailabilityOptions {
  /** 忽略 TTL 与内存缓存，强制重新拉取 */
  refresh?: boolean;
  /** 缓存有效期，默认 24 小时 */
  ttlMs?: number;
  /** 便于离线测试注入当前时间 */
  nowMs?: number;
  /** 版本探测方式：metadata（HTTP 元数据，默认）或 maven（Maven Resolver） */
  resolver?: 'metadata' | 'maven';
  /** Maven Resolver 模式下使用 `mvn -o`，只读本地仓库 */
  offline?: boolean;
}

export function repositoryUrls(root: string): string[] {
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

export function cacheFresh(fetchedAt: string, ttlMs = DEFAULT_TTL_MS, nowMs = Date.now()): boolean {
  const time = Date.parse(fetchedAt);
  if (!Number.isFinite(time)) return false;
  const ttl = Number.isFinite(ttlMs) && ttlMs >= 0 ? ttlMs : DEFAULT_TTL_MS;
  return nowMs - time <= ttl;
}

export function repoCacheStats(
  root: string,
  ttlMs = DEFAULT_TTL_MS,
  nowMs = Date.now()
): { file: string; entries: number; fresh: number } {
  const entries = Object.values(loadFileCache(root).entries);
  return {
    file: cachePath(root),
    entries: entries.length,
    fresh: entries.filter((entry) =>
      cacheFresh(entry.fetchedAt, entry.unreachable ? Math.min(ttlMs, UNREACHABLE_TTL_MS) : ttlMs, nowMs)
    ).length
  };
}

export interface RepoCacheDetail {
  url: string;
  versions: number;
  fetchedAt: string;
  fresh: boolean;
  unreachable: boolean;
}

export function repoCacheDetail(
  root: string,
  ttlMs = DEFAULT_TTL_MS,
  nowMs = Date.now()
): RepoCacheDetail[] {
  return Object.entries(loadFileCache(root).entries).map(([url, entry]) => ({
    url,
    versions: entry.versions.length,
    fetchedAt: entry.fetchedAt,
    fresh: cacheFresh(entry.fetchedAt, entry.unreachable ? Math.min(ttlMs, UNREACHABLE_TTL_MS) : ttlMs, nowMs),
    unreachable: entry.unreachable === true
  }));
}

function cachePath(root: string): string {
  return path.join(root, '.quality-center', 'repo-cache.json');
}

function loadFileCache(root: string): RepoCacheFile {
  const cached = fileCache.get(root);
  if (cached) return cached;
  const empty: RepoCacheFile = { schemaVersion: CACHE_SCHEMA_VERSION, entries: {} };
  // 先登记空缓存：文件不存在时下面的 catch 直接返回，后续 fetch 才能把结果写回去。
  fileCache.set(root, empty);
  try {
    const parsed = JSON.parse(fs.readFileSync(cachePath(root), 'utf8')) as RepoCacheFile;
    if (parsed?.schemaVersion !== CACHE_SCHEMA_VERSION || !parsed.entries) return empty;
    for (const [url, entry] of Object.entries(parsed.entries)) {
      if (Array.isArray(entry?.versions) && typeof entry.fetchedAt === 'string') {
        empty.entries[url] = {
          versions: entry.versions,
          fetchedAt: entry.fetchedAt,
          ...(entry.unreachable === true ? { unreachable: true } : {})
        };
      }
    }
  } catch {
    return empty;
  }
  return empty;
}

function saveFileCache(root: string): void {
  const cache = fileCache.get(root);
  if (!cache) return;
  try {
    const target = cachePath(root);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const temp = `${target}.${process.pid}.tmp`;
    fs.writeFileSync(temp, `${JSON.stringify(cache, null, 2)}\n`, 'utf8');
    fs.renameSync(temp, target);
  } catch {
    // 缓存写不了不影响计划生成；下次重新拉取即可。
  }
}

function remember(root: string, url: string, entry: RepoCacheEntry): void {
  memoryCache.set(url, entry);
  const cache = loadFileCache(root);
  cache.entries[url] = entry;
  saveFileCache(root);
}

function fetchMetadata(
  url: string,
  base: string,
  root: string,
  options: RepoAvailabilityOptions = {}
): string[] | undefined {
  const now = options.nowMs ?? Date.now();
  const ttl = options.ttlMs ?? DEFAULT_TTL_MS;
  const baseFailedAt = unreachableBases.get(base);
  if (!options.refresh && baseFailedAt !== undefined && now - baseFailedAt < UNREACHABLE_TTL_MS) {
    return undefined;
  }
  const persisted = loadFileCache(root).entries[url];
  const inMemory = memoryCache.get(url);

  if (!options.refresh) {
    if (inMemory && cacheFresh(inMemory.fetchedAt, inMemory.unreachable ? Math.min(ttl, UNREACHABLE_TTL_MS) : ttl, now)) {
      return inMemory.unreachable ? undefined : inMemory.versions;
    }
    if (
      persisted &&
      cacheFresh(persisted.fetchedAt, persisted.unreachable ? Math.min(ttl, UNREACHABLE_TTL_MS) : ttl, now)
    ) {
      memoryCache.set(url, persisted);
      return persisted.unreachable ? undefined : persisted.versions;
    }
  }

  let output = '';
  try {
    output = childProcess.execFileSync(
      'curl',
      ['-fsSL', '--max-time', '8', '--retry', '1', url],
      { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, windowsHide: true }
    );
  } catch (error) {
    // 404 是稳定结论（该仓库没有这个 artifact），缓存空版本，避免每次计划都等一次超时/404。
    // 超时、403、DNS 失败不缓存：离线或认证环境不能因此把候选判成“版本不存在”。
    const stderr = String((error as { stderr?: string | Buffer }).stderr ?? '');
    if (/404/.test(stderr)) {
      remember(root, url, { versions: [], fetchedAt: new Date(now).toISOString() });
      return [];
    }
    // 超时/403/DNS：缓存为“暂不可达”，短 TTL 内返回 undefined（unknown），不误杀候选。
    unreachableBases.set(base, now);
    remember(root, url, { versions: [], fetchedAt: new Date(now).toISOString(), unreachable: true });
    return undefined;
  }
  unreachableBases.delete(base);
  const versions = [...output.matchAll(/<version>\s*([^<]+)\s*<\/version>/g)].map((match) => match[1].trim());
  remember(root, url, { versions, fetchedAt: new Date(now).toISOString() });
  return versions;
}

export interface VersionAvailability {
  /** 检查是否真的拿到了仓库元数据；false 时不能把候选当成不可用 */
  checked: boolean;
  versions: string[];
  error?: string;
}

/** 查询仓库里该 artifact 的全部版本（合并多个仓库）。 */
export function availableVersions(
  root: string,
  packageName: string,
  options: RepoAvailabilityOptions = {}
): VersionAvailability {
  const [groupId, artifactId] = packageName.split(':');
  if (!groupId || !artifactId) {
    return { checked: false, versions: [], error: '坐标不是 group:artifact' };
  }
  const relative = `${groupId.replace(/\./g, '/')}/${artifactId}/maven-metadata.xml`;
  const versions = new Set<string>();
  let checked = false;
  for (const base of repositoryUrls(root)) {
    const found = fetchMetadata(`${base}/${relative}`, base, root, options);
    if (found && found.length > 0) {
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

function advisoryVersions(requested: string, alternatives: string[]): string[] {
  return [...new Set(
    [requested, ...alternatives]
      .flatMap((value) => value.split(','))
      .map((value) => value.trim())
      .filter(Boolean)
  )].sort((a, b) => compareVersions(b, a));
}

export function choosePublishedTarget(requested: string, alternatives: string[], published: string[]): string | undefined {
  return advisoryVersions(requested, alternatives).find((version) => published.includes(version));
}

/**
 * 从 advisory 给出的修复版本里挑一个仓库真实存在的最高版本。
 * 全部不可用时返回 ok=false，让调用方把该项转人工，而不是继续当 eligible。
 */
export function resolveAvailableTarget(
  root: string,
  packageName: string,
  requested: string,
  alternatives: string[],
  options: RepoAvailabilityOptions = {}
): ResolvedUpgradeTarget {
  if (options.resolver === 'maven') {
    const advisory = advisoryVersions(requested, alternatives);
    const probed = firstExistingWithMaven(root, packageName, advisory, {
      offline: options.offline,
      ttlMs: options.ttlMs,
      nowMs: options.nowMs
    });
    if (probed.version) {
      return { ok: true, to: probed.version, checked: true, available: [probed.version] };
    }
    if (!probed.missingAll) {
      // 认证失败/离线/超时：不能判死，保留原目标并标记未核实。
      return { ok: true, to: requested, checked: false, available: [], reason: 'Maven Resolver 无法确认，按未核实保留' };
    }
    return {
      ok: false,
      checked: true,
      available: [],
      reason:
        `漏洞库修复版本 ${advisory.join(', ')} 在 Maven Resolver 下均不存在。` +
        '不自动升级，转人工确认可用修复版本或等待镜像同步'
    };
  }
  const availability = availableVersions(root, packageName, options);
  if (!availability.checked) {
    return { ok: true, to: requested, checked: false, available: [], reason: availability.error };
  }
  const chosen = choosePublishedTarget(requested, alternatives, availability.versions);
  if (chosen) {
    return { ok: true, to: chosen, checked: true, available: availability.versions };
  }
  const advisory = advisoryVersions(requested, alternatives);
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
