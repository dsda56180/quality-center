#!/usr/bin/env node
/**
 * 无界面入口：给 AI agent / CI 调用的命令行接口。
 *
 * 设计要点：
 * - stdout 只放结果（--json 时是 AgentPayload），进度与日志一律走 stderr，方便 agent 直接解析；
 * - 退出码有语义：0 通过、1 有达到阈值的问题、2 执行失败（工具缺失 / 命令出错）、3 用法错误；
 * - 不依赖 vscode API，可在任意 Node 环境运行（编辑器插件目录里同样可用）；
 * - 具体能力都在 agentOps 里，与 MCP 服务端共用同一套实现。
 */
import * as fs from 'fs';
import * as path from 'path';
import * as readline from 'readline/promises';
import { toSarif, toWorkflowCommands } from './sarif';
import {
  buildProject,
  fixProject,
  installToolHeadless,
  packageVersion,
  parseFailOn,
  parseOnly,
  readReport,
  scanProject,
  SEVERITIES,
  SOURCES,
  toolsStatusPayload
} from './agentOps';
import { AgentScanEvent } from './agentApi';
import { EXTERNAL_TOOLS, ToolId } from './tools';
import {
  applyUpgradePlan,
  checkUpgradePlan,
  createUpgradePlan,
  readIssues,
  readUpgradePlan,
  rebaseUpgradePlan,
  revertUpgradePlan
} from './upgradePlanFile';
import { repoCacheDetail, repoCacheStats, repositoryUrls } from './repoAvailability';
import { readUpgradeEvents, readUpgradeIndex, refreshUpgradeIndex } from './upgradeEvents';
import { digestScan } from './scanDigest';
import { projectStatus } from './status';
import { buildNextAction } from './nextAction';
import { explainBuildFailure } from './explain';
import { integrate } from './integrate';
import { buildAgentFacts, buildAgentPrompt, type AgentScope } from './agentPrompt';
import { beginRun, beginTool, endTool, finishRun, readRunState, setRunActor } from './runState';
import { authorizationSummary, applyAuthorization, previewAuthorization, revokeAuthorization } from './authorize';
import { writeCompatEvidence } from './compatibility';
import { probeCompanionVersions } from './compatibility';
import { loadAuthorization } from './authorization';
import { ensureWorkQueue, readWorkQueue, recordBatchResult, workQueueMarkdown } from './workQueue';
import {
  initReleaseGate,
  preflightReleaseGate,
  validateReleaseGate
} from './releaseGateSetup';
import { evaluateReleaseGate, explainReleaseChecks } from './releaseGateReport';
import { currentScanInputs } from './scanInputs';
import { finalizeRun } from './finalize';
import { runCiGate } from './ciGate';
const HELP = `质量中心（quality-center）命令行 —— 给 AI agent 与 CI 用的无界面接口

用法:
  quality-center scan [目录] [选项]      跑六类扫描，输出结构化结果
  quality-center status [目录] [--json]  一屏看工具/扫描/升级计划/pom 状态
  quality-center next [目录] [--json]    给出唯一下一步，并刷新 .quality-center/handoff.md
  quality-center explain [目录] [--json] 翻译构建失败：原因/影响/建议
  quality-center prompt [目录] [--drive] 输出可复制给 AI 的执行指令（--drive 为全权推进循环）
  quality-center build [目录]            执行策略门禁构建（默认 mvn package）
  quality-center finalize [目录] [--json] [--allow-partial] [--eligible-remaining N]
                                         生成 final-report；不依赖 IDE，供 CI 调用
  quality-center ci gate [目录] [--json] [--allow-waiver]
                                         固化 scan → build → finalize → release-gate；默认只接受 PASS
  quality-center fix [目录] [--write]    应用确定性修复（默认只预览）
  quality-center tools status [--json]   查看外部工具安装状态
  quality-center tools install <id>      自动安装 mvn / gitleaks / trivy
  quality-center doctor repos [目录]     查看仓库可达性、元数据缓存新鲜度与无法自动升级的包（--json 给 CI）
  quality-center release-gate [目录] [--json] [--require-pass] [--explain]
                                         查看生产准入门禁；关闭时不显示不限制；--require-pass 连 WAIVER 也判失败
  quality-center release-gate init [目录] [--json]
                                         生成默认关闭的 v2 配置；已存在不覆盖
  quality-center release-gate validate [目录] [--json]
                                         校验 release-gate.json；坏配置/硬检查豁免退出 2
  quality-center release-gate preflight [目录] [--json] [--fix-settings]
                                         finalize 前检查 onlyFixed/build/tests/Trivy 等矛盾；--fix-settings 才写项目设置
  quality-center release-gate history [目录] [--json] [--limit N]
                                         查看最近的门禁决策历史
  quality-center report [--json|--md]    复用 .quality-center/issues.json 输出结果
  quality-center upgrade plan [目录]     生成升级计划（plan.json + pom.diff），不改 pom；--reuse 复用同 hash 的计划，--replace 覆盖进行中计划，--refresh-repo 强制刷新仓库元数据，--resolver maven 用 Maven Resolver
  quality-center upgrade compat <pkg@ver> 授权前生成兼容证据（--evidence 依赖树/API/冒烟；--check 用临时 pom 跑 dependency:tree）
  quality-center upgrade apply [目录]    按计划落盘（默认只预览，--write 才写；--group/--only 分批）
  quality-center upgrade check [目录]    校验当前 pom 是否与计划一致（CI 门禁）
  quality-center upgrade revert [目录]   回滚到计划生成前的 pom 快照
  quality-center upgrade log [目录]      查看升级事件流与计划汇总（--plan / --limit / --json）
  quality-center authorize [目录]       人类授权：读取清单、确认后写穿策略（仅 TTY；--show/--revoke；样本必看时须 --sample-ack）
  quality-center queue [目录] [--json]   查看/生成一次性授权的工作队列与下一批
  quality-center batch-result [目录] --batch <id> --status verified|failed (--evidence <文本>)
                                         批次执行完写回证据；verified 必须带证据
  quality-center integrate [目录]        写入策略/启动器/Skill 与各编辑器适配器；--ci github 额外生成 CI 门禁工作流
  quality-center mcp                     以 MCP(stdio) 服务端运行，供 agent 直接调用
  quality-center help | version

scan 选项:
  --json                 以 JSON（AgentPayload, schemaVersion=2）输出到 stdout
  --detail <summary|full> 配合 --json：summary 只给计数 + Top N（默认 full，兼容旧用法）
  --top <N>              summary 模式返回的问题条数，默认 10
  --delta                与上一次扫描比较，只回新增/消失数量
  --only <a,b,c>         只跑指定扫描器（checkstyle,gitleaks,trivy,spotbugs,qcsec,astgrep）
  --fail-on <级别>       critical|high|medium|low|info|none，命中即退出码 1（默认 high）
  --mute <a,b>           规则静音，支持规则 id、前缀通配（SEC_DRUID_*）、来源名（覆盖 qualityCenter.rules.mute）
  --aggregate            同文件聚合（medium 及以下、>=3 处才合并，默认关闭）
  --sarif [路径]         额外写 SARIF 2.1.0（默认 .quality-center/report.sarif）
  --gha                  输出 GitHub Actions 注解（::error/::warning）
  --out <目录>           中间报告目录（默认 <目录>/.quality-center/scans）
  --no-export            不写 .quality-center/issues.json、report.md 与 report.sarif
  --quiet                不输出进度（stderr）

fix 选项:
  --write                真正写回文件（默认只预览，输出改动清单）
  --json                 以 JSON 输出改动清单

next 选项:
  --json                 以 JSON 输出状态机（含 command / blockers / handoffFile）
  --no-handoff           只读计算，不写 .quality-center/handoff.md

explain 选项:
  --json                 以 JSON 输出原因/影响/建议
  --log <文件>           指定日志，缺省读 .quality-center/build.log

prompt 选项:
  --drive               输出「全权推进」循环（默认协助模式）
  --scope <scope>       all|upgrade|consolidation|code|secrets|static，逗号分隔可多选，默认 all
  --plan <planId>       指定计划，缺省用最新一份
  --failure <文件>      附上失败日志尾部，供 AI 从现场开始判断
  --json                以 JSON 输出 { mode, scope, planId, prompt }

upgrade 选项:
  --plan <planId>        指定计划，缺省用最新一份
  --hash <pomHash>       落盘前校验 pom 哈希，防止计划过期后误写
  --write                真正写回 pom.xml（默认只输出 diff 预览）
  --json                 以 JSON 输出计划或结果

integrate 选项:
  --all                  为 Trae / Cursor / VS Code / Copilot 全量生成适配器
  --fallback             额外生成 AGENTS.md 与根 .mcp.json（默认关闭，保持仓库干净）
  --check                只比对不写；生成物与策略不一致时退出码 1
  --ci github            生成 GitHub Actions 门禁工作流
  --vsix-sha256 <hash>   配合 --ci github：把已发布 VSIX 的 sha256 锁进工作流

退出码:
  0 通过    1 有达到阈值的问题    2 执行失败 / 工具缺失    3 用法错误
`;

interface Args {
  command: string;
  /** 命令之后的全部位置参数：scan 的第 1 个是目录，tools install 的第 2 个是工具 id */
  positionals: string[];
  root: string;
  flags: Record<string, string | true>;
}

function parseArgs(argv: string[]): Args {
  const flags: Record<string, string | true> = {};
  const positional: string[] = [];
  const takesValue = new Set(['--only', '--fail-on', '--out', '--path', '--plan', '--hash', '--group', '--detail', '--top', '--log', '--mute', '--sarif', '--failure', '--scope', '--rebase', '--file', '--by', '--batch', '--status', '--evidence', '--limit', '--eligible-remaining', '--ci', '--vsix-sha256']);
  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i];
    if (item.startsWith('--')) {
      if (takesValue.has(item)) {
        flags[item] = argv[i + 1] ?? '';
        i += 1;
      } else {
        flags[item] = true;
      }
    } else {
      positional.push(item);
    }
  }
  const explicitPath = typeof flags['--path'] === 'string' ? String(flags['--path']) : '';
  return {
    command: positional[0] ?? 'help',
    positionals: positional.slice(1),
    root: path.resolve(explicitPath || process.cwd()),
    flags
  };
}

/** 目录取「命令后的第一个位置参数」，其次 --path，最后当前目录 */
function targetRoot(args: Args): string {
  const first = args.positionals[0];
  return first && !first.startsWith('-') ? path.resolve(first) : args.root;
}

const progress = (message: string): void => {
  process.stderr.write(`[quality-center] ${message}\n`);
};
const quiet = (args: Args): boolean => args.flags['--quiet'] === true;
const log = (args: Args, message: string): void => {
  if (!quiet(args)) {
    progress(message);
  }
};

function severityCounts(result: { summary: Record<string, number> }): string {
  const summary = result.summary;
  const pairs: string[] = [];
  for (const severity of SEVERITIES) {
    const count = summary[severity] ?? 0;
    if (count > 0) {
      pairs.push(`${severity} ${count}`);
    }
  }
  return pairs.length > 0 ? pairs.join(' / ') : '无';
}

function scanProgress(args: Args): (event: AgentScanEvent) => void {
  return (event) => {
    if (quiet(args)) {
      return;
    }
    if (event.type === 'start') {
      progress(`开始 ${event.source}`);
    } else if (event.type === 'done') {
      if (event.skipped) {
        progress(`跳过 ${event.source}：${event.skipped}`);
      } else if (event.error) {
        progress(`${event.source} 出错：${event.error}`);
      } else {
        progress(`${event.source} 完成：${event.issues} 项`);
      }
    }
  };
}

async function scanCommand(args: Args): Promise<number> {
  const root = targetRoot(args);
  const onlyRaw = typeof args.flags['--only'] === 'string' ? String(args.flags['--only']) : undefined;
  const only = parseOnly(onlyRaw);
  if (onlyRaw && !only) {
    progress(`未知扫描器：${onlyRaw}（可选 ${SOURCES.join(', ')}）`);
    return 3;
  }
  const failOnRaw = typeof args.flags['--fail-on'] === 'string' ? String(args.flags['--fail-on']) : undefined;
  const failOn = parseFailOn(failOnRaw);
  if (!failOn) {
    progress(`--fail-on 取值非法：${failOnRaw ?? ''}`);
    return 3;
  }
  if (!fs.existsSync(root)) {
    progress(`目录不存在：${root}`);
    return 2;
  }

  let scan;
  try {
    const muteRaw = typeof args.flags['--mute'] === 'string' ? String(args.flags['--mute']) : undefined;
    scan = await scanProject({
      root,
      only,
      failOn,
      outDir: typeof args.flags['--out'] === 'string' ? String(args.flags['--out']) : undefined,
      exportFiles: args.flags['--no-export'] !== true,
      mute: muteRaw ? muteRaw.split(',').map((item) => item.trim()).filter(Boolean) : undefined,
      aggregate: args.flags['--aggregate'] === true,
      onProgress: scanProgress(args)
    });
  } catch (error) {
    progress(`扫描失败：${error instanceof Error ? error.message : String(error)}`);
    return 2;
  }

  // SARIF：给 GitHub code scanning / Azure DevOps / SonarQube 直接消费
  const sarifFlag = args.flags['--sarif'];
  if (typeof sarifFlag === 'string' || sarifFlag === true) {
    const target =
      typeof sarifFlag === 'string' && sarifFlag.trim()
        ? path.resolve(sarifFlag)
        : path.join(root, '.quality-center', 'report.sarif');
    try {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, toSarif(scan.result, root), 'utf8');
      log(args, `SARIF 已写入：${target}`);
    } catch (error) {
      progress(`写 SARIF 失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  // GitHub Actions 注解：出现在 PR 的 Checks / Files changed
  if (args.flags['--gha'] === true) {
    process.stdout.write(`${toWorkflowCommands(scan.result, root)}\n`);
  }

  if (args.flags['--json'] === true) {
    const wantsDigest =
      typeof args.flags['--detail'] === 'string' ||
      args.flags['--delta'] === true ||
      typeof args.flags['--top'] === 'string';
    if (wantsDigest) {
      const digest = digestScan(root, scan.payload, {
        detail: args.flags['--detail'] === 'full' ? 'full' : 'summary',
        top: typeof args.flags['--top'] === 'string' ? Number(args.flags['--top']) : undefined,
        delta: args.flags['--delta'] === true
      });
      process.stdout.write(
        `${JSON.stringify({ exitCode: scan.exitCode, seconds: Number(scan.seconds.toFixed(1)), ...digest.body }, null, 2)}\n`
      );
    } else {
      // 兼容旧消费者：显式不加 --detail 时仍输出完整 payload
      process.stdout.write(`${JSON.stringify(scan.payload, null, 2)}\n`);
    }
  } else {
    const { payload } = scan;
    process.stdout.write(
      [
        `扫描完成：${scan.result.issues.length} 个问题（${severityCounts(payload)}），用时 ${scan.seconds.toFixed(1)} 秒`,
        `忽略项：${scan.result.ignored.length}`,
        scan.result.skipped.length > 0
          ? `已跳过：${scan.result.skipped.map((item) => `${item.source}（${item.reason}）`).join('；')}`
          : '已跳过：无',
        payload.missingTools.length > 0 ? `缺失工具：${payload.missingTools.join(', ')}` : '',
        scan.result.errors.length > 0
          ? `扫描异常：${scan.result.errors.map((item) => `${item.source}：${item.message}`).join('；')}`
          : '',
        payload.files.issuesJson ? `结构化结果：${payload.files.issuesJson}` : '',
        `下一步：${payload.nextActions.join('；')}`
      ]
        .filter(Boolean)
        .join('\n')
    );
    process.stdout.write('\n');
  }
  return scan.exitCode;
}

async function buildCommand(args: Args): Promise<number> {
  const root = targetRoot(args);
  if (!fs.existsSync(root)) {
    progress(`目录不存在：${root}`);
    return 2;
  }
  const outcome = await buildProject(root, (line) => {
    if (/^\[INFO\] (Building|BUILD|---)|^\[ERROR\]/.test(line)) {
      log(args, line.replace(/^\[INFO\]\s*/, ''));
    }
  });
  const explanation = outcome.ok ? undefined : explainBuildFailure(root);
  if (args.flags['--json'] === true) {
    process.stdout.write(
      `${JSON.stringify(
        {
          ok: outcome.ok,
          code: outcome.code,
          seconds: outcome.seconds,
          gate: outcome.gate,
          jars: outcome.jars,
          errors: outcome.errors ?? [],
          tail: outcome.tail ?? '',
          logFile: outcome.logFile ? path.relative(root, outcome.logFile) : null,
          explain: explanation
            ? {
                kind: explanation.kind,
                cause: explanation.cause,
                impact: explanation.impact,
                suggestion: explanation.suggestion,
                evidence: explanation.evidence
              }
            : undefined
        },
        null,
        2
      )}\n`
    );
    return outcome.ok ? 0 : 2;
  }
  if (!outcome.ok) {
    const lines = [
      `构建失败（退出码 ${outcome.code}，用时 ${outcome.seconds.toFixed(1)} 秒）`,
      `原因：${explanation?.cause ?? '日志里没有可识别的错误模式'}`,
      `影响：${explanation?.impact ?? '本次落盘没有通过门禁，不能当成已完成'}`,
      `建议：${explanation?.suggestion ?? '查看完整日志，或把日志尾部交给 AI'}`
    ];
    if (explanation?.evidence.length) {
      lines.push(`现场：${explanation.evidence.join(' / ')}`);
    }
    if (outcome.logFile) {
      lines.push(`完整日志：${path.relative(root, outcome.logFile)}`);
    }
    lines.push('下一步：先处理好上面这条原因，再执行 qc next；不要跳过门禁继续下一组');
    process.stdout.write(`${lines.join('\n')}\n`);
    return 2;
  }
  process.stdout.write(
    `构建完成（用时 ${outcome.seconds.toFixed(1)} 秒）：${outcome.jars.length > 0 ? outcome.jars.join('、') : 'target 下未找到 jar'}\n`
  );
  return 0;
}

async function fixCommand(args: Args): Promise<number> {
  const root = targetRoot(args);
  if (!fs.existsSync(root)) {
    progress(`目录不存在：${root}`);
    return 2;
  }
  const write = args.flags['--write'] === true;
  const outcome = await fixProject(root, write, scanProgress(args));

  if (args.flags['--json'] === true) {
    process.stdout.write(`${JSON.stringify(outcome, null, 2)}\n`);
    return 0;
  }
  if (outcome.applied === 0) {
    process.stdout.write(`${outcome.note || '没有可应用的修复'}\n`);
    return 0;
  }
  process.stdout.write(
    `${write ? '已应用' : '预览'}确定性修复：${outcome.applied} 处 / ${outcome.files.length} 个文件` +
      `${outcome.skipped > 0 ? `（跳过 ${outcome.skipped} 处）` : ''}\n`
  );
  for (const file of outcome.files) {
    process.stdout.write(
      `  ${file.rel}：${file.changes.map((change) => `L${change.line} ${change.rule}`).join('、')}\n`
    );
  }
  process.stdout.write(
    write
      ? '下一步：执行 quality-center scan --json 复核这些规则是否已消失\n'
      : '这是预览，未改动任何文件。确认后加 --write 落盘。\n'
  );
  return 0;
}

async function doctorCommand(args: Args): Promise<number> {
  const action = args.positionals[0] ?? '';
  if (action !== 'repos') {
    progress(`未知子命令：doctor ${action || '(空)'}（可选 repos）`);
    return 3;
  }
  const root = args.positionals[1] ? path.resolve(args.positionals[1]) : args.root;
  if (!fs.existsSync(root)) {
    progress(`目录不存在：${root}`);
    return 2;
  }
  const repos = repositoryUrls(root);
  const cache = repoCacheStats(root);
  const detail = repoCacheDetail(root);
  const repoStatus = (url: string) => {
    const entries = detail.filter((item) => item.url.startsWith(`${url}/`));
    const unreachableEntries = entries.filter((item) => item.unreachable);
    const staleEntries = entries.filter((item) => !item.fresh);
    const latest = entries
      .map((item) => item.fetchedAt)
      .sort()
      .at(-1);
    return {
      url,
      cached: entries.length > 0,
      entries: entries.length,
      versions: entries.reduce((sum, item) => sum + item.versions, 0),
      fetchedAt: latest,
      fresh: entries.length > 0 && staleEntries.length === 0,
      unreachable: unreachableEntries.length > 0,
      status:
        entries.length === 0
          ? 'unknown'
          : unreachableEntries.length > 0
            ? 'unreachable'
            : staleEntries.length > 0
              ? 'stale'
              : 'fresh'
    };
  };
  const plan = (() => {
    try {
      const check = checkUpgradePlan(root);
      return readUpgradePlan(root, check.planId);
    } catch {
      return undefined;
    }
  })();
  const unavailable = plan?.skipped.filter((item) => item.decision === 'unavailable-fix') ?? [];
  const repositoryCheck = plan?.repositoryCheck;
  const unreachable = detail.filter((item) => item.unreachable);
  const payload = {
    root,
    cache,
    repositories: repos.map((url) => repoStatus(url)),
    planId: plan?.planId,
    repositoryCheck: repositoryCheck ?? null,
    unavailableFixes: unavailable.map((item) => ({
      packageName: item.packageName,
      fixedVersion: item.fixedVersion,
      reason: item.reason
    })),
    ok: unreachable.length === 0 && unavailable.length === 0
  };
  if (args.flags['--json'] === true) {
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  } else {
    process.stdout.write(
      `仓库 ${repos.length} 个；缓存 ${cache.entries} 条（新鲜 ${cache.fresh}）\n` +
        `缓存文件：${path.relative(root, cache.file)}\n`
    );
    for (const repo of payload.repositories) {
      const at = repo.fetchedAt ? ` @ ${repo.fetchedAt}` : '';
      process.stdout.write(
        `- ${repo.url}  ${repo.status}${repo.versions ? `（${repo.versions} 个版本）` : ''}${at}\n`
      );
    }
    if (plan) {
      process.stdout.write(`计划 ${plan.planId}：仓库预检 checked=${repositoryCheck?.checked ?? 0}`);
      if (repositoryCheck?.downgraded.length) {
        process.stdout.write(`，降级 ${repositoryCheck.downgraded.join(', ')}`);
      }
      process.stdout.write('\n');
    } else {
      process.stdout.write('计划：尚无升级计划，未读取 repositoryCheck\n');
    }
    if (unavailable.length > 0) {
      process.stdout.write(`无法自动升级 ${unavailable.length} 项：\n`);
      for (const item of unavailable) {
        process.stdout.write(`  - ${item.packageName}：${item.reason}\n`);
      }
    }
    process.stdout.write(payload.ok ? '结论：仓库与账本无明显问题\n' : '结论：存在不可达仓库或不可自动升级项\n');
  }
  return payload.ok ? 0 : 1;
}

async function toolsCommand(args: Args): Promise<number> {
  const action = args.positionals[0] ?? 'status';
  if (action === 'status') {
    const payload = toolsStatusPayload();
    if (args.flags['--json'] === true) {
      process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
      return 0;
    }
    for (const status of payload.tools) {
      process.stdout.write(
        `${status.found ? '✓' : '✗'} ${status.id}（${status.bin}）` +
          `${status.found ? ` → ${status.path}` : `  可自动安装：${status.installable ? '是' : '否'}，${status.plan}`}\n`
      );
    }
    return 0;
  }

  if (action !== 'install') {
    progress(`未知子命令：tools ${action}`);
    return 3;
  }

  const raw = args.positionals[1] ?? '';
  const id = raw as ToolId;
  if (!EXTERNAL_TOOLS[id]) {
    progress(`未知工具：${raw || '(空)'}（可选 ${Object.keys(EXTERNAL_TOOLS).join(', ')}）`);
    return 3;
  }
  return installCommand(args, id);
}

async function installCommand(args: Args, id: ToolId): Promise<number> {
  const outcome = await installToolHeadless(id, args.root, (line) => log(args, line));
  process.stdout.write(`${outcome.message}\n`);
  return outcome.ok ? 0 : 2;
}

function reportCommand(args: Args): number {  const root = targetRoot(args);
  const format = args.flags['--md'] === true ? 'markdown' : args.flags['--json'] === true ? 'json' : 'summary';
  const report = readReport(root, format);
  if (!report.ok) {
    progress(report.text);
    return 2;
  }
  process.stdout.write(`${report.text}${report.format === 'json' ? '' : '\n'}`);
  return 0;
}

function upgradeRoot(args: Args): string {
  const positional = args.positionals[1];
  return positional && !positional.startsWith('-') ? path.resolve(positional) : args.root;
}

async function upgradeCommand(args: Args): Promise<number> {
  const action = args.positionals[0] ?? 'plan';
  const root = upgradeRoot(args);
  if (!fs.existsSync(path.join(root, 'pom.xml'))) {
    progress(`未找到 pom.xml：${root}`);
    return 2;
  }
  const planId = typeof args.flags['--plan'] === 'string' ? String(args.flags['--plan']) : undefined;

  if (action === 'plan') {
    const repoResolver = args.flags['--resolver'] === 'maven' ? 'maven' : undefined;
    const offlineRepo = args.flags['--offline-repo'] === true;
    const issuesFile = path.join(root, '.quality-center', 'issues.json');
    if (!fs.existsSync(issuesFile)) {
      progress('还没有扫描结果：先执行 scan（或 scan --only trivy），再生成升级计划');
      return 2;
    }
    if (typeof args.flags['--rebase'] === 'string') {
      const sourcePlanId = String(args.flags['--rebase']).trim();
      if (!sourcePlanId) {
        progress('--rebase 需要一个 planId');
        return 3;
      }
      const rebased = rebaseUpgradePlan(root, sourcePlanId, {
        source: 'cli',
        refreshRepo: args.flags['--refresh-repo'] === true,
        repoResolver,
        offlineRepo
      });
      if (args.flags['--json'] === true) {
        process.stdout.write(`${JSON.stringify(rebased.plan, null, 2)}\n`);
        return 0;
      }
      process.stdout.write(
        `已 rebase：${sourcePlanId} → ${rebased.plan.planId}\n` +
          `候选 ${rebased.plan.candidates.length} 项，跳过原因保留 ${rebased.plan.skipped.length} 项，状态回到 pending\n` +
          `计划：${path.relative(root, rebased.planPath)}\n`
      );
      return 0;
    }
    if (args.flags['--replace'] !== true) {
      try {
        const active = checkUpgradePlan(root);
        if (active.state === 'partial' || (active.state === 'pending' && args.flags['--reuse'] !== true)) {
          progress(
            `已有进行中的升级计划 ${active.planId}（${active.appliedCount ?? 0}/${active.total ?? '?'}）。` +
              '先继续 apply / check，确需替换再加 --replace。'
          );
          return 2;
        }
      } catch {
        // 没有旧计划：正常生成
      }
    }
    const issues = readIssues(root);
    const result = createUpgradePlan(root, issues, {
      planId,
      reuse: args.flags['--reuse'] === true,
      source: 'cli',
      refreshRepo: args.flags['--refresh-repo'] === true,
      repoResolver,
      offlineRepo
    });
    if (result.plan.candidates.length === 0) {
      const detail = result.plan.skipped.length
        ? result.plan.skipped
            .slice(0, 5)
            .map((item) => `  - ${item.packageName}：${item.reason}`)
            .join('\n')
        : '  - 没有带修复版本的直接依赖漏洞';
      if (args.flags['--json'] === true) {
        process.stdout.write(`${JSON.stringify({ ...result.plan, empty: true }, null, 2)}\n`);
      } else {
        process.stdout.write(`没有可升级的依赖（0 个候选），未生成计划。\n${detail}\n提示：确认已跑过全量扫描；跨大版本项需人工评估后再决定是否升级。\n`);
      }
      return 0;
    }
    if (args.flags['--json'] === true) {
      process.stdout.write(`${JSON.stringify(result.plan, null, 2)}\n`);
      return 0;
    }
    const lines: string[] = [
      `升级计划 ${result.plan.planId}（schemaVersion ${result.plan.schemaVersion}）${result.reused ? '（复用：pom 与扫描结果未变）' : ''}`,
      `Java ${result.plan.project.javaVersion ?? '未识别'} · 框架目标 ${result.plan.project.frameworkTarget ?? '未声明'}`
    ];
    result.plan.groups.forEach((group) => {
      lines.push(`分组 ${group.name}（${group.label}）：${group.candidates.length} 项，涉及 ${group.cveCount} 条漏洞`);
    });
    result.plan.candidates.forEach((item) => {
      const sourceMark =
        item.toSource === 'repo-lower'
          ? '  ⬇ 仓库降级'
          : item.toSource === 'preserved'
            ? '  ↺ rebase 保留'
            : item.versionStatus === 'unverified'
              ? '  ? 版本未核实'
              : '';
      lines.push(
        `  [${item.id}] ${item.packageName} ${item.from} → ${item.to}（${item.mode}，${item.group}，涉及 ${item.cveCount} 条漏洞）` +
          `${item.crossLine ? '  ⚠ 跨大版本，需人工确认' : ''}${sourceMark}`
      );
    });
    if (result.plan.skipped.length > 0) {
      lines.push(`跳过 ${result.plan.skipped.length} 项：`);
      result.plan.skipped.slice(0, 5).forEach((item) => lines.push(`  - ${item.packageName}：${item.reason}`));
    }
    lines.push(`计划：${path.relative(root, result.planPath)}`);
    lines.push(`补丁：${path.relative(root, result.patchPath)}（${result.patch.split('\n').filter((line) => line.startsWith('+') && !line.startsWith('+++')).length} 行新增）`);
    const firstGroup = result.plan.groups[0]?.name ?? 'framework';
    lines.push(
      `下一步：upgrade apply . --plan ${result.plan.planId} --hash ${result.plan.pomHash} --group ${firstGroup} --write（一组一验证，组后跑 upgrade check）`
    );
    process.stdout.write(`${lines.join('\n')}\n`);
    return 0;
  }

  if (action === 'compat') {
    const spec = typeof args.positionals[2] === 'string' ? String(args.positionals[2]).trim() : '';
    const at = spec.lastIndexOf('@');
    if (at <= 0 || at === spec.length - 1) {
      progress('用法：upgrade compat <group:artifact>@<版本> --evidence "依赖树差异/受影响 API/冒烟结果"');
      return 3;
    }
    const packageName = spec.slice(0, at);
    const to = spec.slice(at + 1);
    const evidence = typeof args.flags['--evidence'] === 'string' ? String(args.flags['--evidence']) : '';
    const by = typeof args.flags['--by'] === 'string' ? String(args.flags['--by']) : 'cli';
    const machineCheck = args.flags['--check'] === true ? probeCompanionVersions(root, packageName, to) : undefined;
    const result = writeCompatEvidence(root, packageName, to, evidence, by, { machineCheck });
    if (!result.ok) {
      progress(result.error ?? '兼容证据写入失败');
      return 2;
    }
    if (args.flags['--json'] === true) {
      process.stdout.write(`${JSON.stringify(result.value, null, 2)}\n`);
      return 0;
    }
    process.stdout.write(`兼容证据 ${result.value?.evidenceId} 已写入 ${path.relative(root, result.file ?? '')}\n`);
    process.stdout.write(`授权 crossLine 需引用 "evidenceId": "${result.value?.evidenceId}"\n`);
    return 0;
  }

  if (action === 'apply') {
    const write = args.flags['--write'] === true;
    const expectedHash = typeof args.flags['--hash'] === 'string' ? String(args.flags['--hash']) : undefined;
    const group = typeof args.flags['--group'] === 'string' ? (String(args.flags['--group']) as never) : undefined;
    const packages =
      typeof args.flags['--only'] === 'string'
        ? String(args.flags['--only'])
            .split(',')
            .map((item) => item.trim())
            .filter(Boolean)
        : undefined;
    const outcome = applyUpgradePlan(root, {
      planId,
      write,
      expectedHash,
      packages,
      group,
      allowCrossLine: args.flags['--allow-cross-line'] === true,
      source: 'cli'
    });
    if (args.flags['--json'] === true) {
      process.stdout.write(`${JSON.stringify(outcome, null, 2)}\n`);
      return outcome.ok ? 0 : 2;
    }
    if (!outcome.ok) {
      progress(outcome.reason ?? '应用失败');
      return 2;
    }
    if (!write) {
      process.stdout.write(`${outcome.patch || '计划没有产生改动'}\n`);
      process.stdout.write('这是预览，未改动 pom.xml。确认后加 --write 落盘。\n');
      return 0;
    }
    process.stdout.write(
      `已按计划 ${outcome.planId} 写回 pom.xml：${outcome.changed.length} 处改动（${outcome.hashAfter}）\n` +
        (outcome.partial
          ? `还有未落盘的分组，下一组：${outcome.nextGroup ?? '无'}（带 --group ${outcome.nextGroup} --hash ${outcome.hashAfter}）\n`
          : '全部候选已落盘：upgrade check 确认 applied → 构建门禁 → scan --only trivy 复扫\n')
    );
    return 0;
  }

  if (action === 'log') {
    refreshUpgradeIndex(root);
    const limitFlag = typeof args.flags['--limit'] === 'string' ? Number(args.flags['--limit']) : 20;
    const limit = Number.isFinite(limitFlag) && limitFlag > 0 ? Math.min(limitFlag, 500) : 20;
    const events = readUpgradeEvents(root, { planId, limit });
    const index = readUpgradeIndex(root);
    if (args.flags['--json'] === true) {
      process.stdout.write(`${JSON.stringify({ index: index ?? null, events }, null, 2)}\n`);
      return 0;
    }
    const plans = index?.plans ?? [];
    const stateLabel: Record<string, string> = {
      pending: '待落盘',
      partial: '进行中',
      applied: '已完成',
      reverted: '已回滚',
      superseded: '已替代'
    };
    const lines: string[] = [];
    lines.push(`计划 ${plans.length} 个 · 事件 ${events.length} 条（最近 ${limit} 条）`);
    if (plans.length === 0) {
      lines.push('还没有升级计划：先执行 upgrade plan');
      process.stdout.write(`${lines.join('\n')}\n`);
      return 0;
    }
    plans.slice(-5).forEach((plan) => {
      lines.push(
        `  ${plan.planId}  ${stateLabel[plan.state] ?? plan.state}  ${plan.applied}/${plan.candidates} 项` +
          `${plan.skipped ? `，跳过 ${plan.skipped}` : ''}${plan.revertedAt ? `，回滚于 ${plan.revertedAt}` : ''}`
      );
    });
    if (events.length > 0) {
      lines.push('最近事件：');
      events.forEach((event) => {
        const when = new Date(event.at).toLocaleString('zh-CN', { hour12: false });
        const mark = event.ok ? '✓' : '✗';
        const detail = [
          event.packages?.length ? event.packages.join(',') : '',
          event.gate ? `门禁 ${event.gate.name} 退出码 ${event.gate.exitCode ?? '?'}` : '',
          event.code ?? '',
          event.reason && !event.gate ? event.reason : '',
          event.durationMs !== undefined ? `${event.durationMs}ms` : ''
        ]
          .filter(Boolean)
          .join(' · ');
        lines.push(`  ${when}  ${mark} ${event.action}  ${event.planId}  ${event.source}${detail ? `  ${detail}` : ''}`);
      });
    }
    lines.push(`事件流：${path.relative(root, path.join('.quality-center', 'upgrade', 'upgrade-events.jsonl'))}`);
    process.stdout.write(`${lines.join('\n')}\n`);
    return 0;
  }

  if (action === 'check') {
    const outcome = checkUpgradePlan(root, planId);
    const stateLabel: Record<string, string> = {
      pending: '待落盘',
      partial: '进行中',
      applied: '已完成',
      stale: '计划已过期',
      drift: '与计划不一致'
    };
    const mark = outcome.state === 'drift' ? '✗' : outcome.state === 'applied' ? '✓' : '·';
    process.stdout.write(`${mark} ${stateLabel[outcome.state] ?? outcome.state}（${outcome.state}）：${outcome.message}\n`);
    if (outcome.total !== undefined) {
      process.stdout.write(`  进度 ${outcome.appliedCount ?? 0}/${outcome.total}${outcome.nextGroup ? `，下一组 ${outcome.nextGroup}` : ''}\n`);
    }
    if (outcome.state === 'drift') {
      process.stdout.write(`  期望 ${outcome.expectedHash}\n  实际 ${outcome.actualHash}\n  提示：pom 被手工改过；重新 upgrade plan 后再 apply\n`);
    } else if (outcome.state === 'stale') {
      process.stdout.write(`  期望 ${outcome.expectedHash}\n  实际 ${outcome.actualHash}\n  提示：pom 在计划生成后被改过且 0 项落盘；直接 upgrade plan --replace 重新定基线，不必回滚\n`);
    }
    return outcome.ok ? 0 : 1;
  }

  if (action === 'revert') {
    const outcome = revertUpgradePlan(root, planId, { source: 'cli' });
    if (args.flags['--json'] === true) {
      process.stdout.write(`${JSON.stringify(outcome, null, 2)}\n`);
      return outcome.ok ? 0 : 2;
    }
    if (!outcome.ok) {
      progress(outcome.reason ?? '回滚失败');
      return 2;
    }
    process.stdout.write(`已回滚计划 ${outcome.planId}：pom.xml 恢复到计划前快照（${outcome.hashAfter}）\n`);
    return 0;
  }

  progress(`未知子命令：upgrade ${action}（可选 plan / apply / check / revert / log）`);
  return 3;
}

function integrateCommand(args: Args): number {
  const positional = args.positionals[0];
  const root = positional && !positional.startsWith('-') ? path.resolve(positional) : args.root;
  if (!fs.existsSync(root)) {
    progress(`目录不存在：${root}`);
    return 2;
  }
  const vsixSha256 = typeof args.flags['--vsix-sha256'] === 'string'
    ? String(args.flags['--vsix-sha256']).trim()
    : undefined;
  if (vsixSha256 && !/^[a-f0-9]{64}$/i.test(vsixSha256)) {
    progress('--vsix-sha256 必须是 64 位十六进制 sha256');
    return 3;
  }
  const result = integrate(root, {
    mode: args.flags['--all'] === true ? 'all' : 'auto',
    check: args.flags['--check'] === true,
    fallback: args.flags['--fallback'] === true,
    ...(args.flags['--ci'] === 'github' ? { ci: 'github' as const } : {}),
    ...(vsixSha256 ? { vsixSha256: vsixSha256.toLowerCase() } : {})
  });
  const lines: string[] = [];
  for (const item of result.files) {
    lines.push(`${item.action === 'unchanged' ? '·' : item.action === 'drift' || item.action === 'missing' ? '✗' : '✓'} ${item.file}（${item.action}）`);
  }
  for (const note of result.notes) {
    lines.push(`提示：${note}`);
  }
  process.stdout.write(`${lines.join('\n')}\n`);
  if (!result.ok) {
    const missing = result.files.filter((item) => item.action === 'missing').length;
    const drifted = result.files.filter((item) => item.action === 'drift').length;
    process.stdout.write(
      missing === result.files.length
        ? '尚未接入：执行 integrate（不加 --check）生成策略、启动器与适配器\n'
        : `生成物与策略不一致（缺失 ${missing} / 漂移 ${drifted}）：执行 integrate（不加 --check）重新生成\n`
    );
    return 1;
  }
  return 0;
}

async function nextCommand(args: Args): Promise<number> {
  const root = targetRoot(args);
  if (!fs.existsSync(root)) {
    progress(`目录不存在：${root}`);
    return 2;
  }
  const payload = buildNextAction(root, { writeHandoff: args.flags['--no-handoff'] !== true });
  if (args.flags['--json'] === true) {
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    return 0;
  }
  const lines = [`[${payload.state}] ${payload.title}`];
  if (payload.progress) {
    lines.push(`进度：${payload.progress}`);
  }
  lines.push(`下一步：${payload.command || '无需操作'}`);
  lines.push(`为什么：${payload.why}`);
  for (const item of payload.blockers) {
    lines.push(`阻塞：${item.message}`, `      建议：${item.suggestion}`);
  }
  for (const item of payload.warnings) {
    lines.push(`注意：${item.message}`, `      建议：${item.suggestion}`);
  }
  if (payload.handoffFile) {
    lines.push(`交接：${payload.handoffFile}`);
  }
  process.stdout.write(`${lines.join('\n')}\n`);
  return 0;
}

async function promptCommand(args: Args): Promise<number> {
  const root = targetRoot(args);
  if (!fs.existsSync(root)) {
    progress(`目录不存在：${root}`);
    return 2;
  }
  const mode = args.flags['--drive'] === true ? ('drive' as const) : ('assist' as const);
  const validScopes: AgentScope[] = ['all', 'upgrade', 'consolidation', 'code', 'secrets', 'static'];
  const rawScope = typeof args.flags['--scope'] === 'string' ? String(args.flags['--scope']) : 'all';
  const pickedScopes = rawScope.split(',').map((item) => item.trim() as AgentScope)
    .filter((item) => validScopes.includes(item));
  const scopes: AgentScope[] = pickedScopes.length ? pickedScopes : ['all'];
  const fullScopes: AgentScope[] = ['upgrade', 'consolidation', 'code', 'secrets', 'static'];
  const effectiveScopes: AgentScope[] = scopes.includes('all') || fullScopes.every((item) => scopes.includes(item))
    ? ['all']
    : scopes;
  const planId = typeof args.flags['--plan'] === 'string' ? String(args.flags['--plan']) : undefined;
  let failure: string | undefined;
  const failureFile = typeof args.flags['--failure'] === 'string' ? String(args.flags['--failure']) : '';
  if (failureFile) {
    const file = path.resolve(root, failureFile);
    if (fs.existsSync(file)) {
      failure = fs.readFileSync(file, 'utf8').slice(-3000);
    } else {
      progress(`失败日志不存在：${file}`);
    }
  }
  const prompt = buildAgentPrompt(root, { mode, planId, failure, scopes: effectiveScopes });
  if (args.flags['--json'] === true) {
    process.stdout.write(`${JSON.stringify({ mode, scopes: effectiveScopes, planId: planId ?? null, root, facts: buildAgentFacts(root, { mode, planId, scopes: effectiveScopes }), prompt }, null, 2)}\n`);
  } else {
    process.stdout.write(`${prompt}\n`);
  }
  return 0;
}

async function explainCommand(args: Args): Promise<number> {
  const root = targetRoot(args);
  if (!fs.existsSync(root)) {
    progress(`目录不存在：${root}`);
    return 2;
  }
  const rawLog = typeof args.flags['--log'] === 'string' ? String(args.flags['--log']) : '';
  const logFile = rawLog ? path.resolve(root, rawLog) : undefined;
  const explanation = explainBuildFailure(root, undefined, logFile);
  if (args.flags['--json'] === true) {
    process.stdout.write(`${JSON.stringify(explanation, null, 2)}\n`);
    return explanation.ok ? 0 : 1;
  }
  const lines = [
    `原因：${explanation.cause}`,
    `影响：${explanation.impact}`,
    `建议：${explanation.suggestion}`
  ];
  if (explanation.evidence.length > 0) {
    lines.push('现场：');
    for (const item of explanation.evidence) {
      lines.push(`  ${item}`);
    }
  }
  if (explanation.errors && explanation.errors.length > 0) {
    lines.push(`编译错误 ${explanation.errors.length} 条：`);
    for (const error of explanation.errors.slice(0, 5)) {
      lines.push(`  ${error.file}:${error.line} ${error.message}`);
    }
  }
  if (explanation.logFile) {
    lines.push(`完整日志：${path.relative(root, explanation.logFile)}`);
  }
  lines.push('下一步：按上面的建议处理；处理完执行 qc next 回到主线，不要继续叠改动');
  process.stdout.write(`${lines.join('\n')}\n`);
  return explanation.ok ? 0 : 1;
}

async function queueCommand(args: Args): Promise<number> {
  const root = targetRoot(args);
  if (!fs.existsSync(root)) {
    progress(`目录不存在：${root}`);
    return 2;
  }
  const queue = ensureWorkQueue(root);
  if (!queue) {
    progress('没有 active 授权；先用 quality-center authorize 生成授权，或授权已消费');
    return 3;
  }
  if (args.flags['--json'] === true) {
    process.stdout.write(`${JSON.stringify(queue, null, 2)}\n`);
    return 0;
  }
  process.stdout.write(`${workQueueMarkdown(queue)}\n`);
  return 0;
}

async function batchResultCommand(args: Args): Promise<number> {
  const root = targetRoot(args);
  if (!fs.existsSync(root)) {
    progress(`目录不存在：${root}`);
    return 2;
  }
  const batchId = typeof args.flags['--batch'] === 'string' ? String(args.flags['--batch']) : '';
  const status = typeof args.flags['--status'] === 'string' ? String(args.flags['--status']) : '';
  const rawEvidence = typeof args.flags['--evidence'] === 'string' ? String(args.flags['--evidence']) : '';
  if (!batchId || !['verified', 'failed', 'fixed'].includes(status)) {
    progress('用法：quality-center batch-result . --batch <id> --status verified|failed|fixed [--evidence <文本，多条用 | 分隔>]');
    return 3;
  }
  const result = recordBatchResult(root, batchId, {
    status: status as 'verified' | 'failed' | 'fixed',
    evidence: rawEvidence ? rawEvidence.split('|').map((item) => item.trim()).filter(Boolean) : []
  });
  if (!result.ok) {
    progress(`写回失败：${result.error}`);
    return 2;
  }
  if (args.flags['--json'] === true) {
    process.stdout.write(`${JSON.stringify(result.queue, null, 2)}\n`);
  } else {
    process.stdout.write(`批次 ${batchId} 已记为 ${status}\n`);
  }
  return 0;
}

async function statusCommand(args: Args): Promise<number> {
  const root = targetRoot(args);
  if (!fs.existsSync(root)) {
    progress(`目录不存在：${root}`);
    return 2;
  }
  const status = projectStatus(root, { currentInputs: await currentScanInputs(root) });
  if (args.flags['--json'] === true) {
    process.stdout.write(`${JSON.stringify(status, null, 2)}\n`);
    return 0;
  }
  const tools = status.tools.map((tool) => `${tool.id}${tool.found ? '✓' : tool.installable ? '✗(可装)' : '✗'}`).join(' ');
  const scan = status.scan.hasResult
    ? `扫描 ${String(status.scan.total ?? 0)} 项（${String(status.scan.generatedAt ?? '')}）`
    : '扫描 尚未执行';
  const plan = status.upgradePlan
    ? `计划 ${String(status.upgradePlan.planId)} ${String(status.upgradePlan.state)} ${String(
        status.upgradePlan.appliedCount ?? 0
      )}/${String(status.upgradePlan.total ?? 0)}${status.upgradePlan.nextGroup ? `，下一组 ${String(status.upgradePlan.nextGroup)}` : ''}`
    : '计划 尚未生成';
  process.stdout.write(
    [`工具 ${tools}`, scan, plan, `pom ${status.pom.hash || '未找到'}`, `下一步 ${status.nextStep}`].join('\n') + '\n'
  );
  return 0;
}

async function authorizeCommand(args: Args): Promise<number> {
  const root = targetRoot(args);
  const json = args.flags['--json'] === true;
  if (args.flags['--show'] === true) {
    const loaded = loadAuthorization(root);
    if (json) {
      process.stdout.write(`${JSON.stringify({ status: loaded.status, exists: loaded.exists, ...loaded.value, errors: loaded.errors }, null, 2)}\n`);
    } else if (!loaded.exists) {
      process.stdout.write('没有授权文件。\n');
    } else if (loaded.value) {
      process.stdout.write(`${authorizationSummary(loaded.value)}\n状态：${loaded.status}${loaded.fingerprintMismatch ? '（策略指纹已变化，授权失效）' : ''}\n`);
    } else {
      process.stdout.write(`授权文件无效：\n${loaded.errors.map((item) => `  - ${item}`).join('\n')}\n`);
    }
    return loaded.status === 'invalid' && loaded.exists ? 1 : 0;
  }
  if (process.stdin.isTTY !== true) {
    process.stderr.write('非交互调用禁止写授权：authorize 必须由人在终端确认；AI/MCP/CI 都不得代签。\n');
    return 3;
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    if (args.flags['--revoke'] === true) {
      const byRaw = typeof args.flags['--by'] === 'string' ? String(args.flags['--by']) : '';
      const by = byRaw || (await rl.question('撤销操作人（写入审计）：'));
      if (!by.trim()) {
        process.stderr.write('撤销必须记录操作人。\n');
        return 3;
      }
      const outcome = revokeAuthorization(root, by);
      if (!outcome.ok) {
        process.stderr.write(`${outcome.error}\n`);
        return 2;
      }
      process.stdout.write(`已撤销授权 ${outcome.value?.authorizationId}。已接受的风险不会自动撤回。\n`);
      return 0;
    }
    const fileRaw = typeof args.flags['--file'] === 'string' ? String(args.flags['--file']) : '';
    if (!fileRaw) {
      process.stderr.write('缺少 --file <授权清单.json>。先用面板/提案生成清单，再由人在终端确认。\n');
      return 3;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(path.resolve(root, fileRaw), 'utf8'));
    } catch (error) {
      process.stderr.write(`读授权清单失败：${error instanceof Error ? error.message : String(error)}\n`);
      return 2;
    }
    if (!raw || typeof raw !== 'object') {
      process.stderr.write('授权清单必须是 JSON 对象。\n');
      return 3;
    }
    const document = raw as Record<string, unknown>;
    const byRaw = typeof args.flags['--by'] === 'string' ? String(args.flags['--by']) : '';
    if (typeof document.grantedBy !== 'string' || !document.grantedBy.trim()) {
      const answer = (await rl.question('授权人（写入审计，不能为空）：')).trim();
      if (!answer) {
        process.stderr.write('授权人不能为空。\n');
        return 3;
      }
      document.grantedBy = answer;
    } else if (byRaw) {
      document.grantedBy = byRaw;
    }
    if (typeof document.status !== 'string') {
      document.status = 'active';
    }
    const preview = previewAuthorization(root, document);
    if (!preview.ok) {
      process.stderr.write(`授权被拒绝（未写入任何文件）：\n${preview.errors.map((item) => `  - ${item}`).join('\n')}\n`);
      return 1;
    }
    process.stdout.write(`${authorizationSummary(preview.value!, preview.samples ?? [])}\n`);
    const confirm = (await rl.question('确认执行请输入 GRANT：')).trim();
    if (confirm !== 'GRANT') {
      process.stderr.write('未确认，已取消（未写入）。\n');
      return 3;
    }
    const outcome = applyAuthorization(root, document, {
  sampleAck: args.flags['--sample-ack'] === true
});
    if (!outcome.ok) {
      process.stderr.write(`写入失败：\n${outcome.errors.map((item) => `  - ${item}`).join('\n')}\n`);
      return 2;
    }
    process.stdout.write(`授权 ${outcome.value?.authorizationId} 已生效，指纹 ${outcome.value?.binding.policyFingerprint}\n`);
    return 0;
  } finally {
    rl.close();
  }
}

async function finalizeCommand(args: ReturnType<typeof parseArgs>): Promise<number> {
  const root = targetRoot(args);
  if (!fs.existsSync(root)) {
    progress(`目录不存在：${root}`);
    return 2;
  }
  const eligibleRaw = typeof args.flags['--eligible-remaining'] === 'string'
    ? Number(args.flags['--eligible-remaining'])
    : undefined;
  const result = finalizeRun(root, {
    ...(Number.isFinite(eligibleRaw) ? { eligibleRemaining: Number(eligibleRaw) } : {}),
    allowPartial: args.flags['--allow-partial'] === true
  });
  if (args.flags['--json'] === true) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else if (result.ok) {
    process.stdout.write(
      `finalize 完成：status=${result.status ?? 'unknown'}，release=${result.release?.decision ?? '未启用'}\n`
    );
    if (result.releaseConfigError) {
      process.stdout.write(`生产准入配置无效：${result.releaseConfigError}\n`);
    }
  } else {
    process.stdout.write(`finalize 未完成：${result.reason ?? '未知原因'}\n`);
  }
  return result.ok ? 0 : 1;
}

async function ciGateCommand(args: ReturnType<typeof parseArgs>): Promise<number> {
  const sub = args.positionals[0];
  if (sub !== 'gate') {
    process.stdout.write('用法：quality-center ci gate [目录] [--json] [--allow-waiver]\n');
    return 3;
  }
  const dirArg = args.positionals[1];
  const root = dirArg && !dirArg.startsWith('-') ? path.resolve(dirArg) : args.root;
  if (!fs.existsSync(root)) {
    progress(`目录不存在：${root}`);
    return 2;
  }
  const requirePass = args.flags['--allow-waiver'] !== true;
  const result = await runCiGate(root, {
    requirePass,
    onProgress: (line) => log(args, line)
  });
  if (args.flags['--json'] === true) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    for (const step of result.steps) {
      process.stdout.write(`${step.ok ? '✓' : '✗'} ${step.step}：${step.detail}\n`);
    }
    process.stdout.write(`CI 门禁：${result.ok ? '通过' : '失败'}\n`);
  }
  return result.exitCode;
}

async function releaseGateCommand(args: ReturnType<typeof parseArgs>): Promise<number> {
  const subcommands = new Set(['init', 'validate', 'preflight', 'history']);
  const first = args.positionals[0];
  const sub = first && subcommands.has(first) ? first : 'status';
  const dirArg = sub === 'status' ? first : args.positionals[1];
  const root = dirArg && !dirArg.startsWith('-') ? path.resolve(dirArg) : args.root;

  if (sub === 'init') {
    const result = initReleaseGate(root);
    if (args.flags['--json'] === true) {
      process.stdout.write(
        `${JSON.stringify({ ...result, file: path.relative(root, result.file) || result.file }, null, 2)}\n`
      );
    } else if (result.created) {
      process.stdout.write(
        `已生成 ${path.relative(root, result.file) || result.file}（schemaVersion=2，enabled=false）。\n` +
          '门禁仍关闭：确认配置并显式启用后，finalize 才会计算生产准入。\n'
      );
    } else {
      process.stdout.write(
        `${path.relative(root, result.file) || result.file} 已存在，未覆盖；先 validate 再决定是否修改。\n`
      );
    }
    return 0;
  }

  if (sub === 'validate') {
    const result = validateReleaseGate(root);
    if (args.flags['--json'] === true) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      process.stdout.write(
        `${result.ok ? '配置有效' : '配置无效'}：${path.relative(root, result.file) || result.file}\n`
      );
      for (const item of result.errors) {
        process.stdout.write(`  ✗ [${item.code}] ${item.message}${item.fix ? `\n      修复：${item.fix}` : ''}\n`);
      }
      for (const item of result.warnings) {
        process.stdout.write(`  ! [${item.code}] ${item.message}${item.fix ? `\n      建议：${item.fix}` : ''}\n`);
      }
    }
    return result.ok ? 0 : 2;
  }

  if (sub === 'preflight') {
    const result = await preflightReleaseGate(root, {
      fixSettings: args.flags['--fix-settings'] === true
    });
    if (args.flags['--json'] === true) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      process.stdout.write(`门禁预检：${result.ok ? '通过' : '有阻塞'}（enabled=${result.enabled}）\n`);
      for (const item of result.blockers) {
        process.stdout.write(`  ✗ [${item.code}] ${item.message}${item.fix ? `\n      修复：${item.fix}` : ''}\n`);
      }
      for (const item of result.warnings) {
        process.stdout.write(`  ! [${item.code}] ${item.message}${item.fix ? `\n      建议：${item.fix}` : ''}\n`);
      }
      if (result.settingsFix?.changed) {
        process.stdout.write(`  已写入 ${path.relative(root, result.settingsFix.file)}：\n`);
        for (const line of result.settingsFix.diff) {
          process.stdout.write(`    ${line}\n`);
        }
      }
    }
    return result.ok ? 0 : 2;
  }

  if (sub === 'history') {
    // 由 T65 的门禁历史模块提供，保持 CLI 与 finalize 同一份事实。
    const { readReleaseGateHistory, releaseGateHistoryStats } = await import('./releaseGateHistory');
    const limit = typeof args.flags['--limit'] === 'string' ? Number(args.flags['--limit']) : 20;
    const history = readReleaseGateHistory(root, limit);
    const stats = releaseGateHistoryStats(root);
    if (args.flags['--json'] === true) {
      process.stdout.write(`${JSON.stringify(history, null, 2)}\n`);
      if (stats.warning) {
        process.stderr.write(`${stats.warning}\n`);
      }
    } else {
      if (history.length === 0) {
        process.stdout.write('还没有门禁决策历史；启用门禁并 finalize 后才会写入。\n');
      } else {
        for (const item of history) {
          process.stdout.write(
            `${item.at} ${item.decision} ${item.freshness} · ${item.checkSummary.pass} pass / ${item.checkSummary.fail} fail / ${item.checkSummary.waived} waived\n`
          );
          for (const reason of item.whyNotPass.slice(0, 3)) {
            process.stdout.write(`  - ${reason}\n`);
          }
        }
      }
      if (stats.warning) {
        process.stdout.write(`! ${stats.warning}\n`);
      }
    }
    return 0;
  }

  const evaluation = await evaluateReleaseGate(root);
  // 文件存在但损坏/版本未知时不能静默当作“关闭”：生产门禁的 fail-open 等于没有门禁。
  if (evaluation.invalid) {
    const message = `生产准入门禁配置无效：${(evaluation.errors ?? []).join('；')}`;
    if (args.flags['--json'] === true) {
      process.stdout.write(`${JSON.stringify(evaluation, null, 2)}\n`);
    } else {
      process.stdout.write(`${message}。修复 .quality-center/release-gate.json 后再试。\n`);
    }
    return 2;
  }
  if (!evaluation.enabled) {
    if (args.flags['--json'] === true) {
      process.stdout.write(
        `${JSON.stringify({ enabled: false, configured: evaluation.configured, decision: null }, null, 2)}\n`
      );
    } else {
      process.stdout.write('生产准入门禁未启用：不计算、不显示、不限制。\n');
    }
    return 0;
  }
  if (evaluation.freshness === 'missing') {
    process.stdout.write(
      `${evaluation.reason ?? '生产准入门禁已启用，但还没有 final-report.json 的 release 结论：先完成一次 finalize。'}\n`
    );
    return 2;
  }
  const decision = String(evaluation.decision ?? 'DENY');
  const why = evaluation.whyNotPass ?? [];
  if (args.flags['--explain'] === true) {
    const checks = explainReleaseChecks(evaluation.checks ?? [], root);
    if (args.flags['--json'] === true) {
      process.stdout.write(
        `${JSON.stringify({ enabled: true, decision, freshness: evaluation.freshness, ...(evaluation.staleReason ? { staleReason: evaluation.staleReason } : {}), checks }, null, 2)}\n`
      );
    } else {
      process.stdout.write(`生产准入：${evaluation.freshness === 'stale' ? 'STALE' : decision}\n`);
      for (const check of checks) {
        process.stdout.write(`  [${check.status}] ${check.id} · ${check.label}\n`);
        if (check.status !== 'pass') {
          process.stdout.write(`    ${check.detail}\n    下一步：${check.remedy.action}\n`);
          if (check.remedy.command) {
            process.stdout.write(`    命令：${check.remedy.command}\n`);
          }
        }
      }
      if (evaluation.staleReason) {
        process.stdout.write(`  报告过期：${evaluation.staleReason}；重新 finalize 后再看解释。\n`);
      }
    }
    return evaluation.freshness === 'stale' || decision === 'DENY'
      ? evaluation.freshness === 'stale'
        ? 2
        : 1
      : 0;
  }
  if (args.flags['--json'] === true) {
    process.stdout.write(
      `${JSON.stringify({ enabled: true, decision, freshness: evaluation.freshness, ...(evaluation.staleReason ? { staleReason: evaluation.staleReason } : {}), whyNotPass: why, checks: evaluation.checks ?? [] }, null, 2)}\n`
    );
  } else {
    if (evaluation.freshness === 'stale') {
      process.stdout.write(`生产准入：STALE（${evaluation.staleReason}）\n`);
      process.stdout.write('  这份 final-report.json 已过期，不能作为当前代码的生产准入结论；请重新 finalize。\n');
    } else {
      process.stdout.write(`生产准入：${decision}\n`);
      for (const item of why) {
        process.stdout.write(`  - ${item}\n`);
      }
    }
  }
  if (evaluation.freshness === 'stale') {
    return 2;
  }
  if (decision === 'DENY') {
    return 1;
  }
  return args.flags['--require-pass'] === true && decision === 'WAIVER' ? 1 : 0;
}

async function dispatch(args: ReturnType<typeof parseArgs>): Promise<number> {
  switch (args.command) {    case 'scan':
      return scanCommand(args);
    case 'status':
      return statusCommand(args);
    case 'next':
      return nextCommand(args);
    case 'queue':
      return queueCommand(args);
    case 'batch-result':
      return batchResultCommand(args);
    case 'explain':
      return explainCommand(args);
    case 'prompt':
      return promptCommand(args);
    case 'build':
      return buildCommand(args);
    case 'finalize':
      return finalizeCommand(args);
    case 'ci':
      return ciGateCommand(args);
    case 'fix':
      return fixCommand(args);
    case 'tools':
      return toolsCommand(args);
    case 'doctor':
      return doctorCommand(args);
    case 'release-gate':
      return releaseGateCommand(args);
    case 'report':
      return reportCommand(args);
    case 'upgrade':
      return upgradeCommand(args);
    case 'authorize':
      return authorizeCommand(args);
    case 'integrate':
      return integrateCommand(args);
    case 'mcp':
      // 启动 stdio 服务端并接管 stdin/stdout，进程不会正常返回
      return new Promise<number>(() => {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        require('./mcp');
      });
    case 'help':
    case '--help':
      process.stdout.write(HELP);
      return 0;
    default:
      process.stdout.write(HELP);
      return 3;
  }
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  if (args.flags['--version'] === true || args.command === 'version') {
    process.stdout.write(`${packageVersion()}\n`);
    return 0;
  }
  const root = targetRoot(args);
  const writes = new Set(['scan', 'build', 'fix', 'upgrade', 'integrate']);
  const tracked = writes.has(args.command) && fs.existsSync(root) && args.command !== 'integrate';
  const startedAt = Date.now();
  if (tracked) {
    setRunActor({ kind: 'cli' });
    if (!readRunState(root)) {
      beginRun(root, 'manual');
    }
    beginTool(root, `cli:${args.command}`, { root });
  }
  let code = 3;
  try {
    code = await dispatch(args);
    return code;
  } finally {
    if (tracked) {
      endTool(root, `cli:${args.command}`, {
        ok: code === 0 || code === 1,
        durationMs: Date.now() - startedAt,
        errorCode: code === 2 ? 'blocked' : undefined
      });
      // 一次性授权绑定 run 后，后续命令必须留在同一个 run 内，直到 finalize 消费授权。
      // 否则 scan/build 等每条 CLI 都会关掉 run，下一组 upgrade 就因“授权已绑定别的 run”被拒。
      const auth = loadAuthorization(root);
      const keepOpen = auth.value?.status === 'active' && Boolean(auth.value.runId);
      if (!keepOpen) {
        finishRun(root, code === 2 ? 'blocked' : 'done');
      }
    }
  }
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error) => {
    process.stderr.write(`[quality-center] 未处理异常：${error instanceof Error ? error.stack : String(error)}\n`);
    process.exitCode = 2;
  });

// 命令行进程不读取 stdin，避免阻塞在 agent 环境里
void process.stdin.isTTY;
