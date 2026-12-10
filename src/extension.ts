import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { initMaven } from './maven';
import { QualityViewProvider, openIssue } from './panel/QualityViewProvider';
import { ScanRunner } from './scanner';
import { integrate } from './integrate';
import { detectSetup } from './setupCheck';
import { buildAgentPrompt } from './agentPrompt';
import {
  readReleaseGateConfig,
  RELEASE_GATE_FILE,
  setReleaseGateEnabled,
  writeReleaseGateConfig
} from './releaseGate';

/** 只有可能影响扫描结果的文件才触发保存后扫描 */
const SAVE_SCAN_EXT = /\.(java|xml|properties|ya?ml|toml|json|gradle|kts)$/i;
const IGNORED_DIRS = new Set(['target', 'node_modules', '.git', 'build', 'out']);

async function copyAgentPrompt(
  root: string,
  failure?: string,
  mode: 'assist' | 'drive' = 'assist'
): Promise<void> {
  const text = buildAgentPrompt(root, { failure, mode: mode === 'drive' ? 'drive' : 'assist' });
  await vscode.env.clipboard.writeText(text);
  void vscode.window.showInformationMessage(
    mode === 'drive'
      ? '已复制 MCP 入口：AI 会先做一次目标确认，然后按 autopilot 连续执行并在最后复扫。'
      : '已复制给 AI 的启动指令：粘贴到编辑器 AI 对话框（或让 CLI 里的 AI 读 .quality-center/ 与 MCP 工具）即可继续。'
  );
}

async function runIntegrate(root: string, mode: 'auto' | 'all'): Promise<void> {
  const result = integrate(root, { mode, check: false });
  const changed = result.files.filter((item) => item.action === 'created' || item.action === 'updated').length;
  const missingSkill = result.files.find((item) => item.action === 'missing');
  const message =
    changed > 0
      ? `质量中心：已为项目写入 ${changed} 个配置（策略 / 启动器 / Skill / 规则 / MCP）。`
      : '质量中心：项目配置已是最新，无需写入。';
  const detail = missingSkill
    ? `\n未生成：${missingSkill.file}（扩展内缺少源文件，请重新安装扩展）`
    : '\n重新加载窗口后，AI 才会读取这些配置。';
  const choice = await vscode.window.showInformationMessage(`${message}${detail}`, '重载窗口', '复制 AI 启动指令');
  if (choice === '重载窗口') {
    await vscode.commands.executeCommand('workbench.action.reloadWindow');
  } else if (choice === '复制 AI 启动指令') {
    await copyAgentPrompt(root);
  }
}

async function maybePromptSetup(context: vscode.ExtensionContext, root: string): Promise<void> {
  if (!fs.existsSync(path.join(root, 'pom.xml'))) {
    return;
  }
  const key = `qualityCenter.setupPrompted:${root}`;
  if (context.globalState.get<boolean>(key)) {
    return;
  }
  const state = detectSetup(root);
  if (state.configured) {
    return;
  }
  const sample = state.missing.slice(0, 3).join('、');
  const choice = await vscode.window.showInformationMessage(
    `本项目还没接入质量中心的 AI 修复流程（缺 ${state.missing.length} 项：${sample}${state.missing.length > 3 ? ' 等' : ''}）。` +
      '配置后 AI 会按标准先出升级计划、不直接改 pom。',
    '一键配置',
    '为所有编辑器配置',
    '稍后',
    '本项目不再提示'
  );
  if (choice === '一键配置') {
    await runIntegrate(root, 'auto');
  } else if (choice === '为所有编辑器配置') {
    await runIntegrate(root, 'all');
  } else if (choice === '本项目不再提示') {
    await context.globalState.update(key, true);
  }
}

export function activate(context: vscode.ExtensionContext): void {
  initMaven(context.storageUri?.fsPath ?? context.globalStorageUri?.fsPath);
  const runner = new ScanRunner(context);
  const provider = new QualityViewProvider(runner, context);

  context.subscriptions.push(provider);
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(QualityViewProvider.viewId, provider, {
      webviewOptions: { retainContextWhenHidden: true }
    })
  );

  const projectRoot = (): string | undefined => provider.activeRoot();

  context.subscriptions.push(
    vscode.commands.registerCommand('qualityCenter.scan', () => provider.scanAndPush(true)),
    vscode.commands.registerCommand('qualityCenter.autoFix', () => provider.fixAll()),
    vscode.commands.registerCommand('qualityCenter.deepFix', () => provider.deepFix()),
    vscode.commands.registerCommand('qualityCenter.copyMarkdown', () => provider.copyMarkdown()),
    vscode.commands.registerCommand('qualityCenter.writeReport', () => provider.exportReport()),
    vscode.commands.registerCommand('qualityCenter.openIssue', (file?: string, line?: number) => {
      if (file) {
        return openIssue(file, line ?? 0);
      }
      return undefined;
    }),
    vscode.commands.registerCommand('qualityCenter.openSettings', () =>
      vscode.commands.executeCommand('workbench.action.openSettings', 'qualityCenter')
    ),
    // 侧栏按钮万一失灵（旧版界面/消息没到），命令面板里还有一条确定能走的路
    vscode.commands.registerCommand('qualityCenter.openGatePage', () => provider.openGatePageFromCommand()),
    vscode.commands.registerCommand('qualityCenter.toggleReleaseGate', async () => {
      const root = projectRoot();
      if (!root) {
        void vscode.window.showInformationMessage('请先打开一个项目文件夹。');
        return;
      }
      const current = readReleaseGateConfig(root);
      const enabled = current.value.enabled;
      const action = await vscode.window.showInformationMessage(
        enabled
          ? '生产准入门禁当前已启用：finalize 会计算 PASS/WAIVER/DENY，并在报告、面板和 status 中显示。关闭后完全不显示、不限制。'
          : '生产准入门禁当前已关闭：finalize 不计算、不显示、不限制。开启后才会计算生产准入。',
        { modal: true },
        enabled ? '关闭生产门禁' : '开启生产门禁',
        '取消'
      );
      if (action !== (enabled ? '关闭生产门禁' : '开启生产门禁')) {
        return;
      }
      setReleaseGateEnabled(root, !enabled, 'vscode-command');
      void vscode.window.showInformationMessage(
        !enabled
          ? '生产准入门禁已开启：下次 finalize 会写入 release 字段。'
          : '生产准入门禁已关闭：下次 finalize 不再输出 release 字段。'
      );
    }),
    vscode.commands.registerCommand('qualityCenter.openReleaseGate', async () => {
      const root = projectRoot();
      if (!root) {
        void vscode.window.showInformationMessage('请先打开一个项目文件夹。');
        return;
      }
      const current = readReleaseGateConfig(root);
      if (!current.exists) {
        writeReleaseGateConfig(root, current.value);
      }
      const file = path.join(root, RELEASE_GATE_FILE);
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
      await vscode.window.showTextDocument(doc);
    }),
    vscode.commands.registerCommand('qualityCenter.upgradeDeps', () => provider.upgradeDependencies()),
    vscode.commands.registerCommand('qualityCenter.switchProject', () => provider.pickProject()),
    vscode.commands.registerCommand('qualityCenter.integrate', async () => {
      const root = projectRoot();
      if (!root) {
        void vscode.window.showInformationMessage('请先打开一个项目文件夹。');
        return;
      }
      await runIntegrate(root, 'auto');
    }),
    vscode.commands.registerCommand('qualityCenter.integrateAll', async () => {
      const root = projectRoot();
      if (!root) {
        void vscode.window.showInformationMessage('请先打开一个项目文件夹。');
        return;
      }
      await runIntegrate(root, 'all');
    }),
    vscode.commands.registerCommand('qualityCenter.copyAgentPrompt', async () => {
      const root = projectRoot();
      if (!root) {
        void vscode.window.showInformationMessage('请先打开一个项目文件夹。');
        return;
      }
      await copyAgentPrompt(root);
    }),
    vscode.commands.registerCommand('qualityCenter.copyAgentDriverPrompt', async () => {
      const root = projectRoot();
      if (!root) {
        void vscode.window.showInformationMessage('请先打开一个项目文件夹。');
        return;
      }
      await copyAgentPrompt(root, undefined, 'drive');
    })
  );

  // 启动检测：只提示一次，不自动改用户项目
  setTimeout(() => {
    const root = projectRoot();
    if (root) {
      void maybePromptSetup(context, root);
    }
  }, 3000);
  context.subscriptions.push(
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      const root = projectRoot();
      if (root) {
        void maybePromptSetup(context, root);
      }
    })
  );

  let timer: NodeJS.Timeout | undefined;
  context.subscriptions.push(
    vscode.workspace.onDidSaveTextDocument((document) => {
      const config = vscode.workspace.getConfiguration('qualityCenter');
      if (!config.get<boolean>('scanOnSave', false)) {
        return;
      }
      if (document.uri.scheme !== 'file' || !SAVE_SCAN_EXT.test(document.uri.fsPath)) {
        return;
      }
      const root = provider.activeRoot();
      if (!root) {
        return;
      }
      if (!provider.shouldScanFile(document.uri.fsPath)) {
        return;
      }
      // AI 正在通过 MCP 改代码：每次写入都触发复扫会与 AI 自己的 quality_scan 叠加，
      // 还会出现“已有结果却仍在扫描”的错觉；等 AI 当前阶段结束再让保存扫描生效。
      if (provider.agentRunActive()) {
        return;
      }
      const relative = path.relative(root, document.uri.fsPath);
      if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
        return;
      }
      if (relative.split(path.sep).some((segment) => IGNORED_DIRS.has(segment))) {
        return;
      }
      if (timer) {
        clearTimeout(timer);
      }
      const savedFile = document.uri.fsPath;
      timer = setTimeout(() => {
        if (provider.shouldScanFile(savedFile) && !provider.agentRunActive()) {
          void provider.scanAndPush(false, '保存后重扫');
        }
      }, 1500);
    })
  );

  // 启动扫描不再只看「有没有恢复出结果」：结果对应的 pom/工作区变了才扫（原因写日志）
  setTimeout(() => {
    void provider.scanOnStartupIfStale();
  }, 1500);
}

export function deactivate(): void {
  // 无需清理：所有资源已注册到 context.subscriptions
}
