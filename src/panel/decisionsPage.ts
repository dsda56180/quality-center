import type { Snapshot } from './html';

/**
 * 决策页：在主面板旁边开一个编辑器标签，把阻断、风险卡的完整字段（改动/证据/影响/失败表现/
 * 选项/推荐/回滚/验证）一次摊开，避免 340px 侧栏把内容截断。
 */
export interface DecisionsPageInput {
  project: string;
  nonce: string;
  cspSource: string;
  signer: string;
  run?: {
    runId?: string;
    phase?: string;
    status?: string;
    lastTool?: string;
  };
  final?: Snapshot['final'];
  /** 用户已经确认的决策（来自 risk-decisions.json） */
  decisions?: Record<
    string,
    {
      option?: string;
      text?: string;
      at?: string;
      custom?: boolean;
      confirmed?: boolean;
      /** 已经复制给 AI 执行过：不再计入待决策、不重复提交 */
      delivered?: boolean;
    }
  >;
  /** 升级计划与当前 pom 不一致时的提示；提交时 AI 会先重算基线 */
  plan?: { state?: string; planId?: string };
  next?: {
    action?: string;
    why?: string;
    blockers?: string[];
  };
}

function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function list(items: unknown): string {
  if (!Array.isArray(items) || !items.length) {
    return '';
  }
  return `<ul>${items
    .map((item) => `<li>${esc(item)}</li>`)
    .join('')}</ul>`;
}

function field(label: string, value: unknown): string {
  const text = String(value ?? '').trim();
  if (!text) {
    return '';
  }
  return `<div class="field"><div class="label">${esc(label)}</div><div class="value">${esc(text)}</div></div>`;
}

function listField(label: string, items: unknown): string {
  const html = list(items);
  if (!html) {
    return '';
  }
  return `<div class="field"><div class="label">${esc(label)}</div><div class="value">${html}</div></div>`;
}

type RiskCard = NonNullable<NonNullable<Snapshot['final']>['risks']>[number];

function optionLetter(text: string, index: number): string {
  const match = /^([A-Z])[.、:：]/.exec(text.trim());
  return match ? match[1] : String.fromCharCode(65 + index);
}

function riskCard(
  risk: RiskCard,
  signer: string,
  decision?: {
    option?: string;
    text?: string;
    at?: string;
    custom?: boolean;
    confirmed?: boolean;
    delivered?: boolean;
  }
): string {
  const acceptance = risk.acceptance ?? {};
  const accepted = acceptance.status === 'accepted';
  const pendingState = decision?.confirmed ? 'ok' : 'pending';
  const stateText = accepted ? '已接受' : decision?.confirmed ? '已确认决策' : '待决策';
  const chosen = decision?.option
    ? `<div class="chosen">已确认决策 <strong>${decision.custom ? '其他' : `方案 ${esc(decision.option)}`}</strong>：${esc(
        decision.text ?? ''
      )}${decision.at ? `（${esc(decision.at.slice(0, 19).replace('T', ' '))}）` : ''}</div>`
    : '';
  const head = `<div class="risk-head">
    <span class="badge ${esc(risk.level)}">${esc(risk.level)}</span>
    <span class="risk-id">${esc(risk.riskId)}</span>
    <span class="risk-title">${esc(risk.title)}</span>
    <span class="state ${accepted ? 'ok' : pendingState}">${stateText}</span>
  </div>`;
  const acceptedLine = accepted
    ? `<div class="accept-line">已接受残风险 · 接受人 ${esc(acceptance.acceptedBy ?? signer)} · 到期 ${esc(
        acceptance.expiresAt ?? '未记录'
      )} · 缓解：${esc(acceptance.mitigation ?? '未记录')}</div>`
    : '';
  const options = risk.options ?? [];
  const selectedValue = decision?.confirmed
    ? decision.custom
      ? 'OTHER'
      : decision.option ?? ''
    : '';
  const customOn = selectedValue === 'OTHER';
  const optionHtml = `<div class="field"><div class="label">可选方案</div>
    <div class="value">${list(options) || '<span class="muted">这张卡没有预置选项，可直接在下方选「其他」并填写。</span>'}</div></div>`;
  return `<section class="risk${accepted ? ' accepted' : ''}" data-risk="${esc(risk.riskId)}">${head}
    ${acceptedLine}
    ${field('改动', risk.change)}
    ${field('影响', risk.impact)}
    ${field('失败表现', risk.failureMode)}
    ${listField('证据', risk.evidence)}
    ${optionHtml}
    ${field('推荐', risk.recommended)}
    ${field('回滚', risk.rollback)}
    ${listField('验证', risk.verification)}
    ${chosen}
    <div class="risk-actions decision-row">
      <select class="decision-select" data-decision-select="${esc(risk.riskId)}">
        <option value="" disabled${selectedValue ? '' : ' selected'}>选择方案即确认…</option>
        ${options
          .map((item, index) => {
            const letter = optionLetter(item, index);
            return `<option value="${esc(letter)}" data-option-text="${esc(item)}"${
              selectedValue === letter ? ' selected' : ''
            }>${esc(item)}</option>`;
          })
          .join('')}
        <option value="OTHER" data-option-text="其他（我自己写）"${customOn ? ' selected' : ''}>其他（我自己写）</option>
      </select>
      <button class="secondary" data-ask="1">让 AI 评估这张卡</button>
    </div>
    <div class="other-box" data-other-box="${esc(risk.riskId)}"${customOn ? '' : ' hidden'}>
      <textarea class="other-input" data-other-input="${esc(risk.riskId)}" rows="2" placeholder="写清你的方案、前提和验收标准；原文会原样提交给 AI"${
        customOn ? '' : ' disabled'
      }>${esc(customOn ? decision?.text ?? '' : '')}</textarea>
      <label class="residual-opt" data-residual-wrap="${esc(risk.riskId)}"${customOn ? '' : ' hidden'}>
        <input type="checkbox" data-accept-residual="${esc(risk.riskId)}"${customOn && accepted ? ' checked' : ''}>
        <span>这个方案会保留残风险，保存时一并登记接受（默认 180 天后复查）</span>
      </label>
      <button class="primary" data-save-custom="${esc(risk.riskId)}">保存自定义决策</button>
    </div>
  </section>`;
}

export function getDecisionsHtml(input: DecisionsPageInput): string {
  const final = input.final;
  const risks = final?.risks ?? [];
  // 只展示“现在还需要你拍板”的卡：已接受的、已复制给 AI 执行过的都不再重复出现
  const open = risks.filter((risk) => {
    if (risk.acceptance?.status === 'accepted') {
      return false;
    }
    const decision = input.decisions?.[risk.riskId];
    // 已确认且已交付执行的卡才隐藏；已确认但还没复制给 AI 的仍然是“待提交”
    return !(decision?.confirmed && decision.delivered);
  });
  const settled = risks.length - open.length;
  const blockers = final?.readiness?.blockers ?? input.next?.blockers ?? [];
  const conditions = final?.readiness?.conditions ?? [];
  const nextActions = final?.readiness?.nextActions ?? [];
  const phase = input.run?.phase ?? (final ? 'finalize' : '未开始');
  const status = input.run?.status ?? (final ? 'done' : 'idle');
  const cards = open
    .map((risk) => riskCard(risk, input.signer, input.decisions?.[risk.riskId]))
    .join('');
  const unresolved = open.filter(
    (risk) => risk.acceptance?.status !== 'accepted' && !input.decisions?.[risk.riskId]?.confirmed
  );
  const confirmedCount = open.length - unresolved.length;
  const allDecided = open.length > 0 && unresolved.length === 0;
  const copyAllLabel = open.length
    ? `一次性复制新决策给 AI（已确认 ${confirmedCount}/${open.length}）`
    : '没有新的决策要复制';
  const settledLine = settled
    ? `另有 <strong>${settled}</strong> 张已接受或已交付 AI 执行过，不再重复提交。`
    : '';
  const openLabel = unresolved.length ? '待你处理' : '待提交';
  // 一张待决策都没有时不要再说“已确认 0/0、还差 0 张”：那不是信息，只是噪音
  const footSummary = open.length
    ? `已确认 <strong>${confirmedCount}/${open.length}</strong> 张新决策${
        allDecided ? '，可以一次性交给 AI。' : `；还差 ${unresolved.length} 张：${unresolved
          .map((risk) => esc(risk.riskId))
          .join('、')}`
      }${settledLine ? ` ${settledLine}` : ''}`
    : `没有待提交的新决策${settled ? `；${settled} 张已接受或已交付 AI 执行过` : ''}。`;
  const footActions = open.length
    ? `<button class="primary" data-copy-all="1">${copyAllLabel}</button>
      <button class="secondary" data-copy-flow="1">只复制流程状态</button>
      <button class="secondary" data-ask="1">让 AI 列方案</button>`
    : `<button class="primary" data-copy-flow="1">复制给 AI 继续</button>
      <button class="secondary" data-ask="1">让 AI 列方案</button>`;
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${input.cspSource} 'unsafe-inline'; script-src 'nonce-${input.nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>质量中心 · 待决策</title>
<style>
  body { font-family: var(--vscode-font-family); color: var(--vscode-foreground); background: var(--vscode-editor-background);
    margin: 0; padding: 20px 28px 40px; font-size: 13px; line-height: 1.6; overflow-x: hidden; }
  .wrap { max-width: 1060px; margin: 0 auto; min-width: 0; }
  /* 证据里常带长路径/长类名：必须能断行，否则会把卡片顶出边框 */
  .block, .risk, .plan-warn, p, li, .card-why { overflow-wrap: anywhere; word-break: break-word; min-width: 0; }
  code { overflow-wrap: anywhere; word-break: break-all; }
  h1 { font-size: 18px; font-weight: 600; margin: 0 0 4px; }
  .meta { color: var(--vscode-descriptionForeground); font-size: 12px; margin-bottom: 14px; }
  .bar { display: flex; flex-wrap: wrap; gap: 8px; margin: 12px 0 18px; }
  .plan-warn { margin: -6px 0 16px; padding: 8px 10px; border-left: 3px solid var(--vscode-editorWarning-foreground, #cca700);
    background: var(--vscode-inputValidation-warningBackground, rgba(204, 167, 0, .1)); font-size: 12px; }
  button { font-size: 12px; padding: 4px 10px; border: none; border-radius: 2px; cursor: pointer;
    background: var(--vscode-button-background); color: var(--vscode-button-foreground);
    white-space: nowrap; flex: 0 0 auto; }
  button:hover { background: var(--vscode-button-hoverBackground); }
  button.secondary { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); }
  button.secondary:hover { background: var(--vscode-button-secondaryHoverBackground); }
  .block { border: 1px solid var(--vscode-panel-border); border-radius: 6px; padding: 12px 14px; margin-bottom: 16px;
    background: var(--vscode-textBlockQuote-background, rgba(128,128,128,.06)); }
  .block h2 { font-size: 14px; margin: 0 0 8px; }
  .block ol, .block ul { margin: 4px 0 0 18px; }
  .risk { border: 1px solid var(--vscode-panel-border); border-radius: 6px; padding: 12px 14px; margin-bottom: 14px; }
  .risk.accepted { opacity: .75; }
  .risk-head { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: 8px; }
  .badge { font-weight: 700; font-size: 11px; padding: 1px 6px; border-radius: 3px; background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); }
  .badge.P0, .badge.P1 { background: var(--vscode-errorForeground, #d9534f); color: #fff; }
  .risk-id { font-family: var(--vscode-editor-font-family); font-size: 12px; opacity: .85; }
  .risk-title { font-weight: 600; flex: 1 1 320px; }
  .state { font-size: 11px; }
  .state.pending { color: var(--vscode-errorForeground, #f48771); }
  .state.ok { color: var(--vscode-testing-iconPassed, #73c991); }
  .field { margin: 6px 0; }
  .field .label { font-size: 11px; color: var(--vscode-descriptionForeground); text-transform: none; }
  .field .value { white-space: pre-wrap; word-break: break-word; }
  .risk-actions { display: flex; gap: 8px; margin-top: 10px; flex-wrap: wrap; align-items: center; }
  .decision-row .decision-select { flex: 1 1 260px; width: auto; min-width: 220px; margin-top: 0; }
  .decision-row button { flex: 0 0 auto; }
  .other-box { margin-top: 8px; }
  .other-box[hidden] { display: none; }
  .muted { color: var(--vscode-descriptionForeground); }
  .accept-line { color: var(--vscode-descriptionForeground); font-size: 12px; margin-bottom: 6px; }
  .decision-select { width: 100%; box-sizing: border-box; margin-top: 2px; padding: 5px 8px; font-family: var(--vscode-font-family);
    font-size: 12px; color: var(--vscode-dropdown-foreground, var(--vscode-foreground));
    background: var(--vscode-dropdown-background, var(--vscode-input-background));
    border: 1px solid var(--vscode-dropdown-border, var(--vscode-input-border, transparent)); border-radius: 2px; }
  .residual-opt { display: flex; gap: 6px; align-items: flex-start; margin-top: 6px; font-size: 12px; cursor: pointer; }
  .residual-opt[hidden] { display: none; }
  .residual-opt input { margin-top: 2px; }
  .chosen { margin-top: 6px; font-size: 12px; color: var(--vscode-testing-iconPassed, #73c991); }
  .other-input { width: 100%; box-sizing: border-box; margin-top: 6px; padding: 6px 8px; font-family: var(--vscode-font-family);
    font-size: 12px; color: var(--vscode-input-foreground); background: var(--vscode-input-background);
    border: 1px solid var(--vscode-input-border, transparent); border-radius: 2px; resize: vertical; }
  .other-input:disabled { opacity: 0.45; }
  .empty { color: var(--vscode-descriptionForeground); padding: 16px 0; }
  .foot { margin-top: 24px; display: flex; flex-direction: column; gap: 8px;
    border-top: 1px solid var(--vscode-panel-border); padding-top: 14px; }
  .summary { font-size: 12px; color: var(--vscode-descriptionForeground); }
  .summary strong { color: var(--vscode-foreground); }
  .foot-actions { display: flex; flex-wrap: wrap; gap: 8px; }
  button:disabled { opacity: 0.45; cursor: not-allowed; }
</style>
</head>
<body>
<div class="wrap">
  <h1>质量中心 · 待决策</h1>
  <div class="meta">项目 ${esc(input.project)} · 阶段 ${esc(phase)} / ${esc(status)}${
    input.run?.runId ? ` · ${esc(input.run.runId)}` : ''
  } · 签字人 ${esc(input.signer)}</div>
  <div class="bar">
    <button class="secondary" data-refresh="1">刷新</button>
    <button class="secondary" data-ask="1">让 AI 列出方案与推荐（不会替你放行）</button>
    <button class="secondary" data-close="1">关闭</button>
  </div>
  ${
    input.plan
      ? `<div class="plan-warn">升级计划 ${esc(input.plan.planId ?? '')} 与当前 pom 不一致（${esc(
          input.plan.state ?? 'stale'
        )}）：一次性复制时，AI 会先按当前 pom 重算基线，再执行下面的决策。</div>`
      : ''
  }

  <div class="block">
    <h2>收尾阻断（${blockers.length}）</h2>
    ${blockers.length ? `<ol>${blockers.map((item) => `<li>${esc(item)}</li>`).join('')}</ol>` : '<div class="empty">没有阻断。</div>'}
    ${
      conditions.length
        ? `<div class="field"><div class="label">仍需满足的条件（${conditions.length}）</div><div class="value">${conditions
            .slice(0, 20)
            .map((item) => `· ${esc(item)}`)
            .join('<br>')}</div></div>`
        : ''
    }
    ${
      nextActions.length
        ? `<div class="field"><div class="label">下一步建议（${nextActions.length}）</div><div class="value">${nextActions
            .slice(0, 10)
            .map((item) => `· ${esc(item)}`)
            .join('<br>')}</div></div>`
        : ''
    }
  </div>

  <div class="block">
    <h2>风险卡（${openLabel} ${open.length} 张${settled ? `，另有 ${settled} 张已处理` : ''}）</h2>
    ${open.length ? '' : '<div class="empty">没有新的风险卡需要决策。</div>'}
    ${cards}
  </div>

  <div class="foot">
    <div class="summary">${footSummary}</div>
    <div class="foot-actions">
      ${footActions}
    </div>
  </div>
</div>
<script nonce="${input.nonce}">
  const vscode = acquireVsCodeApi();
  document.addEventListener('click', (event) => {
    const target = event.target;
    if (!target || !target.getAttribute) return;
    if (target.getAttribute('data-close')) { vscode.postMessage({ type: 'closeDecisions' }); return; }
    if (target.getAttribute('data-refresh')) { vscode.postMessage({ type: 'refreshDecisions' }); return; }
    if (target.getAttribute('data-copy-all')) { vscode.postMessage({ type: 'copyAllDecisions' }); return; }
    if (target.getAttribute('data-copy-flow')) { vscode.postMessage({ type: 'copyFlowPrompt' }); return; }
    if (target.getAttribute('data-ask')) { vscode.postMessage({ type: 'askAiDecisions' }); return; }
    const choiceId = target.getAttribute('data-save-custom');
    if (choiceId) {
      const select = document.querySelector('[data-decision-select="' + choiceId + '"]');
      const other = document.querySelector('[data-other-input="' + choiceId + '"]');
      const customText = other ? other.value.trim() : '';
      if (!customText) {
        alert('请把你要的方案写进输入框，不能为空。');
        if (other) other.focus();
        return;
      }
      const residual = document.querySelector('[data-accept-residual="' + choiceId + '"]');
      vscode.postMessage({
        type: 'confirmRiskDecision',
        riskId: choiceId,
        option: select && select.value !== 'OTHER' ? select.value : 'OTHER',
        text: customText,
        custom: true,
        acceptResidual: residual ? residual.checked : false
      });
      return;
    }
  });
  document.addEventListener('change', (event) => {
    const target = event.target;
    if (!target || !target.getAttribute) return;
    const riskId = target.getAttribute('data-decision-select');
    if (!riskId) return;
    const box = document.querySelector('[data-other-input="' + riskId + '"]');
    const custom = target.value === 'OTHER';
    const wrap = document.querySelector('[data-other-box="' + riskId + '"]');
    if (wrap) wrap.hidden = !custom;
    if (box) {
      box.disabled = !custom;
    }
    if (custom) {
      if (box) box.focus();
      return;
    }
    if (!target.value) {
      return;
    }
    const residual = document.querySelector('[data-accept-residual="' + riskId + '"]');
    if (residual) residual.checked = false;
    const option = target.options[target.selectedIndex];
    vscode.postMessage({
      type: 'confirmRiskDecision',
      riskId,
      option: target.value,
      text: option ? option.getAttribute('data-option-text') || option.textContent : '',
      custom: false,
      acceptResidual: false
    });
  });
</script>
</body>
</html>`;
}
