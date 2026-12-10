const fs = require('fs');
const path = require('path');
const { getHtml } = require('../out/panel/html.js');
const h = getHtml({ cspSource: 'x', nonce: 'n' });
const chooseBranch = h.slice(h.indexOf("key === 'chooseUpgrade'"), h.indexOf("} else if (key === 'showRoutes'"));
const provider = fs.readFileSync(path.join(__dirname, '..', 'src', 'panel', 'QualityViewProvider.ts'), 'utf8');
const finalize = fs.readFileSync(path.join(__dirname, '..', 'src', 'finalize.ts'), 'utf8');
const extension = fs.readFileSync(path.join(__dirname, '..', 'src', 'extension.ts'), 'utf8');
const nextAction = fs.readFileSync(path.join(__dirname, '..', 'src', 'nextAction.ts'), 'utf8');
const planFile = fs.readFileSync(path.join(__dirname, '..', 'src', 'upgradePlanFile.ts'), 'utf8');
const planReport = fs.readFileSync(path.join(__dirname, '..', 'src', 'panel', 'planDiffReport.ts'), 'utf8');
const agentApi = fs.readFileSync(path.join(__dirname, '..', 'src', 'agentApi.ts'), 'utf8');
const agentOps = fs.readFileSync(path.join(__dirname, '..', 'src', 'agentOps.ts'), 'utf8');
const agentPromptSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'agentPrompt.ts'), 'utf8');
const decisionsPage = fs.readFileSync(path.join(__dirname, '..', 'src', 'panel', 'decisionsPage.ts'), 'utf8');
const authPage = fs.readFileSync(path.join(__dirname, '..', 'src', 'panel', 'authorizationPage.ts'), 'utf8');
const gates = fs.readFileSync(path.join(__dirname, '..', 'src', 'gates.ts'), 'utf8');
const gatePage = fs.readFileSync(path.join(__dirname, '..', 'src', 'panel', 'gatePage.ts'), 'utf8');
const zh = fs.readFileSync(path.join(__dirname, '..', 'src', 'zh.ts'), 'utf8');
const flowPromptSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'panel', 'flowPrompt.ts'), 'utf8');
let panelScriptOk = true;
try {
  const tagStart = h.indexOf('<script nonce="');
  const bodyStart = h.indexOf('>', tagStart) + 1;
  const scriptEnd = h.lastIndexOf('</script>');
  new Function(h.slice(bodyStart, scriptEnd));
} catch {
  panelScriptOk = false;
}
// 授权页的内联脚本以前没被编译过，写错一个括号就整个页面点不动
let authScriptOk = true;
try {
  const { getAuthorizationHtml } = require('../out/panel/authorizationPage.js');
  const authHtml = getAuthorizationHtml({
    project: 'p', nonce: 'n', cspSource: 'x', signer: 's', planId: 'up-1', planReused: true,
    stalePlan: false, totalItems: 1, families: [], crossLine: [], dm: [], terminalPolicy: 'report-and-finish'
  });
  const start = authHtml.indexOf('<script nonce="');
  const bodyStart = authHtml.indexOf('>', start) + 1;
  new Function(authHtml.slice(bodyStart, authHtml.lastIndexOf('</script>')));
} catch {
  authScriptOk = false;
}
const checks = {
  panelScriptSyntax: panelScriptOk,
  authPageScriptSyntax: authScriptOk,
  aiBusy: h.includes('body.ai-busy'),  aiStatus: h.includes('id="aistatus"'),
  aiBeforeSummary: h.indexOf('id="aistatus"') >= 0 && h.indexOf('id="aistatus"') < h.indexOf('id="summary"'),
  mcpButton: h.includes('id="mcpbtn"') && h.includes('>MCP</button>'),
  mcpOnRight: h.indexOf('class="spacer"') >= 0 && h.indexOf('class="spacer"') < h.indexOf('id="mcpbtn"'),
  msgBar: h.includes('id="msgbar"'),
  msgBarBeforeAi: h.indexOf('id="msgbar"') >= 0 && h.indexOf('id="msgbar"') < h.indexOf('id="aistatus"'),
  noFixBar: !h.includes('id="fixbar"') && !h.includes('id="buildbar"'),
  emptyWorkbench: h.includes("case 'scan':") && h.includes('wz-empty') && !h.includes("wizard('开始扫描'"),
  msgBarActions: h.includes("action('构建并扫描'"),
  scopeCopyAi: h.includes('data-wz="copyScopes"') && h.includes('wz-scope-run'),
  severityPicker: h.includes('id="sevPick"') && h.includes('严重度') &&
    h.includes('minSeverity'),
  scopeCaret: h.includes('wz-scope-caret'),
  fixCaret: h.includes('wz-fixplan-caret') && h.includes('wz-fixplan-fold'),
  msgBarDedupesPlan: !h.includes("action('一键修复'") && !h.includes("action('自动修复'"),
  onePlanActionCenter: !h.includes('升级计划待执行') && h.indexOf('id="wizard"') < h.indexOf('id="tabs"'),
  planDetail: h.includes('wz-fixsection') && h.includes('n.plan.candidates') &&
    !h.includes('<details class="wz-plan">'),
  fullRepairPlan: h.includes('升级计划明细'),
  overviewFirst: h.includes('扫描结果总览') && h.indexOf('扫描结果总览') < h.indexOf('var gate =') &&
    h.indexOf('扫描结果总览') < h.indexOf('var primaryRow'),
  overviewSingleLine: h.includes('.wz-overview-cell .label') &&
    h.includes('white-space: nowrap; overflow: hidden; text-overflow: ellipsis'),
  overviewMergedLabels: h.includes('代码质量+语义') && h.includes('静态+配置') &&
    h.includes('Checkstyle '),
  reportLink: h.includes('data-msg="openReport"') && h.includes('查看报告'),
  reportLinkBound: h.includes('querySelector(\'[data-msg="openReport"]\')') &&
    h.includes("vscode.postMessage({ type: 'openReport' })"),
  choiceRoutes: h.includes('wz-choices') && h.includes('wz-choice-grid') &&
    ['升级依赖', '自动修复', '全部依赖', 'AI 修复'].every((label) => h.includes(label)),
  choiceSingleRow: h.includes('grid-template-columns: repeat(3, minmax(0, 1fr))') &&
    !h.includes('wz-choice-full'),
  choiceCardsFitContent: h.includes('align-items: stretch') &&
    h.includes('min-height: 2.8em; margin-top: 3px'),
  // 卡片内按钮不能被全局 button 的 flex:1 拉起变形，标题也不能被压成竖排
  choiceButtonsNoGrow: h.includes('flex: 0 0 auto') && h.includes('.wz-choice .secondary'),
  choiceTitleKeepsOneLine: h.includes('.wz-choice-title > span:first-child') &&
    h.includes('white-space: nowrap'),
  choiceNoWrap: h.includes('flex-wrap: nowrap') &&
    h.includes('white-space: nowrap') &&
    h.includes("'安全修复 ' + fixableCount"),
  noManualLabel: !h.includes('>手动处理<'),
  aiButtonBeforeScope: h.indexOf('id="scopeCopyBtn"') < h.indexOf('class="wz-scope-picker"'),
  choiceButtons: ["btn('chooseUpgrade'", "btn('fixAll'", "btn('upgradeDeps'", 'data-wz="copyScopes"'].every((key) =>
    h.includes(key)
  ),
  chooseUpgradeOpensPreview: chooseBranch.includes("postMessage({ type: 'upgradeDeps' })") &&
    !chooseBranch.includes("routePick = 'upgrade'"),
  routeGate: h.includes('function buildGate(includeDependency)') &&
    h.includes('planLevelBlocks') && h.includes('buildGate(upgradeFlow || !hubMode)') &&
    h.includes('buildGate(false)') === false,
  routeBack: h.includes("btn('showRoutes'") && h.includes('wz-route-head') &&
    h.includes('升级计划明细'),
  aiFirstHub: h.includes('wz-ai-first') && h.includes('>AI 处理</button>') &&
    !h.includes('为什么 AI 优先') && !h.includes('建议先交给 AI') && !h.includes('AI 负责编排'),
  aiFirstGreen: h.includes('border: 2px solid #3fb950'),
  primaryButtonsBlue: h.includes('#scan,') &&
    h.includes('.wz-ai-first .wz-scope-run') &&
    h.includes('background: #0e639c'),
  hubTitleHidden: h.includes("if (hubMode) title = '';"),
  compactChoiceButtons: h.includes('.wz-choice .secondary') && h.includes('align-self: flex-start; width: auto'),
  upgradeDetailOnly: h.includes('<strong>升级计划明细</strong>') &&
    !h.includes('配置安全（qcsec）') && !h.includes('SpotBugs / qcsec 不在一键修复范围内'),
  detailsLast: h.includes('upgradeFlow ? fixPlan') && h.indexOf('hubMode ? choiceHub') > h.indexOf('var primaryRow'),
  noDuplicateGroupChips: !h.includes('<div class="wz-groups">'),
  noLongPurpose: !h.includes('先选范围：全面修复交给 AI'),
  notesInsideFixPlan: h.includes('<div class="wz-fixbody">') && !h.includes('notes +'),
  blockersAboveFold: h.includes('var gate =') && h.includes('wz-gate block') &&
    h.indexOf('var primaryRow') > h.indexOf('var gate ='),
  rollbackEverywhere: h.includes('function addRevert()') && h.includes("'回滚到计划前', false, 'danger'") &&
    h.includes('addRevert();'),
  busyLocksWrites: h.includes('var writeKeys') && h.includes('busy && writeKeys[key]'),
  openPolicyPrimary: h.includes("btn('openPolicy'") && h.includes("type: 'openPolicyPreview'") &&
    provider.includes('openPolicyPreview'),
  noHandoffCtaAfterPlan: !provider.includes('升级第一组'),
  aiFirstInPlanCard: h.includes('data-wz="copyScopes"') && h.includes('AI 修复'),
  scopeChooser: h.includes('wz-scope-picker') && h.includes('scopePickSummary') && h.includes('data-scope-pick="'),
  scopePlanInMenu: !h.includes('scopePlanBtn') && !h.includes('wz-scope-menu-foot'),
  scopeMenuOverlay: h.includes('position: absolute; left: 0; right: auto; top: calc(100% + 4px)') &&
    h.includes('min-width: 262px'),
  autoFixInPlan: h.includes("btn('fixAll', '安全自动修复 ") && h.includes("type: 'fixAll'"),
  singlePrimaryAction: h.includes('wz-primary-row') && h.includes('wz-primary') &&
    !h.includes('wz-actions'),
  advancedRepairs: h.includes('深度重构（OpenRewrite）') && h.includes("btn('deepFix'") &&
    h.includes("btn('deepScan'") && h.includes('opt-rewritescan'),
  noToolbarWrites: !h.includes('id="deepfix"') && !h.includes('id="upgrade"'),
  upgradePreviewPage: provider.includes('await this.showUpgradePreview'),
  upgradePreviewOnlySkips: fs.readFileSync(path.join(__dirname, '..', 'src', 'panel', 'deepFixPanel.ts'), 'utf8')
    .includes('直接依赖已处理完'),
  upgradePreviewExplain: fs.readFileSync(path.join(__dirname, '..', 'src', 'panel', 'deepFixPanel.ts'), 'utf8')
    .includes('id="authorizeSkips"') && provider.includes("message.type === 'authorizeSkips'"),
  autoFixPreviewPage: provider.includes('showAutoFixPreview') && fs.existsSync(path.join(__dirname, '..', 'src', 'panel', 'autoFixPreview.ts')),
  skippedDecision: h.includes('需要你决定 · ') && h.includes('wz-gate warn') &&
    !h.includes('wz-decision-btn') && !h.includes('打开升级预览，一并选择'),
  skippedPlainReason: !h.includes('策略未授权或需人工处理') && !h.includes('allowDependencyManagement=false'),
  scopeDistinct: ['upgrade', 'consolidation', 'code', 'secrets', 'static'].every((s) =>
    h.includes(`key: '${s}', label:`)
  ),
  scopeCheckboxWiring: h.includes('updateScopePickerUI') && h.includes("type: 'copyScopes'") &&
    provider.includes("case 'copyScopes'"),
  pageScroll: h.includes('overflow-y: auto') && h.includes('#list { overflow: visible; }'),
  planInsideFixPlan: !h.includes('<details class="wz-plan">'),
  fixPlanFolded: h.includes('<details class="wz-fixplan">'),
  mcpReadyHidden: !h.includes("if (mcp.state === 'ready')"),
  noAiDataButton: !h.includes('AI 数据'),
  planUsesNormalizedIssues: (provider.match(/createUpgradePlan\(root, readIssues\(root\)/g) || []).length >= 3,
  progressSeparated: h.includes('progressBusy'),
  catFallback: h.includes('猫咪正在准备扫描'),
  projectSwitcher: h.includes('id="projectbar"') && h.includes('id="project-select"') &&
    h.includes("type: 'selectProject'") && !h.includes('全部项目'),
  projectHidesSingle: h.includes('projects.length <= 1') && h.includes("bar.style.display = 'none'"),
  projectOnlyActive: h.includes('只扫描和操作当前项目') && h.includes('projectmeta'),
  finalReport: h.includes('最终验收'),
  finalResultCard: h.includes('本次修复结果') && h.includes('wz-result') &&
    h.includes('state.final') && h.includes('bySource'),
  finalResultExplainsLimits: h.includes('待授权 · ') && h.includes('跨大版本 · ') &&
    h.includes('只报告项') && h.includes('AI 不自动改'),
  finalResultDecisionActions: h.includes("data-wz=\"openPolicy\"") &&
    h.includes("data-wz=\"openHandoff\"") && h.includes("data-wz=\"copyRemaining\"") &&
    h.includes("data-wz=\"openFinalReport\"") && h.includes("data-wz=\"focusIssues\""),
  finalResultProviderWiring: provider.includes("case 'openFinalReport'") &&
    provider.includes("case 'copyRemaining'") && provider.includes('copyRemainingPrompt') &&
    provider.includes('openFinalReport()'),
  finalResultManualGuidance: h.includes('逐项授权') &&
    h.includes('入口在「下一步」的「去授权」') && h.includes('查看说明'),
  finalResultEntry: h.includes("focus('查看结果', 'wizard')") === false &&
    h.includes("hasGateAsk('auth')") && h.includes('统一在上方「下一步」里'),
  finalResultStaleVisible: h.includes('上一轮修复结果') && h.includes('wz-result-stale') &&
    h.includes('currentPlanId') && provider.includes("staleReason: 'new-plan'") &&
    provider.includes("'newer-scan'"),
  finalScanNotice: h.includes('正在重新扫描') && h.includes('扫描完成后面板会自动刷新') &&
    h.includes('重扫中') && extension.includes('agentRunActive') &&
    provider.includes('agentRunActive(): boolean'),
  finalHistoryCollapsed: h.includes('wz-result-history') && h.includes('wz-history-report') &&
    h.includes('historyBlock') && !h.includes('🧾 上一轮验收') &&
    !h.includes('上一轮验收已归档'),
  finalHistoryAtBottom: h.includes('+ historyBlock') && h.includes('historyBlock'),
  currentPlanNoTitle: h.includes('当前计划已有唯一操作入口') && h.includes('title = \'\''),
  currentPlanAiPrimary: h.includes('wz-ai-primary') && h.includes("'手动继续升级'"),
  finalHistoryNoActions: h.includes('.wz-result-history .wz-result-actions') &&
    h.includes('.wz-result-history .wz-result-next'),
  historyReportButton: h.includes('wz-history-report') &&
    h.includes('data-wz="openFinalReport">查看报告'),
  currentPlanAiScope: h.includes('id="scopeCopyBtn"') && h.includes('+ aiScopeBlock') &&
    h.includes('wz-scope-picker'),
  modePicker: h.includes('id="modePick"') && h.includes('repairMode'),
  currentPlanCrossLineConfirm: h.includes('项跨大版本待确认'),
  planMetaDistinctUnits: h.includes('升级计划 ') && h.includes('当前问题 '),
  scanSecondaryWhenResult: h.includes('#scan.secondary') && h.includes('重新扫描：刷新问题结果'),
  staticAiAttempt: h.includes('ai: spotbugsCount') &&
    h.includes('其余逐条给 diff 再改') && h.includes('具体可执行条数以「下一步」与授权页为准'),
  finalResultPlanScoped: h.includes('f.planSkipped') && h.includes('f.planCrossLine') &&
    provider.includes('planSkipped') && provider.includes('planCrossLine') &&
    provider.includes("'plan.json'"),
  scopeTruthTotals: h.includes('scopeStats') && h.includes('scopeTotals') &&
    h.includes('scopeTruthText') && h.includes('需确认') && h.includes('只报告'),
  scopeTruthMenu: h.includes('wz-scope-detail') && h.includes('待授权') &&
    h.includes('可自动 '),
  scopeTruthGate: h.includes('当前范围没有可自动写入项') &&
    h.includes('密钥只能报告位置'),
  reportOnlyOverride: h.includes('copyReportOnly') && h.includes('尝试修复只报告项') &&
    provider.includes('copyReportOnlyPrompt') && provider.includes("case 'copyReportOnly'") &&
    provider.includes('先生成 diff'),
  finalReportComplete: finalize.includes('remaining?:') && finalize.includes('policyDenied') &&
    finalize.includes('crossLine') && finalize.includes('reportOnly') &&
    finalize.includes('## 剩余项') && finalize.includes('## 发布就绪度') &&
    finalize.includes('## 高风险变更与风险接受') && finalize.includes('授权覆盖'),
  finalResultNotDuplicated: !h.includes('本次 AI 修复已生成最终验收（') &&
    h.includes('最终验收的明细由下方结果卡展示'),
  planHistory: h.includes('wz-plan-history') && h.includes('计划历史') &&
    h.includes('wz-plan-history-more') && h.includes('activeRows'),
  planEligibleDenominator: h.includes("' 可执行'") && h.includes('eligibleCount'),
  planDiffCard: h.includes('function planDiffHtml') && h.includes('wz-diff-row') &&
    h.includes("b.code === 'pom-drift'") && h.includes("w.code === 'plan-stale'") &&
    h.includes('当前 pom 与计划的差异') && h.includes('工作区 pom 改动（无计划快照）') &&
    h.includes('data-msg="openPlanDiff"') && h.includes('查看全部'),
  planDiffFull: provider.includes("'qualityCenterPlanDiff'") &&
    provider.includes('createWebviewPanel') && provider.includes('renderPlanDiffReport') &&
    planReport.includes('计划要求的变更') && planReport.includes('计划基线') &&
    planReport.includes('未纳入计划的项') && planReport.includes('当前 pom 与计划目标'),
  planDiffClickBound: h.includes('el.querySelector(\'[data-msg="openPlanDiff"]\')') &&
    h.includes("type: 'openPlanDiff'") && h.includes('planDiffLinkEl.type = \'button\''),
  planFocusSibling: h.includes('function planStateCard') && h.includes('wz-plan-focus') &&
    h.includes("if (w.code === 'plan-stale') return;") &&
    h.indexOf('+ planFocus') > 0 &&
    h.indexOf('+ planFocus') < h.indexOf('+ overview', h.lastIndexOf('el.innerHTML =')),
  planDiffLineUnit: h.includes("' 行改动'") && !h.includes("' 处'"),
  planDiffContrast: h.includes('background: var(--vscode-textLink-foreground);') &&
    h.includes('color: var(--vscode-editor-background)') &&
    h.includes('font-weight: 600') && h.includes('min-height: 18px') &&
    h.includes('font-size: 10px') &&
    h.includes('border: 1px solid var(--vscode-textLink-foreground)') &&
    h.includes('.wz-gate-diff .wz-diff-head > span { opacity: .8; }') &&
    !h.includes('.wz-gate-diff .wz-diff-head { display: flex; align-items: baseline; justify-content: space-between; gap: 6px; opacity: .75;'),
  planSnapshots: planFile.includes("path.join(dir, 'pom.before.xml')") &&
    planFile.includes("path.join(dir, 'pom.after.xml')") &&
    planFile.includes('export function planMismatchPatch'),
  scanInputNote: h.includes('scanInputText') && h.includes('wz-scan-input') &&
    h.includes("state.scanInputNote"),
  honestIdle: h.includes('无工具调用（会话在线）') && h.includes('toolRunning') &&
    h.includes('sessionLive') && h.includes('run.needsContinue') && h.includes('terminalPhase') &&
    !h.includes('没有正在执行的任务'),
  skipLinesMerged: h.includes('路扫描（') && h.includes('可在工具栏齿轮的扫描设置里重新开启'),
  singleDecisionSurface: !h.includes('id="decisions"') && !h.includes('renderDecisions') &&
    h.includes('data-open-decisions') && provider.includes('acceptRisk') &&
    provider.includes('accepted-risks.json') && provider.includes('risk-audit.jsonl'),
  flowPipeline: h.includes('renderPipeline') && h.includes('id="pipeline"') &&
    h.includes('data-copy-flow') && h.includes('流程 · 当前') && h.includes('下一步：') &&
    provider.includes('copyFlowPrompt') && provider.includes('quality_next'),
  decisionBeforeHandoff: h.includes('去决策（') && h.includes('复制给 AI 继续') &&
    h.includes('data-ask-ai') && h.includes('让 AI 帮我列选项') &&
    provider.includes('askAiDecisions'),
  decisionEntryWired: h.includes("action('去决策（") && !h.includes("focus('去决策'") &&
    h.includes("focus.getAttribute('data-focus') === 'decisions'") &&
    h.includes('data-copy-decisions') && h.includes('risk.decision && risk.decision.confirmed') &&
    provider.includes('applyPanelDecisions') && provider.includes('收到打开决策页请求'),
  sidebarDecisionsCopyWired: (provider.match(/case 'copyAllDecisions'/g) || []).length >= 2 &&
    provider.includes('收到一次性复制决策请求'),
  decisionDeliveryAware: provider.includes('decisionClosesRisk') &&
    provider.includes('markDecisionsDelivered') && provider.includes("event: 'decisions-delivered'") &&
    provider.includes('remainingBlockers') && provider.includes('已在当前上下文处理过') &&
    decisionsPage.includes('decision?.confirmed && decision.delivered') &&
    !decisionsPage.includes('decision?.confirmed && !decision.delivered') &&
    decisionsPage.includes('已交付 AI 执行过，不再重复提交'),
  decidedNeverPending: h.includes('var decided = risk.decision && risk.decision.confirmed;') &&
    h.includes('var decided = r.decision && r.decision.confirmed;') &&
    !h.includes('risk.decision.confirmed && !risk.decision.delivered'),
  promptStaysContextual: provider.includes('请并入当前修复继续执行') &&
    provider.includes('已在当前上下文处理过') &&
    provider.includes('继续收尾（决策只是一部分') &&
    provider.includes('若 quality_next 仍提示计划') &&
    !provider.includes('第 0 步先调用 quality_upgrade_plan'),
  authorizationReachable: h.includes('data-authorize-all') && h.includes("type: 'authorizeStart'") &&
    h.includes('去授权') && provider.includes('describeAuthorization') &&
    provider.includes('auth: authInfo') &&
    provider.includes('authorization.json 缺失或已失效'),
  blockedMeansGateNotHung: h.includes("'⛔ 收尾未通过 · 等你决定'") &&
    h.includes('这是收尾门禁的结论') && !h.includes("'⛔ AI 已阻塞'"),
  decisionFullPage: h.includes('data-open-decisions') && provider.includes('showDecisionsPage') &&
    provider.includes('getDecisionsHtml') && decisionsPage.includes('getDecisionsHtml') &&
    decisionsPage.includes('可选方案') && decisionsPage.includes('data-decision-select'),
  decisionOptionSelectable: decisionsPage.includes('data-decision-select') &&
    decisionsPage.includes('选择方案即确认') && decisionsPage.includes('data-save-custom') &&
    !decisionsPage.includes('data-confirm-choice') &&
    decisionsPage.includes('value="OTHER"') && decisionsPage.includes('data-copy-all') &&
    decisionsPage.includes('copyAllDecisions') && decisionsPage.includes('risk-actions decision-row') &&
    decisionsPage.includes('data-other-box') && !decisionsPage.includes('AI 原样列出的全部选项') &&
    provider.includes('private confirmRiskDecision') && provider.includes('copyAllDecisions') &&
    provider.includes('keepsResidualRisk') && provider.includes('revokeRiskAcceptance') &&
    decisionsPage.includes('data-accept-residual') &&
    provider.includes('custom 文本是用户逐字原文') &&
    provider.includes('张风险卡未决策') &&
    provider.includes('risk-decisions.json') && provider.includes("event: 'decision-confirmed'") &&
    provider.includes('quality_next'),
  singleFlowDisplay: !h.includes('class="ai-steps"') && h.includes('id="pipeline"') &&
    h.includes('renderPipeline'),
  scanScopeHonest: agentApi.includes('本次扫描范围只包含') && agentApi.includes('skipDisabled') &&
    agentOps.includes('limitedTo:'),
  actorAwareBusy: h.includes('actorName') && h.includes("run.actor.kind === 'mcp'"),
  staleNoDuplicatePurpose: !h.includes('pom 在计划生成后被改过，当前计划已过期；重新生成计划只写计划文件'),
  staleRebasePrimary: h.includes("'rebasePlan', '更新计划', true") &&
    h.includes('按当前 pom 重算基线，保留原计划目标版本') &&
    h.includes("type: 'rebasePlan'") && provider.includes('rebasePlanOnly'),
  staleActionsCompact: h.includes('wz-stale-actions') &&
    h.includes('display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 4px;') &&
    h.includes('max-width: 338px') &&
    h.includes('.wz-stale-actions .wz-stale-action') &&
    h.includes('flex: none; width: 100%') &&
    h.includes('min-height: 18px') && h.includes('font-size: 10px') &&
    h.includes("'rebasePlan', '更新计划'") &&
    h.includes("'createPlan', '重新生成'") &&
    h.includes("'analyzePlan', 'AI 分析'") &&
    !h.includes("'更新计划（保目标）'") && !h.includes("'重新生成（重推导）'") &&
    h.includes('wz-stale-action') && h.includes('esc(title)') &&
    !h.includes('wz-stale-sub') &&
    !h.includes('升级计划：按当前 pom 重算基线并保留原目标版本'),
  staleAiHidden: h.includes('var planUnusable = planStale') &&
    h.includes('!hubMode && !planUnusable && hasData && scopeBar'),
  staleAiBlocked: !provider.includes('交给 AI 前升级计划') &&
    provider.includes('当前升级计划已过期，不能直接交给 AI 处理'),
  staleNoSuggestion: h.includes("w.suggestion && w.code !== 'plan-stale'") &&
    !nextAction.includes('会丢掉你之后的修改') &&
    planFile.includes('当前 pom 比计划新，计划已过期'),
  staleAiAnalysis: provider.includes('copyStalePlanAnalysis') &&
    provider.includes("rebasePlanId=' + check.planId") && provider.includes('绝不要 apply 旧计划'),
  releaseDetail: h.includes('逐项检查（') && h.includes('shortHash') &&
    h.includes('evidenceText') && h.includes('waiverStateRows'),
  releaseEditEntry: h.includes('data-wz="editReleaseWaiver"') && h.includes('编辑豁免') &&
    provider.includes("case 'previewReleaseWaiver'") && provider.includes("case 'saveReleaseWaiver'") &&
    extension.includes("'qualityCenter.openReleaseGate'"),
  releaseEditorForm: h.includes('id="wv-mask"') && h.includes('id="wv-check"') &&
    h.includes('id="wv-covers"') && h.includes('id="wv-diff"') &&
    h.includes("type: 'previewReleaseWaiver'") && h.includes("type: 'saveReleaseWaiver'") &&
    h.includes('wvPreviewKey') && h.includes('wvPostPreview') && h.includes('wvPostSave'),
  releaseEditorGuard: h.includes('wvEditIndex') && h.includes('确认写入') &&
    provider.includes('releaseWaiverInput') && provider.includes('deleteReleaseWaiver'),
  releaseLegacyHint: h.includes("schemaVersion === '1'") && h.includes('旧配置 v1'),
  releaseProviderEvidence: provider.includes('waiverStates') && provider.includes('raw.release.evidence') &&
    provider.includes("schemaVersion: raw.release.schemaVersion === '1'"),
  releaseConfigError: h.includes('生产准入 · 配置无效') && h.includes('fail-closed') &&
    h.includes('修复配置') && provider.includes('releaseConfigError') &&
    finalize.includes('releaseConfigError'),
  // 同一屏只报一次收尾结论：消息栏给阻断摘要，比对结果必须换成中性标题，不能再说「未收尾」
  finalizeReportedOnce: h.includes('var gateShown = false;') && h.includes('gateShown = true;') &&
    h.includes('收尾结论由下方状态卡承担') && h.includes('📊 本轮比对（仅供比对）') === false,
  // 状态相关的动作必须都同级可点：主操作、中性查看、授权各自一个按钮，不再藏成 10px 链接
  actionsAreButtonsSameRow: h.includes('button.quiet') && h.includes('button.authbtn') &&
    h.includes('<button class="quiet" data-open-decisions="1"') &&
    h.includes('<button class="authbtn" data-authorize-all="1"') &&
    h.includes('<button class="quiet" data-ask-ai="1"') &&
    !h.includes('<button class="linklike"') &&
    h.includes('act.join(\'\')') &&
    // 两列网格 + 主操作整行，避免长短不一的按钮把行拉乱
    h.includes('grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px;') &&
    h.includes('.pipeline-actions button.wide { grid-column: 1 / -1; }') &&
    h.includes('class="secondary wide"'),
  // 按钮文案不带编号和解释性括号：单独的 ② 会被读成“还有 2 项”
  copyDecisionLabelShort: h.includes('>复制决策给 AI</button>') &&
    !h.includes('② ') && !h.includes('计划过期时先重算') &&
    h.includes('>去授权</button>') && !h.includes('按规则族一次性授权</button>'),
  // 没有未交付决策时主操作换成「复制给 AI 继续」，不再让人复制一份空的决策
  copyDecisionNeedsDelta: h.includes('var undelivered') &&
    h.includes('r.decision && r.decision.confirmed && !r.decision.delivered') &&
    h.includes('} else if (hasRisks && undelivered) {') &&
    h.includes('决策都已交付过，把剩余阻断交给 AI 继续'),
  // 授权按钮必须有即时反应：先读盘上计划，只有没计划时才现算，并且带进度通知
  authorizeNoHeavyReplan: provider.includes('收到一次性授权请求') &&
    provider.includes('createPlanForAuthorization') &&
    provider.includes('planReused') &&
    authPage.includes('盘上已有，未重算') &&
    provider.includes('生成升级计划（读取仓库元数据，可能要几十秒）') &&
    provider.includes('授权流程失败'),
  // 授权必须在编辑器标签里逐项说明并给真实样本，不再用 QuickPick 只列族名
  authorizationPageDetailed: authPage.includes('getAuthorizationHtml') &&
    authPage.includes('真实命中样本') &&
    authPage.includes('data-family-card') &&
    authPage.includes('data-evidence') &&
    authPage.includes('只能人工') &&
    authPage.includes('可批量改') &&
    authPage.includes('先看样本再批量') &&
    !provider.includes('showQuickPick(\n          families.map') &&
    !provider.includes('title: \'一次性授权：规则族\'') &&
    provider.includes('showAuthorizationPage') &&
    provider.includes('authorizationApply') &&
    provider.includes('authorizationErrors') &&
    provider.includes('getAuthorizationHtml({') &&
    provider.includes('familyIdOfIssue'),
  authorizationPageSamples: authPage.includes('sample.file') && authPage.includes('sample.line') &&
    authPage.includes('sample.advice'),
  // 授权页必须能点开命中行、看到这一族摊开到哪（文件数/集中度/改动量），而不是只给一个数字
  authorizationPageLocClickable: authPage.includes('data-open-loc') &&
    authPage.includes('openAuthorizationLocation') &&
    provider.includes("case 'openAuthorizationLocation'") &&
    provider.includes('openAuthorizationLocation(') &&
    provider.includes('showTextDocument'),
  authorizationPageScopeVisible: authPage.includes('scopeBlock') &&
    authPage.includes('个文件') && authPage.includes('个目录') &&
    authPage.includes('最集中的 3 个文件占') && authPage.includes('行改动') &&
    authPage.includes('查看全部') && authPage.includes('data-hits'),
  authorizationPageScopeBuilt: fs.readFileSync(path.join(__dirname, '..', 'src', 'panel', 'authorizationFamilies.ts'), 'utf8')
    .includes('top3Share'),
  // 点示例不能把页面滚回顶部（不用空锚点 + 还原滚动位置），也不能每点一次就新切一组窗口
  authorizationPageKeepsScroll: authPage.includes('restoreY') && authPage.includes('window.scrollY') &&
    authPage.includes('role="link"') && !authPage.includes('class="loc" href="#"'),
  authorizationLocationReuseColumn: provider.includes('authorizationLocationColumn') &&
    provider.includes('?? vscode.ViewColumn.Beside') && provider.includes('showTextDocument(document'),
  // 每条问题都要写“真实问题 + 风险 + 等级”，不能再出现“复制给 AI 评估”这种没信息量的话
  issueTextHasRisk: zh.includes('risk?: string') && zh.includes('SPOTBUGS_CATEGORY_RISK') &&
    zh.includes('QCSEC_RISK') && zh.includes('AST_RISK') && zh.includes('localizeIssue') &&
    !zh.includes('字节码层识别为安全风险') && !zh.includes('把该条问题复制给 AI 评估'),
  authorizationSamplesShowRisk: authPage.includes('sample-risk') && authPage.includes('SEVERITY_TEXT') &&
    authPage.includes('原始扫描信息') && authPage.includes('sev-k'),
  issueDetailShowsRisk: h.includes('风险（') && h.includes('issue.risk'),
  issuesRelocalizedOnRead: fs.readFileSync(path.join(__dirname, '..', 'src', 'upgradePlanFile.ts'), 'utf8')
    .includes('localizeIssue(normalizeIssue(item))'),
  // “3131 项人工判断”这类总数必须能摊开：逐类条数 + 为什么 + 具体规则，且不能把已授权族重复算进人工。
  // 摊开的位置是编辑器页（去设置），侧栏只留标题，不再把 6 行构成塞进 340px。
  gateManualBreakdownShown: gates.includes('breakdown?:') &&
    gatePage.includes('bd-why') && gatePage.includes('bd-rules') &&
    h.includes('<span class="gate-bds">') === false,
  // 旧报告的 static-residual（重复计入可执行族的那条）必须从构成里剔除，否则 934 的明细加起来仍是 3131
  legacyResidualRowDropped: provider.includes("item.id !== 'static-residual'"),
  // 构成必须说人话：类别用规则族中文名、为什么用规则族里的原因、规则显示中文名而不是只有代码
  breakdownSpeaksHuman: provider.includes('RULE_FAMILY_TABLE.find') &&
    gatePage.includes('ruleDisplayName(rule.rule)') &&
    zh.includes("'文件上传未做校验'") && zh.includes('export function ruleDisplayName'),
  gateTitlePlain: gates.includes('允许遗留') && gates.includes('有条件通过') &&
    gates.includes('允许带着这些已知问题发布'),
  // 授权只能有四种真实状态：从没签发 / 已用完 / 已过期 / 已失效；不许把“用完了”说成“还没生成”
  authAskTellsTruth: gates.includes('上一份已用完') && gates.includes('上一份已过期') &&
    gates.includes("status === 'missing'") && !gates.includes("title: '一次性授权：authorization.json 还没生成'"),
  // “选过了”和“交给 AI 了”必须在侧栏能分开，且 AI 之后跑过的轮次要写出来，不再催复制
  gateDeliveryVisible: h.includes('gateDelivered') && h.includes('AI 之后跑过一轮') &&
    h.includes('再复制一次答复') && h.includes('还没交给 AI'),
  // AI 的提示词也不能把“上一份用完了”说成“未配置/已存在但失效（consumed）”这种机器话
  agentPromptPlainAuth: agentPromptSrc.includes('上一份一次性授权') && agentPromptSrc.includes('只对一轮有效') &&
    !agentPromptSrc.includes('已存在但失效（${loaded.status'),
  // 复制给 AI 的正文必须带授权范围、按序执行，不能只丢 `secrets = defer` 这种内部 id
  flowPromptSpeaksHuman: flowPromptSrc.includes('授权范围（决定你能批量改什么）') &&
    flowPromptSrc.includes('请按这个顺序做') && flowPromptSrc.includes('quality_next') &&
    flowPromptSrc.includes('可以按规则族批量处理') &&
    flowPromptSrc.includes('allowDependencyManagement') && flowPromptSrc.includes('有条件通过') &&
    provider.includes('buildFlowPrompt') && !provider.includes('`- ${askId} = ${item.optionId'),
  manualBreakdownNoDoubleCount: fs.readFileSync(path.join(__dirname, '..', 'src', 'finalize.ts'), 'utf8')
    .includes('reportOnlyTotal - familyCoveredTotal - backlogCount') &&
    fs.readFileSync(path.join(__dirname, '..', 'src', 'finalize.ts'), 'utf8').includes('manualBreakdown,'),
  authorizationBacklogVisible: fs.readFileSync(path.join(__dirname, '..', 'src', 'panel', 'authorizationFamilies.ts'), 'utf8')
    .includes('规则表之外的') &&
    fs.readFileSync(path.join(__dirname, '..', 'src', 'ruleFamilies.ts'), 'utf8').includes('ruleCounts'),
  authorizationLongRuleListCollapsed: authPage.includes('rules-more') && authPage.includes('另有'),
  manualGateShowsComposition: gates.includes('breakdown') && gates.includes('manual?.note') &&
    provider.includes('residualDuplicated') && provider.includes('familyExecutable'),
  // 一处结论、一处动作：同一件事不能在状态卡、消息栏、结果卡各说一遍，还各说一套数
  singleVerdictSurface: h.includes('收尾结论与你要决定的事项，统一在上方') &&
    h.includes('消息栏只留运行态与环境问题'),
  overviewUsesFinalTotal: h.includes('((f && f.currentTotal) || issueTotal)'),
  noDuplicateAuthActions: h.includes('dupBtnKeys') && h.includes("'openPolicy', 'authorizeStart'") &&
    h.includes('授权入口在「下一步」里'),
  manualCountNormalizedOnce: provider.includes('fixLegacyManual') &&
    provider.includes('const manualCorrected = residualDuplicated') &&
    fs.readFileSync(path.join(__dirname, '..', 'src', 'panel', 'html.ts'), 'utf8').includes('manualBreakdown?:'),
  scopeBarDefersToLedger: h.includes('具体可执行条数以「下一步」与授权页为准'),
  // 长路径与长类名必须能断行，底部按钮不能被说明文字挤变形
  authorizationPageNoOverflow: authPage.includes('overflow-wrap: anywhere') &&
    authPage.includes('word-break: break-all') &&
    authPage.includes('white-space: nowrap; flex: 0 0 auto; min-width: 64px;') &&
    authPage.includes('overflow: hidden') && authPage.includes('shortPath'),
  // 决策页在没有待提交决策时不再显示 0/0
  decisionsPageEmptyState: decisionsPage.includes('没有待提交的新决策') &&
    decisionsPage.includes('footSummary') && decisionsPage.includes('footActions'),
  // 授权页提交后按选择写入，而不是重新弹窗确认
  authorizationAppliedFromPage: provider.includes('applyAuthorizationFromPage') &&
    provider.includes('const dmPackages = payload.includeDm ? dmSkipped : [];') &&
    provider.includes('payload.terminalPolicy === \'stop-at-gates\''),
  // 侧栏“下一步”必须是可回答的问题：插件侧算 ask + 选项，面板渲染成可点选项与备注框，答完能复制
  pipelineListsEveryHumanGate: gates.includes("id: 'secrets'") &&
    gates.includes("id: 'build-gate'") && gates.includes("id: 'auth'") &&
    gates.includes("id: 'plan-stale'") && gates.includes('buildGateAsks') &&
    provider.includes('computeGateAsks') && provider.includes('gateAsks') &&
    provider.includes('gateAnswers') && provider.includes('writeGateAnswer') &&
    h.includes('data-gate-ask') && h.includes('data-gate-opt') && h.includes('data-gate-note') &&
    h.includes('data-copy-gate') && h.includes('gate-opt'),
  // 「发布策略」这类带选项的问题必须和授权/决策一样走编辑器页：侧栏只留入口，选完在页里一次确认
  // 一个窗口只有一条操作栏：门禁未答完时，wizard 的「AI 处理」栏必须让位，不能同屏两套按钮
  gateAnswersInEditorTab: h.includes('data-open-gate="1"') && h.includes('去设置 · ') &&
    h.includes('点选项即作答') === false &&
    h.includes('(gatePending ? \'\' : primaryRow + aiScopeBlock + secondaryRow)') &&
    h.includes('pipeline-actions') &&
    gatePage.includes('gatePageSave') && gatePage.includes('保存这些选择') &&
    gatePage.includes('保存并复制给 AI') && gatePage.includes('data-ask-card') &&
    provider.includes('showGatePage') && provider.includes('renderGatePage') &&
    h.includes("type: 'openGate'") && provider.includes("case 'openGate'") &&
    provider.includes('gatePageSave') &&
    provider.includes('writeGateAnswer(root, askId'),
  // 「去设置」是常驻入口：决策全答完后那里仍有已决定保留（可撤销）、待授权范围、已接受风险，
  // 入口不能因为“没有待定项”就消失，否则用户再也进不去那一页
  gateEntryAlwaysPresent: h.includes('var gateEntryAdded') && h.includes('if (!gateEntryAdded)') &&
    h.includes('>去设置</button>') &&
    gatePage.includes('这里只有已定案内容') && gatePage.includes('已定案的内容'),
  // 面板渲染失败不能留白：兜底页把原始错误画出来，并写输出日志（以前整块空白、日志里啥也没有）
  panelErrorFallback: provider.includes('getPanelErrorHtml') &&
    provider.includes('面板渲染失败') && provider.includes('面板数据刷新失败') &&
    provider.includes('private pushNow(') &&
    fs.readFileSync(path.join(__dirname, '..', 'src', 'panel', 'html.ts'), 'utf8').includes('这一页是兜底页'),
  // 面板自检：HTML 里烤版本号，扩展对不上就在页面顶上直说；脚本异常要露出来，不能整页静默
  panelSelfCheck: h.includes('data-qc-version="') && h.includes('qc-health') && h.includes("type: 'panelReady'") &&
    h.includes("type: 'panelError'") && h.includes('window.onerror') && h.includes('unhandledrejection') &&
    h.includes('let vscode;') && provider.includes('stalePanelWarned') &&
    provider.includes('面板脚本已就绪') && provider.includes('extensionVersion'),
  // 打开编辑器页必须落在第一编辑组并真的浮到前面（Active+保留焦点会看着像“点了没反应”）
  editorPageOpensVisible: (provider.match(/vscode\.ViewColumn\.One,\s*false\)/g) || []).length >= 3 &&
    !provider.includes('this.gatePanel.reveal(vscode.ViewColumn.Active') &&
    provider.includes('「需要你决定」页已显示') && provider.includes('打开「需要你决定」页失败') &&
    provider.includes('openGatePageFromCommand') && extension.includes("'qualityCenter.openGatePage'"),
  // 没有“只有人能定”的项时必须回落到一句普通下一步，不能留一片空白
  pipelineGatesFallback: h.includes('if (!gateAsks.length)') && h.includes('esc(nextText)'),
  // 作答要真的落盘、真的能被复制出去，AI 提示词也要指向同一份答案文件
  gateAnswerWired: h.includes("type: 'gateAnswer'") && provider.includes('saveGateAnswer') &&
    provider.includes('writeGateAnswer') && provider.includes('copyGateAnswers') &&
    gates.includes('writeGateAnswer') && gates.includes('pruneAnswers'),
  gateAnswersReachAi: provider.includes('gate-answers.json') &&
    agentPromptSrc.includes('gate-answers.json') && gates.includes('buildGatePrompt'),
  // 选项必须等宽左对齐：flex 子项要 flex:1，网格要固定单列，否则每条问题跟着自己最长文案变形
  gateOptionsAligned: h.includes('grid-template-columns: minmax(0, 1fr)') &&
    h.includes('flex: 1 1 auto; width: 100%') && h.includes('gate-dot') && h.includes('gate-opt-text'),
  // 每个问题的备注框给各自的例子，别统一写“变量名/先修哪个类”
  gateNotePlaceholders: gates.includes('notePlaceholder') && gates.includes('QC_DB_PASSWORD'),
  // 「只写了备注」不是作答：面板与复制正文都不能把它算成已定案（nfdh 构建门禁就是这样卡住的）
  gateNoteOnlyNotDecided: h.includes('function askDecided(ask)') &&
    h.includes('return !!(answer.optionId && String(answer.optionId).trim());') &&
    h.includes('gate-noteonly') &&
    gates.includes('只写了备注、做法还没定') &&
    gatePage.includes('只写了备注、做法还没选'),
  // 答过的问题要收成「已定案」：不占待答数字、写清哪天定的、能重选；且答案跨轮次保留
  gateDecidedCollapsed: h.includes('gate-done-list') && h.includes('项已定案') && h.includes('不再问你') && h.includes('gate-redo'),
  gateDecidedKeepsAnswer: gates.includes("if (!ask || ask.options.length === 0)") && gates.includes('alive[id] = answer;') && agentPromptSrc.includes('项目级长期决定'),
  // 面板内联脚本不能出现依赖反斜杠的正则（TS 模板字符串会吞掉 backslash）
  panelRegexNoBackslash: !/match\(\/\\[a-z]/.test(h) && !/[^\\]\\d\+/.test(h),
  // 每秒定时重绘不能重建节点：否则鼠标停在按钮上，title 提示会被反复打断，看着像一直闪
  pipelineSkipsRedundantRender: h.includes('markup !== pipelineMarkup') && h.includes('var pipelineMarkup'),
  msgBarSkipsRedundantRender: h.includes('msgMarkup !== lastMsgMarkup')
};
console.log(checks);
if (Object.values(checks).some((value) => !value)) {
  process.exit(1);
}


