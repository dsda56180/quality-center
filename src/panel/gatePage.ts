/**
 * 「需要你决定」页：在编辑器标签里逐条作答，一次确认后落盘。
 *
 * 原来这些带选项的问题直接长在 340px 侧栏里：点一下选项就算作答，立刻写 gate-answers.json，
 * 没有确认步骤（误点只能「重选」），答完还得再点一次「复制答复给 AI」。
 * 授权页和决策页都是「点入口 → 编辑器新标签里看清楚 → 确认」，这里保持同一条路：
 * 侧栏只留构成和入口，选项与确认都在本页。
 */
import { ruleDisplayName } from '../zh';

export interface GatePageOption {
  id: string;
  label: string;
  detail: string;
}

export interface GatePageAsk {
  id: string;
  title: string;
  hint: string;
  options: GatePageOption[];
  allowNote: boolean;
  notePlaceholder?: string;
  breakdown?: Array<{
    label: string;
    count: number;
    why: string;
    rules?: Array<{ rule: string; count: number }>;
  }>;
  /** 已定案的答案（有值就以选中态展示，方便改主意） */
  answer?: { optionId?: string; note?: string; at?: string };
}

export interface GatePageInput {
  project: string;
  nonce: string;
  cspSource: string;
  signer: string;
  asks: GatePageAsk[];
  /** 已决定保留：不是待办，但必须能在这里看见依据、并一键撤销 */
  retained?: {
    id: string;
    label: string;
    count: number;
    reason: string;
    decidedAt?: string;
    reviewBy?: string;
  }[];
  /**
   * 已接受但签字不全的风险：以前只在报告里写一句“补齐即可”，
   * 用户不知道去哪补、补什么，于是这 14 张卡每轮都被当成“已处理”放着。
   */
  incompleteRisks?: { riskId: string; title: string; missing: string[] }[];
}

function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function breakdownHtml(ask: GatePageAsk): string {
  const rows = (ask.breakdown || []).filter((row) => row.count > 0);
  if (!rows.length) return '';
  return `<div class="bds">${rows
    .map((row) => {
      const rules = (row.rules || [])
        .slice(0, 6)
        // 用户看的是“哪类问题”，规则代码只留作佐证（悬停可见）
        .map((rule) => `<span class="bd-rule" title="${esc(rule.rule)}">${esc(ruleDisplayName(rule.rule))}<b>${esc(rule.count)}</b></span>`)
        .join('');
      return `<div class="bd">
        <div class="bd-top"><b>${esc(row.label)}</b><span class="bd-n">${esc(row.count)} 项</span></div>
        <div class="bd-why">${esc(row.why)}</div>
        ${rules ? `<div class="bd-rules">${rules}</div>` : ''}
      </div>`;
    })
    .join('')}</div>`;
}

function askHtml(ask: GatePageAsk, index: number): string {
  const answer = ask.answer || {};
  const saved = Boolean(answer.optionId);
  // 只写了备注 ≠ 定案：做法还是空的，AI 没法照着执行，不能打「已定案」
  const noteOnly = !saved && Boolean(String(answer.note || '').trim());
  const options = ask.options
    .map((option) => {
      const on = answer.optionId === option.id;
      return `<label class="opt${on ? ' on' : ''}">
        <input type="radio" name="ask:${esc(ask.id)}" value="${esc(option.id)}"${on ? ' checked' : ''}>
        <span class="opt-text"><b>${esc(option.label)}</b><span class="opt-detail">${esc(option.detail)}</span></span>
      </label>`;
    })
    .join('');
  const note = ask.allowNote
    ? `<input class="note" data-gate-note="${esc(ask.id)}" value="${esc(answer.note || '')}"
        placeholder="${esc(ask.notePlaceholder || '备注（可选）')}">`
    : '';
  const savedLine = saved
    ? `<div class="saved">已定案${answer.at ? '（' + esc(String(answer.at).slice(0, 10)) + '）' : ''}，改主意直接重选再保存</div>`
    : noteOnly
      ? '<div class="saved noteonly">只写了备注、做法还没选：备注会一起带给 AI，但它不会替你选一个做法</div>'
      : '';
  return `<section class="card" data-ask-card="${esc(ask.id)}">
    <div class="card-head">
      <span class="card-n">${index + 1}</span>
      <h2>${esc(ask.title)}</h2>
      ${ask.options.length ? '' : '<span class="badge">入口在别的页</span>'}
    </div>
    <div class="card-hint">${esc(ask.hint)}</div>
    ${breakdownHtml(ask)}
    ${options ? `<div class="opts">${options}</div>` : ''}
    ${note}
    ${savedLine}
  </section>`;
}

function retainedHtml(input: GatePageInput): string {
  const rows = input.retained || [];
  if (!rows.length) return '';
  const total = rows.reduce((sum, row) => sum + row.count, 0);
  return `<section class="card keep">
    <div class="card-head">
      <span class="card-n keep-n">保</span>
      <h2>已决定保留：${esc(total)} 项</h2>
      <span class="badge">不计入未完成</span>
    </div>
    <div class="card-hint">这些是你定过“不再改”的项，AI 不会再动它们，也不会算进“可执行未处理”。撤销后它们会重新算作可执行或待人工，下一轮收尾才刷新数字。</div>
    <div class="keeps">${rows
      .map(
        (row) => `<div class="keep-row" data-keep="${esc(row.id)}">
        <div class="keep-top"><b>${esc(row.label)}</b><span class="bd-n">${esc(row.count)} 项</span></div>
        <div class="bd-why">${esc(row.reason)}</div>
        <div class="keep-meta">${row.decidedAt ? '定案 ' + esc(String(row.decidedAt).slice(0, 10)) : ''}${
          row.reviewBy ? ' · 复核 ' + esc(String(row.reviewBy).slice(0, 10)) : ''
        }</div>
        <button class="mini" data-retain-revoke="${esc(row.id)}">撤销保留</button>
      </div>`
      )
      .join('')}</div>
  </section>`;
}

function incompleteRisksHtml(input: GatePageInput): string {
  const rows = input.incompleteRisks || [];
  if (!rows.length) return '';
  return `<section class="card unfinished">
    <div class="card-head">
      <span class="card-n keep-n">补</span>
      <h2>已接受风险：${esc(rows.length)} 张签字信息不全</h2>
      <span class="badge">不用重新决定</span>
    </div>
    <div class="card-hint">这些卡的“接受”是你已经定过的，不会回滚；缺的只是缓解措施或到期日。补齐后它们才算可追溯，报告里也不再提示这一条。</div>
    <div class="keeps">${rows
      .map(
        (row) => `<div class="keep-row">
        <div class="keep-top"><b>${esc(row.title || row.riskId)}</b><span class="bd-n">${esc(row.riskId)}</span></div>
        <div class="bd-why">缺：${esc(row.missing.join('、'))}</div>
      </div>`
      )
      .join('')}</div>
    <button class="mini" data-open-decisions="1">去决策页补齐</button>
  </section>`;
}

export function getGatePageHtml(input: GatePageInput): string {  const asks = input.asks;
  const hasAsks = asks.length > 0;
  const cards = asks.map(askHtml).join('');
  const subText = hasAsks
    ? `项目 ${esc(input.project)} · 操作人 ${esc(input.signer)}。这些都是只有人能定的项：选完点「保存这些选择」，答案写进 <code>.quality-center/gate-answers.json</code>；点「保存并复制给 AI」会把选择拼成一段指令一并复制，贴给 AI 它就不再问你第二遍。`
    : `项目 ${esc(input.project)} · 操作人 ${esc(input.signer)}。现在没有需要你决定的项，这里是已经定案的内容（改主意就在下面撤销），关掉本页即可。`;
  const emptyText = '现在没有需要你决定的事项。'
    + (input.retained && input.retained.length ? '下面是已定案的保留清单，撤销后下一轮收尾会重新计算。' : '');
  const foot = hasAsks
    ? `<div class="foot">
    <button class="primary" id="save">保存这些选择</button>
    <button class="secondary" id="save-copy">保存并复制给 AI</button>
    <button class="secondary" id="close">取消</button>
    <span class="foot-note" id="state">还没有保存改动</span>
  </div>`
    : `<div class="foot">
    <button class="secondary" id="close">关掉本页</button>
    <span class="foot-note" id="state">这里只有已定案内容，没有待选项</span>
  </div>`;
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${input.cspSource} 'unsafe-inline'; script-src 'nonce-${input.nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>质量中心 · 需要你决定</title>
<style>
  body { font-family: var(--vscode-font-family); color: var(--vscode-foreground);
    background: var(--vscode-editor-background); margin: 0; padding: 20px 28px 96px; font-size: 13px; line-height: 1.6; overflow-x: hidden; }
  .wrap { max-width: 880px; margin: 0 auto; min-width: 0; }
  .card, .card-hint, .bd, .bd-why, .bd-rules, .opt-detail, .foot-note { overflow-wrap: anywhere; word-break: break-word; min-width: 0; }
  h1 { font-size: 18px; font-weight: 600; margin: 0 0 4px; }
  .sub { color: var(--vscode-descriptionForeground); font-size: 12px; margin-bottom: 14px; }
  .banner { margin: 0 0 12px; padding: 8px 10px; border-radius: 4px; font-size: 12px;
    border: 1px solid var(--vscode-inputValidation-warningBorder, rgba(200,160,0,.5));
    background: var(--vscode-inputValidation-warningBackground, rgba(200,160,0,.08)); }
  .banner.err { border-color: var(--vscode-inputValidation-errorBorder, rgba(220,60,60,.6));
    background: var(--vscode-inputValidation-errorBackground, rgba(220,60,60,.08)); }
  .card { border: 1px solid var(--vscode-panel-border, rgba(128,128,128,.35)); border-radius: 6px;
    padding: 12px 14px; margin-bottom: 12px; background: var(--vscode-editorWidget-background, transparent); }
  .card-head { display: flex; align-items: baseline; gap: 8px; }
  .card-n { flex: 0 0 auto; min-width: 18px; height: 18px; border-radius: 9px; text-align: center; line-height: 18px;
    font-size: 11px; color: var(--vscode-badge-foreground, #fff); background: var(--vscode-badge-background, #616161); }
  .card-head h2 { font-size: 13px; font-weight: 600; margin: 0; flex: 1 1 auto; min-width: 0; }
  .badge { flex: 0 0 auto; font-size: 10px; padding: 1px 6px; border-radius: 8px;
    border: 1px solid var(--vscode-panel-border, rgba(128,128,128,.45)); color: var(--vscode-descriptionForeground); }
  .card-hint { margin-top: 6px; color: var(--vscode-descriptionForeground); font-size: 12px; }
  .bds { margin-top: 8px; display: flex; flex-direction: column; gap: 6px; }
  .bd { padding: 6px 8px; border-radius: 4px; background: var(--vscode-textBlockQuote-background, rgba(128,128,128,.1)); }
  .bd-top { display: flex; align-items: baseline; gap: 8px; }
  .bd-top b { font-weight: 600; }
  .bd-n { margin-left: auto; font-size: 11px; color: var(--vscode-descriptionForeground); }
  .bd-why { font-size: 12px; color: var(--vscode-descriptionForeground); margin-top: 2px; }
  .bd-rules { margin-top: 4px; font-size: 11px; color: var(--vscode-descriptionForeground); display: flex; flex-wrap: wrap; gap: 4px 10px; }
  .bd-rule { white-space: nowrap; }
  .bd-rule b { margin-left: 4px; font-weight: 600; font-variant-numeric: tabular-nums; }
  .opts { margin-top: 10px; display: flex; flex-direction: column; gap: 6px; }
  .opt { display: flex; align-items: flex-start; gap: 8px; padding: 8px 10px; border-radius: 4px; cursor: pointer;
    border: 1px solid var(--vscode-panel-border, rgba(128,128,128,.35)); }
  .opt:hover { background: var(--vscode-list-hoverBackground, rgba(128,128,128,.12)); }
  .opt.on { border-color: var(--vscode-focusBorder, #007fd4); background: var(--vscode-list-activeSelectionBackground, rgba(0,120,212,.18)); }
  .opt input { flex: 0 0 auto; margin: 3px 0 0; }
  .opt-text { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; }
  .opt-text b { font-weight: 600; }
  .opt-detail { font-size: 11px; color: var(--vscode-descriptionForeground); margin-top: 1px; }
  .note { margin-top: 8px; width: 100%; box-sizing: border-box; padding: 6px 8px; font-size: 12px;
    color: var(--vscode-input-foreground, inherit); background: var(--vscode-input-background, transparent);
    border: 1px solid var(--vscode-input-border, rgba(128,128,128,.45)); border-radius: 3px; }
  .saved { margin-top: 6px; font-size: 11px; color: var(--vscode-testing-iconPassed, #3fa53f); }
  .saved.noteonly { color: var(--vscode-editorWarning-foreground, #d7a12b); }
  .unfinished { border-style: dashed; border-color: var(--vscode-editorWarning-foreground, rgba(200,160,0,.6)); }
  .keep { border-style: dashed; }
  .keep-n { background: var(--vscode-descriptionForeground, #888); }
  .keeps { margin-top: 10px; display: flex; flex-direction: column; gap: 8px; }
  .keep-row { padding: 8px 10px; border-radius: 4px; background: var(--vscode-textBlockQuote-background, rgba(128,128,128,.1)); }
  .keep-top { display: flex; align-items: baseline; gap: 8px; }
  .keep-top b { font-weight: 600; }
  .keep-meta { margin-top: 4px; font-size: 11px; color: var(--vscode-descriptionForeground); }
  .mini { margin-top: 6px; padding: 3px 10px; font-size: 11px; border-radius: 3px; cursor: pointer;
    border: 1px solid var(--vscode-panel-border, rgba(128,128,128,.45));
    background: var(--vscode-button-secondaryBackground, #3a3d41); color: var(--vscode-button-secondaryForeground, #fff); }
  .foot { margin-top: 18px; padding: 12px 0 4px; display: flex; flex-wrap: wrap; gap: 10px; align-items: center;
    border-top: 1px solid var(--vscode-panel-border, rgba(128,128,128,.35)); }
  .foot button { flex: 0 0 auto; padding: 6px 16px; border-radius: 3px; font-size: 13px; cursor: pointer; border: 1px solid transparent; white-space: nowrap; }
  .foot .primary { background: var(--vscode-button-background, #0e639c); color: var(--vscode-button-foreground, #fff); }
  .foot .primary:hover { background: var(--vscode-button-hoverBackground, #1177bb); }
  .foot .secondary { background: var(--vscode-button-secondaryBackground, #3a3d41); color: var(--vscode-button-secondaryForeground, #fff); }
  .foot-note { font-size: 11px; color: var(--vscode-descriptionForeground); flex: 1 1 100%; min-width: 0; }
  .empty { color: var(--vscode-descriptionForeground); font-size: 12px; }
</style>
</head>
<body>
<div class="wrap">
  <h1>${hasAsks ? '需要你决定' : '已定案的内容'}</h1>
  <div class="sub">${subText}</div>
  <div id="err"></div>
  ${hasAsks ? cards : `<div class="empty">${esc(emptyText)}</div>`}
  ${retainedHtml(input)}
  ${incompleteRisksHtml(input)}
  ${foot}
</div>
<script nonce="${input.nonce}">
  const vscode = acquireVsCodeApi();

  function showErrors(lines) {
    const slot = document.getElementById('err');
    if (!slot) return;
    slot.innerHTML = (lines || []).length
      ? '<div class="banner err">' + lines.map(function (line) { return String(line).replace(/[<>&]/g, ''); }).join('<br>') + '</div>'
      : '';
    if (lines && lines.length) slot.scrollIntoView({ block: 'nearest' });
  }

  function collect(copy) {
    const answers = {};
    Array.prototype.slice.call(document.querySelectorAll('[data-ask-card]')).forEach(function (card) {
      const id = card.getAttribute('data-ask-card');
      const picked = card.querySelector('input[type=radio]:checked');
      const noteBox = card.querySelector('[data-gate-note]');
      const note = noteBox ? String(noteBox.value || '').trim() : '';
      if (picked || note) answers[id] = { optionId: picked ? picked.value : '', note: note };
    });
    if (!Object.keys(answers).length) {
      showErrors(['一个问题都没选：至少选一项（或写一句备注）再保存。']);
      return;
    }
    const state = document.getElementById('state');
    if (state) state.textContent = '正在保存…';
    vscode.postMessage({ type: 'gatePageSave', answers: answers, copy: !!copy });
  }

  var saveBtn = document.getElementById('save');
  var saveCopyBtn = document.getElementById('save-copy');
  if (saveBtn) saveBtn.addEventListener('click', function () { collect(false); });
  if (saveCopyBtn) saveCopyBtn.addEventListener('click', function () { collect(true); });
  document.getElementById('close').addEventListener('click', function () {
    vscode.postMessage({ type: 'closeGate' });
  });

  // 撤销保留：就地确认一次，别让用户去翻文件
  document.addEventListener('click', function (event) {
    const target = event.target;
    if (!target || !target.getAttribute) return;
    if (target.getAttribute('data-open-decisions')) {
      vscode.postMessage({ type: 'openDecisions' });
      return;
    }
    const id = target.getAttribute('data-retain-revoke');
    if (!id) return;
    target.disabled = true;
    vscode.postMessage({ type: 'retainRevoke', id: id });
  });

  // 选中态只在本页高亮，不改动盘上的答案：确认动作统一由底部按钮完成
  document.addEventListener('change', function (event) {
    const target = event.target;
    if (!target || target.type !== 'radio') return;
    const card = target.closest ? target.closest('[data-ask-card]') : null;
    if (!card) return;
    Array.prototype.slice.call(card.querySelectorAll('.opt')).forEach(function (row) {
      const input = row.querySelector('input');
      row.classList.toggle('on', !!(input && input.checked));
    });
    const state = document.getElementById('state');
    if (state) state.textContent = '有未保存的改动';
  });

  window.addEventListener('message', function (event) {
    const data = event.data || {};
    if (data.type === 'gatePageErrors') {
      showErrors(data.errors);
      const state = document.getElementById('state');
      if (state) state.textContent = '保存失败，见上方提示';
      return;
    }
    if (data.type === 'gatePageSaved') {
      showErrors([]);
      const state = document.getElementById('state');
      if (state) state.textContent = '已保存 ' + data.count + ' 项' + (data.copied ? '，并把答复复制到剪贴板' : '');
    }
  });
</script>
</body>
</html>`;
}
