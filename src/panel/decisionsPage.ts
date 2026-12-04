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
  /** 用户已经为某张风险卡选定的方案（来自 risk-decisions.json） */
  decisions?: Record<string, { option?: string; text?: string; at?: string }>;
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
  decision?: { option?: string; text?: string; at?: string }
): string {
  const acceptance = risk.acceptance ?? {};
  const accepted = acceptance.status === 'accepted';
  const chosen = decision?.option
    ? `<div class="chosen">已选定方案 <strong>${esc(decision.option)}</strong>：${esc(decision.text ?? '')}${
        decision.at ? `（${esc(decision.at.slice(0, 19).replace('T', ' '))}）` : ''
      }</div>`
    : '';
  const head = `<div class="risk-head">
    <span class="badge ${esc(risk.level)}">${esc(risk.level)}</span>
    <span class="risk-id">${esc(risk.riskId)}</span>
    <span class="risk-title">${esc(risk.title)}</span>
    <span class="state ${accepted ? 'ok' : 'pending'}">${accepted ? '已接受' : '待接受'}</span>
  </div>`;
  if (accepted) {
    return `<section class="risk accepted" data-risk="${esc(risk.riskId)}">${head}
      <div class="accept-line">接受人 ${esc(acceptance.acceptedBy ?? signer)} · 到期 ${esc(
        acceptance.expiresAt ?? '未记录'
      )} · 缓解：${esc(acceptance.mitigation ?? '未记录')}</div>
      ${chosen}
      ${field('改动', risk.change)}
      ${field('影响', risk.impact)}
      ${field('失败表现', risk.failureMode)}
    </section>`;
  }
  const options = risk.options ?? [];
  const pick = defaultOptionIndex(risk);
  const optionHtml = options.length
    ? `<div class="field"><div class="label">选择方案（选中后可交给 AI 执行）</div><div class="options">${options
        .map((item, index) => {
          const letter = optionLetter(item, index);
          return `<label class="opt"><input type="radio" name="opt-${esc(risk.riskId)}" value="${esc(letter)}" data-option-text="${esc(item)}"${
            index === pick ? ' checked' : ''
          }><span>${esc(item)}</span></label>`;
        })
        .join('')}</div></div>`
    : '';
  return `<section class="risk" data-risk="${esc(risk.riskId)}">${head}
    ${field('改动', risk.change)}
    ${field('影响', risk.impact)}
    ${field('失败表现', risk.failureMode)}
    ${listField('证据', risk.evidence)}
    ${optionHtml || listField('可选方案', risk.options)}
    ${field('推荐', risk.recommended)}
    ${field('回滚', risk.rollback)}
    ${listField('验证', risk.verification)}
    ${chosen}
    <div class="risk-actions">
      ${
        options.length
          ? `<button class="primary" data-handoff="${esc(risk.riskId)}" title="记录所选方案，并把执行指令复制给 AI">按所选方案继续（复制给 AI）</button>`
          : ''
      }
      <button class="secondary" data-accept="${esc(risk.riskId)}">接受此风险</button>
      <button class="secondary" data-ask="1">让 AI 评估这张卡</button>
    </div>
    <div class="confirm" data-confirm="${esc(risk.riskId)}" hidden>
      <div class="confirm-line">以 <strong>${esc(signer)}</strong> 的名义接受残风险，写入 accepted-risks.json 与审计。</div>
      <label>缓解措施<input data-mitigation="${esc(risk.riskId)}" value="${esc(
        risk.recommended ?? (Array.isArray(risk.options) && risk.options[0]) ?? ''
      )}"></label>
      <label>到期日<input type="date" data-expiry="${esc(risk.riskId)}" value="${esc(defaultExpiry())}"></label>
      <button class="primary" data-confirm-accept="${esc(risk.riskId)}">确认接受</button>
      <button class="secondary" data-confirm-cancel="${esc(risk.riskId)}">取消</button>
    </div>
  </section>`;
}

function defaultExpiry(): string {
  const date = new Date();
  date.setDate(date.getDate() + 180);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
    date.getDate()
  ).padStart(2, '0')}`;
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
  .risk-actions { display: flex; gap: 8px; margin-top: 10px; }
  .confirm { margin-top: 10px; padding: 10px; border: 1px dashed var(--vscode-panel-border); border-radius: 4px; display: flex; flex-wrap: wrap; gap: 8px; align-items: flex-end; }
  .confirm[hidden] { display: none; }
  .confirm-line { flex: 1 1 100%; color: var(--vscode-descriptionForeground); font-size: 12px; }
  .confirm label { display: flex; flex-direction: column; gap: 4px; font-size: 11px; color: var(--vscode-descriptionForeground); }
  .confirm input { min-width: 260px; padding: 4px 6px; color: var(--vscode-input-foreground); background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border, transparent); }
  .accept-line { color: var(--vscode-descriptionForeground); font-size: 12px; margin-bottom: 6px; }
  .options { display: flex; flex-direction: column; gap: 4px; margin-top: 2px; }
  .opt { display: flex; gap: 6px; align-items: flex-start; font-size: 12px; cursor: pointer; }
  .opt input { margin-top: 2px; }
  .chosen { margin-top: 6px; font-size: 12px; color: var(--vscode-testing-iconPassed, #73c991); }
  .empty { color: var(--vscode-descriptionForeground); padding: 16px 0; }
  .foot { margin-top: 24px; display: flex; gap: 8px; }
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
    <button class="secondary" data-copy-flow="1">复制给 AI 继续</button>
    <button class="secondary" data-ask="1">让 AI 列方案</button>
  </div>
</div>
<script nonce="${input.nonce}">
  const vscode = acquireVsCodeApi();
  document.addEventListener('click', (event) => {
    const target = event.target;
    if (!target || !target.getAttribute) return;
    if (target.getAttribute('data-close')) { vscode.postMessage({ type: 'closeDecisions' }); return; }
    if (target.getAttribute('data-refresh')) { vscode.postMessage({ type: 'refreshDecisions' }); return; }
    if (target.getAttribute('data-copy-flow')) { vscode.postMessage({ type: 'copyFlowPrompt' }); return; }
    if (target.getAttribute('data-ask')) { vscode.postMessage({ type: 'askAiDecisions' }); return; }
    const acceptId = target.getAttribute('data-accept');
    if (acceptId) {
      const box = document.querySelector('[data-confirm="' + acceptId + '"]');
      if (box) box.hidden = false;
      return;
    }
    const handoffId = target.getAttribute('data-handoff');
    if (handoffId) {
      const checked = document.querySelector('input[name="opt-' + handoffId + '"]:checked');
      if (!checked) {
        alert('请先为该风险卡选择一个方案。');
        return;
      }
      vscode.postMessage({
        type: 'chooseRiskOption',
        riskId: handoffId,
        option: checked.value,
        text: checked.getAttribute('data-option-text') || ''
      });
      return;
    }
    const cancelId = target.getAttribute('data-confirm-cancel');
    if (cancelId) {
      const box = document.querySelector('[data-confirm="' + cancelId + '"]');
      if (box) box.hidden = true;
      return;
    }
    const confirmId = target.getAttribute('data-confirm-accept');
    if (confirmId) {
      const mitigation = document.querySelector('[data-mitigation="' + confirmId + '"]');
      const expiry = document.querySelector('[data-expiry="' + confirmId + '"]');
      const checked = document.querySelector('input[name="opt-' + confirmId + '"]:checked');
      vscode.postMessage({
        type: 'acceptRisk',
        riskId: confirmId,
        mitigation: mitigation ? mitigation.value : '',
        expiresAt: expiry ? expiry.value : '',
        option: checked ? checked.value : '',
        optionText: checked ? checked.getAttribute('data-option-text') || '' : ''
      });
    }
  });
</script>
</body>
</html>`;
}
