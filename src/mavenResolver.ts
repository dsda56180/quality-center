/**
 * Maven Resolver 适配器（opt-in）：用 `mvn dependency:get` 自身解析器核对版本是否存在。
 *
 * 为什么不用 Maven Resolver Java API：插件是纯 Node 进程，直接引 resolver-java 需要额外
 * 依赖和类路径；`mvn dependency:get` 已经走 Maven 的 settings/mirrors/servers/本地仓库，
 * 认证私服、镜像和离线模式都能生效，且不依赖 curl。
 */
import * as childProcess from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { mavenMirrorArgs } from './maven';

const CACHE_SCHEMA_VERSION = 1;
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const CACHE_FILE = 'maven-resolve-cache.json';

export interface MavenProbeOptions {
  offline?: boolean;
  ttlMs?: number;
  nowMs?: number;
}

export type MavenProbeStatus = 'exists' | 'missing' | 'unknown';

interface ResolveCacheEntry {
  status: MavenProbeStatus;
  checkedAt: string;
}

interface ResolveCacheFile {
  schemaVersion: number;
  entries: Record<string, ResolveCacheEntry>;
}

const cacheByRoot = new Map<string, ResolveCacheFile>();

function cachePath(root: string): string {
  return path.join(root, '.quality-center', CACHE_FILE);
}

function loadCache(root: string): ResolveCacheFile {
  const cached = cacheByRoot.get(root);
  if (cached) return cached;
  const empty: ResolveCacheFile = { schemaVersion: CACHE_SCHEMA_VERSION, entries: {} };
  cacheByRoot.set(root, empty);
  try {
    const parsed = JSON.parse(fs.readFileSync(cachePath(root), 'utf8')) as ResolveCacheFile;
    if (parsed?.schemaVersion !== CACHE_SCHEMA_VERSION || !parsed.entries) return empty;
    for (const [key, entry] of Object.entries(parsed.entries)) {
      if (entry?.status && typeof entry.checkedAt === 'string') empty.entries[key] = entry;
    }
  } catch {
    return empty;
  }
  return empty;
}

function saveCache(root: string): void {
  try {
    const target = cachePath(root);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const temp = `${target}.${process.pid}.tmp`;
    fs.writeFileSync(temp, `${JSON.stringify(cacheByRoot.get(root), null, 2)}\n`, 'utf8');
    fs.renameSync(temp, target);
  } catch {
    // 缓存失败不影响解析。
  }
}

export function mavenArtifactArgs(packageName: string, version: string, offline = false): string[] {
  return [
    '-B',
    '-q',
    ...(offline ? ['-o'] : []),
    ...mavenMirrorArgs(),
    'dependency:get',
    `-Dartifact=${packageName}:${version}`,
    '-Dtransitive=false'
  ];
}

function classifyFailure(output: string): MavenProbeStatus {
  if (/Could not find artifact|not found in|Failure to find|Couldn't download artifact/i.test(output)) return 'missing';
  // 认证失败、超时、DNS、镜像不可达：不能判定版本不存在，保持 unknown。
  return 'unknown';
}

/** 用 Maven 自身解析器核对一个坐标+版本；结果按 TTL 持久化。 */
export function probeArtifactWithMaven(
  root: string,
  packageName: string,
  version: string,
  options: MavenProbeOptions = {}
): MavenProbeStatus {
  const key = `${packageName}:${version}`;
  const now = options.nowMs ?? Date.now();
  const ttl = options.ttlMs ?? CACHE_TTL_MS;
  const cached = loadCache(root).entries[key];
  if (cached) {
    const at = Date.parse(cached.checkedAt);
    if (Number.isFinite(at) && now - at <= ttl) return cached.status;
  }
  let output = '';
  let status: MavenProbeStatus = 'unknown';
  try {
    output = childProcess.execFileSync(process.env.MAVEN_CMD ?? (process.platform === 'win32' ? 'mvn.cmd' : 'mvn'), mavenArtifactArgs(packageName, version, options.offline), {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 8 * 1024 * 1024,
      timeout: 60_000,
      windowsHide: true,
      // Windows 下 mvn.cmd 必须经 shell 才能启动；参数本身不含空格，不依赖 shell 拼接。
      shell: process.platform === 'win32'
    });
    status = 'exists';
  } catch (error) {
    const text = `${String((error as { stdout?: string }).stdout ?? '')}\n${String(
      (error as { stderr?: string }).stderr ?? ''
    )}\n${String((error as { message?: string }).message ?? '')}`;
    status = classifyFailure(text);
  }
  if (status !== 'unknown') {
    const cache = loadCache(root);
    cache.entries[key] = { status, checkedAt: new Date(now).toISOString() };
    saveCache(root);
  }
  return status;
}

/** 在 advisory 版本集合里从高到低探测，返回第一个真实存在的版本。 */
export function firstExistingWithMaven(
  root: string,
  packageName: string,
  versions: string[],
  options: MavenProbeOptions = {}
): { version?: string; missingAll: boolean } {
  let allMissing = true;
  for (const version of versions) {
    const status = probeArtifactWithMaven(root, packageName, version, options);
    if (status === 'exists') return { version, missingAll: false };
    if (status !== 'missing') allMissing = false;
  }
  return { missingAll: allMissing };
}
