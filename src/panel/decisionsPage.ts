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
    { option?: string; text?: string; at?: string; custom?: boolean; confirmed?: boolean }
  >;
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

function defaultOptionIndex(risk: RiskCard): number {
  const options = risk.options ?? [];
  const recommended = String(risk.recommended ?? '').trim();
  if (!options.length) {
    return -1;
  }
  if (recommended) {
    const found = options.findIndex(
      (item) => item.trim() === recommended || item.trim().startsWith(`${recommended}.`) || item.trim().startsWith(`${recommended}、`)
    );
    if (found >= 0) {
      return found;
    }
  }
  return 0;
}

function riskCard(
  risk: RiskCard,
  signer: string,
  decision?: { option?: string; text?: string; at?: string; custom?: boolean; confirmed?: boolean }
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
  const pick = defaultOptionIndex(risk);
  const defaultLetter = pick >= 0 && options[pick] ? optionLetter(options[pick], pick) : 'OTHER';
  const selectedValue = decision?.confirmed
    ? decision.custom
      ? 'OTHER'
      : decision.option ?? defaultLetter
    : defaultLetter;
  const customOn = selectedValue === 'OTHER';
  const optionHtml = `<div class="field"><div class="label">可选方案（AI 原样列出的全部选项）</div>
    <div class="value">${list(options) || '<span class="muted">这张卡没有预置选项，可直接在下方选「其他」并填写。</span>'}</div>
    <div class="decision-hint">在下方「确认此决策」旁的下拉框里选一条：A/B/C 按语义判断（保留 / 接受差异会同时登记残风险，回退 / 修复只记录决策）；选「其他」时不推断，原文原样提交，是否接受由勾选决定。</div></div>`;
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
      <button class="primary" data-confirm-choice="${esc(risk.riskId)}">${decision?.confirmed ? '更新此决策' : '确认此决策'}</button>
      <button class="secondary" data-ask="1">让 AI 评估这张卡</button>
    </div>
    <div class="other-box" data-other-box="${esc(risk.riskId)}"${customOn ? '' : ' hidden'}>
      <textarea class="other-input" data-other-input="${esc(risk.riskId)}" rows="2" placeholder="选「其他」时在这里写清你的方案、前提和验收标准；原文会原样提交给 AI，例如：不回退 Boot，只把 springfox 换掉并保留 swagger 路径…"${
        customOn ? '' : ' disabled'
      }>${esc(customOn ? decision?.text ?? '' : '')}</textarea>
      <label class="residual-opt" data-residual-wrap="${esc(risk.riskId)}"${customOn ? '' : ' hidden'}>
        <input type="checkbox" data-accept-residual="${esc(risk.riskId)}"${customOn && accepted ? ' checked' : ''}>
        <span>这个方案会保留残风险，确认时一并登记接受（默认 180 天后复查）</span>
      </label>
    </div>
  </section>`;
}

export function getDecisionsHtml(input: DecisionsPageInput): string {
  const final = input.final;
  const risks = final?.risks ?? [];
  const pending = risks.filter((risk) => risk.acceptance?.status !== 'accepted');
  const blockers = final?.readiness?.blockers ?? input.next?.blockers ?? [];
  const conditions = final?.readiness?.conditions ?? [];
  const nextActions = final?.readiness?.nextActions ?? [];
  const phase = input.run?.phase ?? (final ? 'finalize' : '未开始');
  const status = input.run?.status ?? (final ? 'done' : 'idle');
  const cards = risks
    .map((risk) => riskCard(risk, input.signer, input.decisions?.[risk.riskId]))
    .join('');
  const unresolved = risks.filter(
    (risk) => risk.acceptance?.status !== 'accepted' && !input.decisions?.[risk.riskId]?.confirmed
  );
  const confirmedCount = risks.length - unresolved.length;
  const allDecided = risks.length > 0 && unresolved.length === 0;
  const copyAllLabel = `一次性复制全部决策给 AI（已确认 ${confirmedCount}/${risks.length}）`;
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${input.cspSource} 'unsafe-inline'; script-src 'nonce-${input.nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>质量中心 · 待决策</title>
<style>
  body { font-family: var(--vscode-font-family); color: var(--vscode-foreground); background: var(--vscode-editor-background);
    margin: 0; padding: 20px 28px 40px; font-size: 13px; line-height: 1.6; }
  .wrap { max-width: 1060px; margin: 0 auto; }
  h1 { font-size: 18px; font-weight: 600; margin: 0 0 4px; }
  .meta { color: var(--vscode-descriptionForeground); font-size: 12px; margin-bottom: 14px; }
  .bar { display: flex; flex-wrap: wrap; gap: 8px; margin: 12px 0 18px; }
  button { font-size: 12px; padding: 4px 10px; border: none; border-radius: 2px; cursor: pointer;
    background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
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
  .confirm { margin-top: 10px; padding: 10px; border: 1px dashed var(--vscode-panel-border); border-radius: 4px; display: flex; flex-wrap: wrap; gap: 8px; align-items: flex-end; }
  .confirm[hidden] { display: none; }
  .confirm-line { flex: 1 1 100%; color: var(--vscode-descriptionForeground); font-size: 12px; }
  .confirm label { display: flex; flex-direction: column; gap: 4px; font-size: 11px; color: var(--vscode-descriptionForeground); }
  .confirm input { min-width: 260px; padding: 4px 6px; color: var(--vscode-input-foreground); background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border, transparent); }
  .accept-line { color: var(--vscode-descriptionForeground); font-size: 12px; margin-bottom: 6px; }
  .decision-select { width: 100%; box-sizing: border-box; margin-top: 2px; padding: 5px 8px; font-family: var(--vscode-font-family);
    font-size: 12px; color: var(--vscode-dropdown-foreground, var(--vscode-foreground));
    background: var(--vscode-dropdown-background, var(--vscode-input-background));
    border: 1px solid var(--vscode-dropdown-border, var(--vscode-input-border, transparent)); border-radius: 2px; }
  .decision-hint { margin-top: 4px; font-size: 11px; color: var(--vscode-descriptionForeground); }
  .residual-opt { display: flex; gap: 6px; align-items: flex-start; margin-top: 6px; font-size: 12px; cursor: pointer; }
  .residual-opt[hidden] { display: none; }
  .residual-opt input { margin-top: 2px; }
  .options { display: flex; flex-direction: column; gap: 4px; margin-top: 2px; }
  .opt { display: flex; gap: 6px; align-items: flex-start; font-size: 12px; cursor: pointer; }
  .opt input { margin-top: 2px; }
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
    <button class="secondary" data-copy-flow="1">复制给 AI 继续</button>
    <button class="secondary" data-ask="1">让 AI 列出方案与推荐（不会替你放行）</button>
    <button class="secondary" data-close="1">关闭</button>
  </div>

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
    <h2>风险卡（${risks.length} 张，待接受 ${pending.length} 张）</h2>
    ${pending.length ? '' : '<div class="empty">全部风险卡都已接受，可以把剩余阻断交给 AI 继续。</div>'}
    ${cards || '<div class="empty">本轮没有风险卡。</div>'}
  </div>

  <div class="foot">
    <div class="summary">已确认 <strong>${confirmedCount}/${risks.length}</strong> 张风险卡的决策${
      allDecided ? '，可以一次性交给 AI。' : `；还差 ${unresolved.length} 张：${unresolved
        .map((risk) => esc(risk.riskId))
        .join('、')}`
    }</div>
    <div class="foot-actions">
      <button class="primary" data-copy-all="1">${copyAllLabel}</button>
      <button class="secondary" data-copy-flow="1">只复制流程状态</button>
      <button class="secondary" data-ask="1">让 AI 列方案</button>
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
    const choiceId = target.getAttribute('data-confirm-choice');
    if (choiceId) {
      const select = document.querySelector('[data-decision-select="' + choiceId + '"]');
      if (!select) return;
      const custom = select.value === 'OTHER';
      const option = select.options[select.selectedIndex];
      const other = document.querySelector('[data-other-input="' + choiceId + '"]');
      const customText = other ? other.value.trim() : '';
      if (custom && !customText) {
        alert('选择了「其他」，请把你要的方案写进输入框（不能为空）。');
        if (other) other.focus();
        return;
      }
      const residual = document.querySelector('[data-accept-residual="' + choiceId + '"]');
      vscode.postMessage({
        type: 'confirmRiskDecision',
        riskId: choiceId,
        option: select.value,
        text: custom ? customText : (option ? option.getAttribute('data-option-text') || option.textContent : ''),
        custom,
        acceptResidual: custom && residual ? residual.checked : false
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
    if (!box) return;
    const custom = target.value === 'OTHER';
    box.disabled = !custom;
    const wrap = document.querySelector('[data-other-box="' + riskId + '"]');
    if (wrap) wrap.hidden = !custom;
    if (!custom) {
      const residual = document.querySelector('[data-accept-residual="' + riskId + '"]');
      if (residual) residual.checked = false;
    } else {
      box.focus();
    }
  });
</script>
</body>
</html>`;
}
