/**
 * 编辑器集成：内容全部集中在 .quality-center/，编辑器目录里只留「指针文件」。
 *
 * 设计要点：
 * - 业务目录零侵入：规则/MCP 都是编辑器强制路径上的薄封装（≤10 行），不复制流程知识；
 * - 生成物可重复执行（幂等），带托管块标记，不覆盖用户自己的规则；
 * - --check 只比对不写，供 CI 发现「策略改了但适配器没同步」；
 * - 启动器 shim 让 MCP 配置不再带扩展版本号，升级扩展不需要改五个编辑器；
 * - 默认只为检测到的编辑器生成适配器；AGENTS.md / .mcp.json 这类兜底文件需显式 --fallback；
 * - 扫描结果与升级计划都在 .quality-center/ 内，由它自带的 .gitignore 忽略，不污染仓库根。
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { defaultPolicyDocument } from './upgradePolicy';
import { packageVersion, PACKAGE_ROOT } from './agentOps';

export type IntegrateMode = 'auto' | 'all';

export interface IntegrateOptions {
  mode: IntegrateMode;
  check: boolean;
  /** 是否额外生成 AGENTS.md / 根 .mcp.json 这类兜底文件（默认否，保持仓库干净） */
  fallback?: boolean;
  /** 生成 CI 门禁工作流；目前只支持 GitHub Actions。 */
  ci?: 'github';
  /** 发布后的 VSIX sha256；提供时写死到 QC_SHA256，空则只校验版本。 */
  vsixSha256?: string;
}

export interface IntegrateFile {
  file: string;
  action: 'created' | 'updated' | 'unchanged' | 'drift' | 'missing';
}

export interface IntegrateResult {
  ok: boolean;
  files: IntegrateFile[];
  notes: string[];
}

const SKILL_REL = path.join('.quality-center', 'skills', 'quality-center-java-upgrade', 'SKILL.md');
const POLICY_REL = path.join('.quality-center', 'upgrade-policy.json');
const RELEASE_POLICY_REL = path.join('.quality-center', 'release-policy.json');
const CLI_REL = path.join('.quality-center', 'bin', 'qc.cjs');
const CI_WORKFLOW_REL = path.join('.github', 'workflows', 'quality-center-gate.yml');

/**
 * CI 模板刻意只做“跑真门禁”：不自动修源码、不自动豁免、不把失败吞成成功。
 * 版本固定为当前扩展版本；sha256 可通过 QC_SHA256 环境变量补上。
 */
function ciWorkflowDocument(vsixSha256 = ''): string {
  const version = packageVersion();
  const sha = /^[a-f0-9]{64}$/i.test(vsixSha256) ? vsixSha256.toLowerCase() : '';
  return [
    '# 由 quality-center integrate --ci github 生成：固定顺序 build package → scan(onlyFixed=false) → finalize → gate',
    'name: quality-center gate',
    '',
    'on:',
    '  push:',
    '    branches: [main]',
    '  pull_request:',
    '',
    'permissions:',
    '  contents: read',
    '',
    'jobs:',
    '  quality-gate:',
    '    runs-on: ubuntu-latest',
    '    env:',
    `      QC_VERSION: "${version}"`,
    '      # 发布后把 VSIX 的 sha256 填在这里；为空时只校验版本，不校验哈希',
    `      QC_SHA256: "${sha}"`,
    '    steps:',
    '      - uses: actions/checkout@v4',
    '        with:',
    '          fetch-depth: 0',
    '      - uses: actions/setup-java@v4',
    '        with:',
    '          distribution: temurin',
    "          java-version: '17'",
    '          cache: maven',
    '      - name: Install Trivy',
    '        run: |',
    '          TRIVY_VERSION=0.77.0',
    '          curl -fsSL -o trivy.tar.gz "https://github.com/aquasecurity/trivy/releases/download/v${TRIVY_VERSION}/trivy_${TRIVY_VERSION}_Linux-64bit.tar.gz"',
    '          tar -xzf trivy.tar.gz trivy',
    '          sudo install -m 0755 trivy /usr/local/bin/trivy',
    '          trivy --version',
    '      - name: Install gitleaks',
    '        run: |',
    "          tag=$(curl -fsSL https://api.github.com/repos/gitleaks/gitleaks/releases/latest | grep -o '\"tag_name\": *\"[^\"]*\"' | head -1 | cut -d'\"' -f4)",
    '          ver=${tag#v}',
    '          curl -fsSL -o gitleaks.tgz "https://github.com/gitleaks/gitleaks/releases/download/${tag}/gitleaks_${ver}_linux_x64.tar.gz"',
    '          tar -xzf gitleaks.tgz gitleaks',
    '          sudo install -m 0755 gitleaks /usr/local/bin/gitleaks',
    '          gitleaks version',
    '      - name: Install quality-center CLI',
    '        run: |',
    '          curl -fsSL -o qc.vsix "https://open-vsx.org/api/dsda56180/quality-center/${QC_VERSION}/file/dsda56180.quality-center-${QC_VERSION}.vsix"',
    '          if [ -n "$QC_SHA256" ]; then echo "$QC_SHA256  qc.vsix" | sha256sum -c -; fi',
    '          unzip -q qc.vsix -d qc-ext',
    '          test -f qc-ext/extension/out/cli.js',
    '      - name: Run production gate',
    '        run: node qc-ext/extension/out/cli.js ci gate . --json > ci-gate.json',
    '      - name: Upload gate evidence',
    '        if: always()',
    '        uses: actions/upload-artifact@v4',
    '        with:',
    '          name: quality-center-gate',
    '          path: |',
    '            .quality-center/final-report.json',
    '            .quality-center/final-report.md',
    '            .quality-center/report.sarif',
    '            .quality-center/release-gate-history.jsonl',
    '            ci-gate.json',
    ''
  ].join('\n');
}

const BEGIN = '<!-- quality-center:begin (generated, do not edit inside) -->';
const END = '<!-- quality-center:end -->';

/**
 * 规则只做路由：不写流程细节，只告诉 AI 去哪读、先做什么。
 * 控制在 10 行以内，避免每次对话都把上下文预算吃掉。
 */
const RULE_BODY = [
  '# 质量中心：依赖与配置安全整改',
  '',
  '遇到 CVE、依赖升级、框架升级或配置安全整改时：',
  '',
  '1. 先读 `.quality-center/skills/quality-center-java-upgrade/SKILL.md` 与 `.quality-center/upgrade-policy.json`；',
  '2. 先调用 `quality_upgrade_plan` 出计划，**不要手改 pom**；只审 `plan.json` 与 `pom.diff`；',
  '3. 落盘必须用 `quality_upgrade_apply`（带 planId + pomHash），再用 `quality_build` 与 `quality_scan` 复扫；',
  '4. 计划里的 skipped / 跨大版本项要逐条解释，未跑通构建不得说「已完成」。',
  '',
  '禁止：为过扫描改 `.trivyignore` / `baseline.json`。'
].join('\n');

/** 数据目录自带的忽略清单：只留策略与技能，扫描/计划产物全部不入库 */
const NESTED_GITIGNORE = [
  '# 由 quality-center 生成：本目录只提交策略、启动器与技能，其余是运行产物',
  'issues.json',
  'scan-digest.json',
  'scan-baseline.json',
  'run-state.json',
  'events.jsonl',
  'mcp-calls.jsonl',
  'mcp-client.json',
  'build-result.json',
  'final-report.json',
  'final-report.md',
  'release-gate-history.jsonl',
  'fix-result.json',
  'fix/',
  'handoff.md',
  'build.log',
  'report.md',
  'report.sarif',
  'scans/',
  'upgrade/',
  '*.log',
  '',
  '# 需要提交的内容（显式放行）',
  '!upgrade-policy.json',
  '!release-policy.json',
  '!release-gate.json',
  '!bin/',
  '!bin/**',
  '!skills/',
  '!skills/**',
  '!.gitignore',
  ''
].join('\n');

const LAUNCHER_CJS = [
  '#!/usr/bin/env node',
  '// generated by quality-center integrate — 解析已安装的 quality-center 扩展并转发到它的 CLI。',
  'const fs = require("fs");',
  'const path = require("path");',
  'const os = require("os");',
  'const cp = require("child_process");',
  '',
  'const HOME = os.homedir();',
  'const ROOTS = [',
  '  path.join(HOME, ".vscode", "extensions"),',
  '  path.join(HOME, ".vscode-insiders", "extensions"),',
  '  path.join(HOME, ".vscode-oss", "extensions"),',
  '  path.join(HOME, ".cursor", "extensions"),',
  '  path.join(HOME, ".cursor-server", "extensions"),',
  '  path.join(HOME, ".trae", "extensions"),',
  '  path.join(HOME, ".trae-cn", "extensions"),',
  '  path.join(HOME, ".windsurf", "extensions")',
  '];',
  '',
  'function versionKey(name) {',
  '  const m = name.match(/quality-center-([0-9]+\\.[0-9]+\\.[0-9]+)/);',
  '  if (!m) return -1;',
  '  return m[1].split(".").map(Number).reduce((acc, n) => acc * 1000 + n, 0);',
  '}',
  '',
  'function findExtension() {',
  '  const candidates = [];',
  '  for (const root of ROOTS) {',
  '    if (!fs.existsSync(root)) continue;',
  '    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {',
  '      if (!entry.isDirectory() || !entry.name.startsWith("dsda56180.quality-center-")) continue;',
  '      const cli = path.join(root, entry.name, "out", "cli.js");',
  '      if (fs.existsSync(cli)) candidates.push({ cli, version: versionKey(entry.name) });',
  '    }',
  '  }',
  '  if (!candidates.length) return undefined;',
  '  candidates.sort((a, b) => b.version - a.version);',
  '  return candidates[0].cli;',
  '}',
  '',
  'function fromConfig() {',
  '  const file = path.join(process.cwd(), ".quality-center", "cli-path.json");',
  '  if (!fs.existsSync(file)) return undefined;',
  '  try {',
  '    const data = JSON.parse(fs.readFileSync(file, "utf8"));',
  '    return typeof data.cli === "string" && fs.existsSync(data.cli) ? data.cli : undefined;',
  '  } catch (_) {',
  '    return undefined;',
  '  }',
  '}',
  '',
  'const cli = process.env.QUALITY_CENTER_CLI || fromConfig() || findExtension();',
  'if (!cli) {',
  '  process.stderr.write("[quality-center] 未找到已安装的 quality-center 扩展。请先安装扩展，或在 .quality-center/cli-path.json 指定 cli 路径。\\n");',
  '  process.exit(2);',
  '}',
  'const result = cp.spawnSync(process.execPath, [cli, ...process.argv.slice(2)], { stdio: "inherit" });',
  'process.exit(result.status === null ? 2 : result.status);'
].join('\n');

const LAUNCHER_CMD = ['@echo off', 'node "%~dp0qc.cjs" %*', ''].join('\n');
const LAUNCHER_SH = ['#!/bin/sh', 'exec node "$(dirname "$0")/qc.cjs" "$@"', ''].join('\n');

/**
 * Trae 不会展开 MCP 配置里的 ${workspaceFolder}，会把字面量直接传给 node。
 * 因此这里写项目内的绝对启动器路径和 cwd；每个仓库的配置本来由本仓库生成，可移植性由重新接入保证。
 */
function mcpServer(root: string) {
  return {
    command: 'node',
    args: [path.join(root, '.quality-center', 'bin', 'qc.cjs'), 'mcp'],
    cwd: path.resolve(root)
  };
}

function ruleDocument(): string {
  return ['---', 'description: 质量中心：按 quality-center 标准做依赖与配置安全整改（先出计划再改文件）',
    'globs:', '  - "pom.xml"', '  - "**/application*.yml"', '  - "**/*.java"', 'alwaysApply: false', '---', '', RULE_BODY, ''].join('\n');
}

function instructionsDocument(): string {
  return [
    '---',
    'description: 质量中心升级与配置安全整改的标准流程',
    'applyTo: "**"',
    '---',
    '',
    RULE_BODY,
    ''
  ].join('\n');
}

function agentsBlock(): string {
  return [BEGIN, '## 质量中心（quality-center）', '', RULE_BODY, '', END, ''].join('\n');
}

function writeManaged(file: string, content: string, check: boolean): IntegrateFile['action'] {
  if (!fs.existsSync(file)) {
    if (check) {
      return 'missing';
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content, 'utf8');
    return 'created';
  }
  const current = fs.readFileSync(file, 'utf8');
  if (current === content) {
    return 'unchanged';
  }
  if (check) {
    return 'drift';
  }
  fs.writeFileSync(file, content, 'utf8');
  return 'updated';
}

/** 在 markdown 里维护托管块：只替换块内内容，块外的用户内容原样保留 */
function upsertBlock(file: string, block: string, check: boolean): IntegrateFile['action'] {
  const body = `${block}`;
  if (!fs.existsSync(file)) {
    if (check) {
      return 'missing';
    }
    fs.writeFileSync(file, body, 'utf8');
    return 'created';
  }
  const current = fs.readFileSync(file, 'utf8');
  const begin = current.indexOf(BEGIN);
  const end = current.indexOf(END);
  let next: string;
  if (begin >= 0 && end > begin) {
    next = current.slice(0, begin) + body + current.slice(end + END.length + 1);
  } else {
    next = `${current.replace(/\s*$/, '')}\n\n${body}`;
  }
  if (next === current) {
    return 'unchanged';
  }
  if (check) {
    return 'drift';
  }
  fs.writeFileSync(file, next, 'utf8');
  return 'updated';
}

/** MCP 配置：合并 server 条目，不覆盖用户其它 MCP 服务 */
function upsertMcpJson(
  file: string,
  shape: 'mcpServers' | 'servers',
  root: string,
  check: boolean
): IntegrateFile['action'] {
  const server = mcpServer(root);
  const entry =
    shape === 'servers'
      ? { type: 'stdio', ...server }
      : { ...server };
  let doc: Record<string, unknown> = {};
  const existed = fs.existsSync(file);
  if (existed) {
    try {
      doc = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    } catch {
      return 'drift';
    }
  }
  const servers = (doc[shape] as Record<string, unknown> | undefined) ?? {};
  const current = JSON.stringify(servers['quality-center']);
  const expected = JSON.stringify(entry);
  if (current === expected) {
    return 'unchanged';
  }
  if (check) {
    return existed ? 'drift' : 'missing';
  }
  servers['quality-center'] = entry;
  doc[shape] = servers;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`, 'utf8');
  return existed ? 'updated' : 'created';
}

function detect(root: string): Set<string> {
  const found = new Set<string>();
  if (fs.existsSync(path.join(root, '.trae'))) {
    found.add('trae');
  }
  if (fs.existsSync(path.join(root, '.cursor'))) {
    found.add('cursor');
  }
  if (fs.existsSync(path.join(root, '.vscode'))) {
    found.add('vscode');
  }
  if (fs.existsSync(path.join(root, '.github'))) {
    found.add('github');
  }
  // 项目里还没有对应目录，但本机装了该编辑器时也算使用方：
  // Trae 的项目规则目录要等首次写入才出现，只靠目录判断会漏掉真实用户。
  const home = os.homedir();
  if (!found.has('trae') && (fs.existsSync(path.join(home, '.trae-cn')) || fs.existsSync(path.join(home, '.trae')))) {
    found.add('trae');
  }
  if (!found.has('cursor') && fs.existsSync(path.join(home, '.cursor'))) {
    found.add('cursor');
  }
  return found;
}

export function integrate(root: string, options: IntegrateOptions): IntegrateResult {
  const files: IntegrateFile[] = [];
  const notes: string[] = [];
  const check = options.check;

  const record = (file: string, action: IntegrateFile['action'], label?: string): void => {
    files.push({ file: path.relative(root, file).split(path.sep).join('/') || label || file, action });
  };

  // 1. 单一事实源
  const policyFile = path.join(root, POLICY_REL);
  if (fs.existsSync(policyFile)) {
    // 已有策略只补缺失键（例如新加的 runTests / allowDependencyManagement），不覆盖用户调过的值
    try {
      const current = JSON.parse(fs.readFileSync(policyFile, 'utf8')) as Record<string, unknown>;
      const defaults = defaultPolicyDocument(root) as unknown as Record<string, unknown>;
      // 按项白名单是可选键：已有策略不写也能工作，避免升级插件后误报 drift
      const optionalKeys = new Set(['dependencyManagementAllowlist']);
      const missing = Object.keys(defaults).filter(
        (key) => !optionalKeys.has(key) && defaults[key] !== undefined && !(key in current)
      );
      if (missing.length === 0) {
        record(policyFile, 'unchanged');
      } else if (check) {
        record(policyFile, 'drift');
        notes.push(`策略缺少新键：${missing.join(', ')}；执行 integrate 可补默认值`);
      } else {
        const merged = { ...defaults, ...current };
        fs.writeFileSync(policyFile, `${JSON.stringify(merged, null, 2)}\n`, 'utf8');
        record(policyFile, 'updated');
        notes.push(`已为已有策略补齐新键：${missing.join(', ')}（保留原值）`);
      }
    } catch {
      record(policyFile, 'drift');
      notes.push('upgrade-policy.json 不是合法 JSON，未自动覆盖；请手工修复');
    }
  } else if (check) {
    record(policyFile, 'missing');
  } else {
    fs.mkdirSync(path.dirname(policyFile), { recursive: true });
    fs.writeFileSync(policyFile, `${JSON.stringify(defaultPolicyDocument(root), null, 2)}\n`, 'utf8');
    record(policyFile, 'created');
    notes.push('已写入默认策略：请按项目实际约束调整 frameworkTargets / forbiddenPackages / buildGate');
  }

  record(
    path.join(root, RELEASE_POLICY_REL),
    writeManaged(
      path.join(root, RELEASE_POLICY_REL),
      `${JSON.stringify({ minExecutedTests: 10, requireTests: true, maxManualItems: 0 }, null, 2)}\n`,
      check
    )
  );

  record(path.join(root, CLI_REL), writeManaged(path.join(root, CLI_REL), LAUNCHER_CJS, check));
  record(path.join(root, '.quality-center', 'bin', 'qc.cmd'), writeManaged(path.join(root, '.quality-center', 'bin', 'qc.cmd'), LAUNCHER_CMD, check));
  record(path.join(root, '.quality-center', 'bin', 'qc.sh'), writeManaged(path.join(root, '.quality-center', 'bin', 'qc.sh'), LAUNCHER_SH, check));
  record(
    path.join(root, '.quality-center', '.gitignore'),
    writeManaged(path.join(root, '.quality-center', '.gitignore'), NESTED_GITIGNORE, check)
  );

  const skillSource = path.join(PACKAGE_ROOT, 'skills', 'quality-center-java-upgrade', 'SKILL.md');
  const skillTarget = path.join(root, SKILL_REL);
  if (fs.existsSync(skillSource)) {
    record(skillTarget, writeManaged(skillTarget, fs.readFileSync(skillSource, 'utf8'), check));
  } else {
    notes.push(`扩展目录里没有 Skill 源文件：${skillSource}`);
    record(skillTarget, 'missing');
  }

  // 2. 编辑器适配器（只写检测到的编辑器；内容都指向 .quality-center/，这里只是薄封装）
  const targets = options.mode === 'all' ? new Set(['trae', 'cursor', 'vscode', 'github']) : detect(root);
  if (options.mode === 'auto' && targets.size === 0) {
    notes.push('未检测到任何编辑器；只写了 .quality-center/ 数据目录，可用 integrate --all 全量铺开');
  }

  const rule = ruleDocument();
  if (targets.has('trae')) {
    record(path.join(root, '.trae', 'rules', 'quality-center.md'), writeManaged(path.join(root, '.trae', 'rules', 'quality-center.md'), rule, check));
    record(path.join(root, '.trae', 'mcp.json'), upsertMcpJson(path.join(root, '.trae', 'mcp.json'), 'mcpServers', root, check));
    notes.push('Trae：项目级 MCP 需在 设置 > MCP 打开「启用项目级 MCP」并确认信任');
  }
  if (targets.has('cursor')) {
    record(path.join(root, '.cursor', 'rules', 'quality-center.mdc'), writeManaged(path.join(root, '.cursor', 'rules', 'quality-center.mdc'), rule, check));
    record(path.join(root, '.cursor', 'mcp.json'), upsertMcpJson(path.join(root, '.cursor', 'mcp.json'), 'mcpServers', root, check));
  }
  if (targets.has('vscode')) {
    record(path.join(root, '.vscode', 'mcp.json'), upsertMcpJson(path.join(root, '.vscode', 'mcp.json'), 'servers', root, check));
  }
  if (targets.has('github')) {
    record(
      path.join(root, '.github', 'instructions', 'quality-center.instructions.md'),
      writeManaged(path.join(root, '.github', 'instructions', 'quality-center.instructions.md'), instructionsDocument(), check)
    );
  }

  // 2.5 CI 门禁：只生成工作流，不替用户决定何时启用门禁
  if (options.ci === 'github') {
    record(
      path.join(root, CI_WORKFLOW_REL),
      writeManaged(path.join(root, CI_WORKFLOW_REL), ciWorkflowDocument(options.vsixSha256), check)
    );
    notes.push(
      `CI 模板已指向 quality-center ${packageVersion()}；${
        options.vsixSha256
          ? '已锁定 VSIX sha256'
          : '发布后把 VSIX sha256 填到 QC_SHA256，未填时只校验版本'
      }`
    );
  }

  // 3. 兜底文件：仅当显式要求时生成，避免在仓库根多出 AGENTS.md / .mcp.json
  if (options.fallback) {
    record(path.join(root, '.mcp.json'), upsertMcpJson(path.join(root, '.mcp.json'), 'mcpServers', root, check));
    record(path.join(root, 'AGENTS.md'), upsertBlock(path.join(root, 'AGENTS.md'), agentsBlock(), check));
  } else {
    notes.push('未写 AGENTS.md / 根 .mcp.json（兜底文件默认关闭）；需要时加 --fallback');
  }

  const drifted = files.filter((item) => item.action === 'drift' || item.action === 'missing');
  const notGenerated: string[] = [];
  if (!targets.has('trae')) {
    notGenerated.push('.trae（Trae）');
  }
  if (!targets.has('cursor')) {
    notGenerated.push('.cursor（Cursor）');
  }
  if (!targets.has('vscode')) {
    notGenerated.push('.vscode/mcp.json（VS Code）');
  }
  if (!targets.has('github')) {
    notGenerated.push('.github/instructions（Copilot）');
  }
  if (options.mode === 'auto' && notGenerated.length > 0) {
    notes.push(`未生成：${notGenerated.join('、')}；需要一次铺开时执行 integrate --all`);
  }
  return { ok: check ? drifted.length === 0 : true, files, notes };
}
