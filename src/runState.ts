/**
 * 运行状态与事件日志：MCP / CLI / 面板共用一份「现在谁在做什么」。
 *
 * 设计要点：
 * - 面板不再自己维护 plan/scan 状态，只读 run-state + 事实文件；
 * - MCP 进程与扩展进程是不同进程，用文件做事件总线，扩展侧只监听、只投影；
 * - state.json 原子写，events.jsonl 追加写；事件带单调 seq，面板据此判断是否真的变了。
 */
import * as fs from 'fs';
import * as path from 'path';

export type RunMode = 'assist' | 'drive' | 'autopilot' | 'manual';
export type RunPhase =
  | 'idle'
  | 'baseline_build'
  | 'baseline_scan'
  | 'fix'
  | 'plan'
  | 'apply'
  | 'static_fix'
  | 'rescan'
  | 'finalize'
  | 'done'
  | 'blocked'
  | 'needs_confirm'
  | 'paused';
export type RunStatus = 'running' | 'idle' | 'done' | 'blocked' | 'needs_confirm' | 'paused' | 'failed';

/** 空闲超过该阈值（分钟）时，面板/状态必须明确说“本轮未收尾”，不能当作已结束 */
export const RUN_IDLE_LIMIT_MINUTES = 30;
/** 未收尾的 run 在该窗口（小时）内继续时复用 runId 与基线；超过后需显式 force 才回到新 run */
export const RUN_RESUME_WINDOW_HOURS = 24;

export interface RunActor {
  kind: 'mcp' | 'cli' | 'panel' | 'unknown';
  client?: string;
  tool?: string;
}

export interface RunBlockingItem {
  code: string;
  message: string;
  suggestion?: string;
}

export interface RunState {
  schemaVersion: '1';
  runId: string;
  mode: RunMode;
  /** 本次授权范围；用于收尾时校验静态/密钥等阶段是否真的进入过 */
  scopes?: string[];
  /** 只记录显式 quality_phase 声明的阶段，避免 build 的兜底阶段把 static_fix 冒充成已进入 */
  declaredPhases?: RunPhase[];
  phase: RunPhase;
  status: RunStatus;
  actor: RunActor;
  startedAt: string;
  updatedAt: string;
  lastEventSeq: number;
  revision: string;
  lastTool?: string;
  lastToolStartedAt?: string;
  lastToolOk?: boolean;
  lastToolError?: string;
  baselineScanAt?: string;
  baselineTotal?: number;
  planId?: string;
  /** 本次 run 已执行的 package 次数；用于构建检查点的 package 上限 */
  packageBuilds?: number;
  lastScan?: { at?: string; total: number; bySource: Record<string, number> };
  build?: { at: string; ok: boolean; planId?: string; drift?: boolean; tests?: string; seconds?: number; gate?: string };
  blocked: RunBlockingItem[];
  /** 显式收尾时间；没有它表示本轮仍然开着，不能被当成“完成” */
  closedAt?: string;
  /** 收尾时的结论（done/blocked/...），只在 closedAt 存在时有意义 */
  closedStatus?: RunStatus;
}

export interface RunEvent {
  seq: number;
  ts: string;
  runId: string;
  actor: RunActor;
  tool?: string;
  type: string;
  data?: unknown;
}

export interface RunSnapshot {
  runId: string;
  mode: RunMode;
  phase: RunPhase;
  status: RunStatus;
  actor: RunActor;
  startedAt: string;
  updatedAt: string;
  ageSeconds: number;
  stalled: boolean;
  lastTool?: string;
  /** 最近一次工具的开始时间；有值表示该工具还没 end，正在执行 */
  toolStartedAt?: string;
  toolRunning: boolean;
  lastToolOk?: boolean;
  lastToolError?: string;
  planId?: string;
  packageBuilds?: number;
  blocked: RunBlockingItem[];
  lastScan?: RunState['lastScan'];
  baselineScanAt?: string;
  baselineTotal?: number;
  build?: RunState['build'];
  active: boolean;
  /** 本轮是否已显式收尾（没有 closedAt 就是未收尾） */
  closed: boolean;
  open: boolean;
  /** 未收尾的 run：事实层面不能显示成“完成”，需要继续或显式收尾 */
  needsContinue: boolean;
  idleMinutes: number;
  /** MCP 客户端会话是否仍在线（由面板按 mcp-client.json 的 pid 存活判断，MCP 进程自己写不出来） */
  sessionLive?: boolean;
  /** 在线会话的客户端名，例如 Trae */
  sessionClient?: string;
  /** 空闲超过阈值时给面板/agent 的一句话，避免“看起来已经结束” */
  continueHint?: string;
  closedAt?: string;
  revision: string;
}

const STATE_REL = path.join('.quality-center', 'run-state.json');
const EVENTS_REL = path.join('.quality-center', 'events.jsonl');
const MAX_EVENTS_LINES = 2000;

let currentActor: RunActor = { kind: 'unknown' };

export function setRunActor(actor: RunActor): void {
  currentActor = actor;
}

export function getRunActor(): RunActor {
  return currentActor;
}

function stateFile(root: string): string {
  return path.join(root, STATE_REL);
}

function eventsFile(root: string): string {
  return path.join(root, EVENTS_REL);
}

function nowIso(): string {
  return new Date().toISOString();
}

function newRunId(): string {
  const stamp = new Date()
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d+Z$/, '')
    .replace('T', '-');
  // 同一秒内开新一轮（收尾后立刻继续、或面板与 CLI 并发）不能用「秒 + pid」当唯一键，
  // 否则两次 run 会共用 runId，历史与“是否续跑”的判断都失真。
  const unique = Math.random().toString(36).slice(2, 6);
  return `run-${stamp}-${process.pid}-${unique}`;
}

function writeJsonAtomic(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, file);
}

export function readRunState(root: string): RunState | undefined {
  try {
    const raw = fs.readFileSync(stateFile(root), 'utf8');
    const parsed = JSON.parse(raw) as RunState;
    if (!parsed || parsed.schemaVersion !== '1' || !parsed.runId) {
      return undefined;
    }
    if (!Array.isArray(parsed.blocked)) {
      parsed.blocked = [];
    }
    if (!Number.isFinite(Number(parsed.packageBuilds))) {
      parsed.packageBuilds = 0;
    } else {
      parsed.packageBuilds = Number(parsed.packageBuilds);
    }
    return parsed;
  } catch {
    return undefined;
  }
}

/** 本轮是否已收尾：有 closedAt 或状态已 done 才算结束；failed 仍需人介入，不算收尾 */
function isRunClosed(state: RunState): boolean {
  return Boolean(state.closedAt) || state.status === 'done';
}

/** 开始一次运行；未收尾的 run 直接复用（不新建、不重建基线），force 才开新一轮 */
export function beginRun(
  root: string,
  mode: RunMode,
  options: { phase?: RunPhase; force?: boolean; actor?: RunActor; scopes?: string[] } = {}
): RunState {
  const existing = readRunState(root);
  const ageMs = existing ? Date.now() - Date.parse(existing.updatedAt) : Infinity;
  // 未收尾的 run 在 24h 内继续：复用 runId 与基线，哪怕已经空闲超过 30 分钟；
  // 否则一次“AI 停了很久再回来”会开新 run 并清掉修复前基线。
  const withinResumeWindow = ageMs < RUN_RESUME_WINDOW_HOURS * 60 * 60_000;
  const activePlanResume = Boolean(existing?.planId) && ageMs < 12 * 60 * 60_000;
  if (
    !options.force &&
    existing &&
    existing.mode === mode &&
    !isRunClosed(existing) &&
    existing.status !== 'failed' &&
    (withinResumeWindow || activePlanResume)
  ) {
    const idleMinutes = Math.max(0, Math.round(ageMs / 60_000));
    return patchRun(
      root,
      { actor: options.actor ?? currentActor, lastTool: undefined, lastToolError: undefined },
      'run.resumed',
      { mode, planId: existing.planId, idleMinutes, withinResumeWindow }
    ) ?? existing;
  }
  const state: RunState = {
    schemaVersion: '1',
    runId: newRunId(),
    mode,
    scopes: options.scopes,
    declaredPhases: options.phase ? [options.phase] : [],
    phase: options.phase ?? 'baseline_build',
    status: 'running',
    actor: options.actor ?? currentActor,
    startedAt: nowIso(),
    updatedAt: nowIso(),
    lastEventSeq: 1,
    revision: '1',
    packageBuilds: 0,
    blocked: []
  };
  // 新运行必须重新固定基线，防止上一轮/临时扫描被当成“修复前”
  try {
    fs.rmSync(path.join(root, '.quality-center', 'scan-baseline.json'), { force: true });
    fs.rmSync(path.join(root, '.quality-center', 'final-report.json'), { force: true });
    fs.rmSync(path.join(root, '.quality-center', 'final-report.md'), { force: true });
  } catch {
    // 清理失败不影响运行
  }
  writeJsonAtomic(stateFile(root), state);
  appendEvent(root, state, 'run.started', { mode, phase: state.phase });
  return state;
}

/** 没有显式 begin 时（例如 MCP 直接 scan）补一个 manual run，保证面板能看到 */
export function ensureRun(root: string, actor?: RunActor, mode: RunMode = 'manual'): RunState {
  const existing = readRunState(root);
  // 已收尾的 run 不再续用：新的动作属于下一轮，必须重新固定基线
  if (existing && !isRunClosed(existing)) {
    return existing;
  }
  return beginRun(root, mode, { phase: 'idle', actor: actor ?? currentActor, force: Boolean(existing) });
}

function appendEvent(
  root: string,
  state: RunState,
  type: string,
  data?: unknown,
  actor?: RunActor,
  tool?: string
): void {
  const event: RunEvent = {
    seq: state.lastEventSeq,
    ts: state.updatedAt,
    runId: state.runId,
    actor: actor ?? state.actor,
    tool,
    type,
    data
  };
  try {
    const file = eventsFile(root);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${JSON.stringify(event)}\n`, 'utf8');
    // 事件日志只保留最近一段，防止长期运行把磁盘写爆
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
    if (lines.length > MAX_EVENTS_LINES) {
      fs.writeFileSync(file, `${lines.slice(-MAX_EVENTS_LINES).join('\n')}\n`, 'utf8');
    }
  } catch {
    // 事件写失败不影响主流程
  }
}

export function patchRun(
  root: string,
  patch: Partial<Omit<RunState, 'schemaVersion' | 'runId' | 'startedAt' | 'lastEventSeq' | 'revision'>>,
  type: string,
  data?: unknown,
  options: { actor?: RunActor; tool?: string } = {}
): RunState | undefined {
  const state = readRunState(root);
  if (!state) {
    return undefined;
  }
  const seq = state.lastEventSeq + 1;
  const next: RunState = {
    ...state,
    ...patch,
    actor: patch.actor ?? options.actor ?? state.actor,
    updatedAt: nowIso(),
    lastEventSeq: seq,
    revision: String(seq)
  };
  writeJsonAtomic(stateFile(root), next);
  appendEvent(root, next, type, data, next.actor, options.tool);
  return next;
}

export function beginTool(root: string, tool: string, args?: Record<string, unknown>): RunState {
  const state = ensureRun(root);
  const terminal = ['done', 'blocked', 'needs_confirm', 'idle'].includes(state.phase);
  const resumedPhase = terminal ? phaseForTool(tool, state) : undefined;
  return (
    patchRun(
      root,
      {
        status: state.status === 'paused' ? 'paused' : 'running',
        actor: currentActor,
        lastTool: tool,
        lastToolStartedAt: nowIso(),
        lastToolOk: undefined,
        lastToolError: undefined,
        ...(resumedPhase ? { phase: resumedPhase } : {})
      },
      'tool.start',
      { tool, args: summarizeArgs(args) },
      { tool }
    ) ?? state
  );
}

/** 运行态停在终止阶段后，新的工具调用要立即把阶段拉回工作阶段，面板才不会出现“执行中但所有阶段都灰掉” */
function phaseForTool(tool: string, state: RunState): RunPhase | undefined {
  switch (tool) {
    case 'quality_agent_brief':
      return 'baseline_build';
    case 'quality_build':
    case 'cli:build':
      return state.baselineTotal === undefined ? 'baseline_build' : state.planId ? 'apply' : 'static_fix';
    case 'quality_scan':
    case 'cli:scan':
      return state.baselineTotal === undefined ? 'baseline_scan' : 'rescan';
    case 'quality_fix':
    case 'cli:fix':
      return 'fix';
    case 'quality_upgrade_plan':
      return 'plan';
    case 'quality_upgrade_apply':
    case 'quality_upgrade_check':
    case 'quality_upgrade_revert':
      return 'apply';
    case 'quality_finalize':
      return 'finalize';
    default:
      return undefined;
  }
}

export function endTool(
  root: string,
  tool: string,
  result: { ok: boolean; durationMs: number; error?: string; errorCode?: string }
): RunState | undefined {
  const patch: Partial<RunState> = {
    lastTool: tool,
    lastToolOk: result.ok,
    lastToolError: result.ok ? undefined : summarizeToolError(result.error),
    lastToolStartedAt: undefined
  };
  if (result.errorCode === 'blocked') {
    patch.status = 'blocked';
  } else if (result.errorCode === 'needs-confirm') {
    patch.status = 'needs_confirm';
  }
  return patchRun(root, patch, 'tool.end', result, { tool });
}

/** 工具错误经常是嵌套的 MCP JSON；面板只展示人能读的那一层，不把整段 JSON 塞进 UI */
function summarizeToolError(raw?: string): string | undefined {
  if (!raw) {
    return undefined;
  }
  let value: unknown = raw;
  // MCP 结果可能是 content → text → JSON 的多层包裹，层数比原来多留几层
  for (let depth = 0; depth < 8; depth += 1) {
    if (typeof value === 'string') {
      const text = value.trim();
      if (!text) {
        return undefined;
      }
      if ((text.startsWith('{') && text.endsWith('}')) || (text.startsWith('[') && text.endsWith(']'))) {
        try {
          value = JSON.parse(text);
          continue;
        } catch {
          // 传输层可能把 JSON 截断；不要在面板里回放半截 JSON
          return salvageBrokenError(text);
        }
      }
      return truncate(collapse(text));
    }
    if (Array.isArray(value)) {
      value = value
        .map((item) => (item && typeof item === 'object' && 'text' in item ? (item as { text: unknown }).text : item))
        .filter(Boolean)
        .join('\n');
      continue;
    }
    if (value && typeof value === 'object') {
      const record = value as Record<string, unknown>;
      if (typeof record.error === 'string' && record.error.trim()) {
        return truncate(collapse(record.error.trim()));
      }
      if (record.ok === false) {
        const reason = typeof record.reason === 'string' ? record.reason.trim() : '';
        if (reason) {
          const head =
            record.status === 'blocked'
              ? '收尾被拒'
              : record.status === 'needs_confirm'
                ? '需要确认'
                : '执行失败';
          return truncate(`${head}：${collapse(reason)}`);
        }
        const tests = record.tests as { total?: number; failures?: number; errors?: number; state?: string } | undefined;
        const parts = ['执行失败'];
        if (typeof record.exitCode === 'number') {
          parts.push(`exitCode ${record.exitCode}`);
        }
        if (typeof record.gate === 'string') {
          parts.push(`gate ${record.gate}`);
        }
        if (tests && typeof tests.total === 'number') {
          parts.push(`测试 ${tests.state ?? 'unknown'}：${tests.total} 个，失败 ${tests.failures ?? 0}，错误 ${tests.errors ?? 0}`);
        }
        return truncate(parts.join(' · '));
      }
      if ('content' in record) {
        value = record.content;
        continue;
      }
      if (typeof record.message === 'string') {
        return truncate(collapse(record.message));
      }
      return truncate(JSON.stringify(record));
    }
    break;
  }
  return truncate(String(value));
}

/** 截断的 JSON：只捞出 reason/message，捞不到就给一句可读结论 */
function salvageBrokenError(text: string): string {
  const match = /"(?:reason|message|error)"\s*:\s*"((?:[^"\\]|\\.){1,200})"/.exec(text);
  if (match) {
    let reason = match[1];
    try {
      reason = JSON.parse(`"${reason}"`);
    } catch {
      // 保留原始转义文本
    }
    return truncate(`收尾或执行被拒：${collapse(reason)}`);
  }
  return '执行失败：错误详情不是完整 JSON（已在传输层被截断），完整输出见 .quality-center/logs';
}

function collapse(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function truncate(text: string, max = 260): string {
  const value = collapse(text);
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

export function setPhase(
  root: string,
  phase: RunPhase,
  status?: RunStatus,
  data?: Record<string, unknown>
): RunState | undefined {
  return patchRun(root, { phase, ...(status ? { status } : {}) }, 'phase.changed', { phase, ...data });
}

export function markBlocked(root: string, item: RunBlockingItem): RunState | undefined {
  const state = readRunState(root);
  if (!state) {
    return undefined;
  }
  const blocked = state.blocked.filter((entry) => entry.code !== item.code);
  blocked.push(item);
  return patchRun(root, { status: 'blocked', blocked }, 'run.blocked', item);
}

export function finishRun(root: string, status: RunStatus = 'done', data?: Record<string, unknown>): RunState | undefined {
  const state = readRunState(root);
  if (!state) {
    return undefined;
  }
  // AI 驱动（autopilot）的运行由 MCP 自己收尾；CLI/面板的临时命令不能把整轮 AI 标成 done，
  // 否则面板会瞬间收起 AI 状态，下一次工具调用再把 phase 停在 done，所有阶段都变成灰色。
  if (state.mode !== 'manual' && currentActor.kind !== 'mcp') {
    return patchRun(
      root,
      { status: state.status === 'paused' ? 'paused' : 'running' },
      'run.delegated',
      { ...data, delegated: true, actor: currentActor.kind }
    );
  }
  return patchRun(
    root,
    { status, phase: status === 'done' ? 'done' : 'finalize', closedAt: nowIso(), closedStatus: status },
    'run.finished',
    data
  );
}

export function recordScan(root: string, payload: { generatedAt?: string; total: number; bySource: Record<string, number> }): void {
  const state = readRunState(root);
  if (!state) {
    return;
  }
  const patch: Partial<RunState> = { lastScan: payload };
  if (!state.baselineScanAt) {
    patch.baselineScanAt = payload.generatedAt ?? nowIso();
    patch.baselineTotal = payload.total;
    patch.phase = 'baseline_scan';
  } else if (state.phase === 'static_fix') {
    patch.phase = 'rescan';
  }
  patchRun(root, patch, 'scan.completed', payload);
}

export function recordFix(
  root: string,
  detail: { applied: number; skipped: number; files: number; mode: string; fixId?: string; snapshotId?: string; reverted?: boolean }
): void {
  if (!readRunState(root)) {
    return;
  }
  patchRun(root, { phase: 'fix' }, detail.reverted ? 'fix.reverted' : 'fix.completed', detail);
}

export function recordBuild(
  root: string,
  detail: { ok: boolean; planId?: string; drift?: boolean; tests?: string; seconds?: number; gate?: string }
): void {
  const state = readRunState(root);
  if (!state) {
    return;
  }
  const packageBuilds =
    Number(state.packageBuilds ?? 0) + (detail.ok && detail.gate === 'package' ? 1 : 0);
  patchRun(
    root,
    {
      build: { at: nowIso(), ...detail },
      packageBuilds,
      ...(detail.ok ? {} : { status: 'running' as RunStatus })
    },
    'build.completed',
    detail
  );
}

export function runSnapshot(root: string): RunSnapshot | undefined {
  const state = readRunState(root);
  if (!state) {
    return undefined;
  }
  const updated = Date.parse(state.updatedAt) || 0;
  const ageSeconds = Math.max(0, Math.floor((Date.now() - updated) / 1000));
  const longTool = state.lastTool && /^(quality_build|quality_scan|quality_fix|quality_upgrade_apply|quality_upgrade_plan|cli:build|cli:scan|cli:upgrade)$/.test(state.lastTool);
  const stalledAfter = longTool ? 600 : 90;
  const active = ['running', 'idle', 'paused'].includes(state.status) && ageSeconds < 30 * 60;
  const closed = isRunClosed(state);
  const idleMinutes = Math.floor(ageSeconds / 60);
  const needsContinue = !closed && state.status !== 'failed';
  return {
    runId: state.runId,
    mode: state.mode,
    phase: state.phase,
    status: state.status,
    actor: state.actor,
    startedAt: state.startedAt,
    updatedAt: state.updatedAt,
    ageSeconds,
    stalled: state.status === 'running' && ageSeconds > stalledAfter,
    lastTool: state.lastTool,
    toolStartedAt: state.lastToolStartedAt,
    toolRunning: Boolean(state.lastToolStartedAt),
    lastToolOk: state.lastToolOk,
    lastToolError: state.lastToolError,
    planId: state.planId,
    packageBuilds: state.packageBuilds ?? 0,
    blocked: state.blocked,
    lastScan: state.lastScan,
    baselineScanAt: state.baselineScanAt,
    baselineTotal: state.baselineTotal,
    build: state.build,
    active,
    closed,
    open: !closed,
    needsContinue,
    idleMinutes,
    closedAt: state.closedAt,
    continueHint:
      needsContinue && idleMinutes >= RUN_IDLE_LIMIT_MINUTES
        ? `本轮未收尾（空闲 ${idleMinutes} 分钟）：继续会复用 runId 与基线，不新建、不重建基线；也可以显式收尾`
        : undefined,
    revision: state.revision
  };
}

function summarizeArgs(args?: Record<string, unknown>): Record<string, unknown> | undefined {
  if (!args) {
    return undefined;
  }
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    if (typeof value === 'string') {
      result[key] = value.length > 160 ? `${value.slice(0, 160)}…` : value;
    } else if (typeof value === 'number' || typeof value === 'boolean' || value === null) {
      result[key] = value;
    } else if (Array.isArray(value)) {
      result[key] = value.slice(0, 10);
    } else {
      result[key] = '[object]';
    }
  }
  return result;
}
