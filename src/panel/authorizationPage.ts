/**
 * 授权页：在编辑器标签里摊开“一次性授权”到底同意了什么。
 *
 * 原来授权走的是 QuickPick：只有族名、项数和 `batch-confirm` 这种内部术语，
 * 用户看不出“同意这一族”具体会改什么。这里每一族都给：人话解释、命中的真实样本、
 * 以及勾选之后的后果；跨大版本和 dependencyManagement 也逐项列出来。
 */
export interface AuthorizationSample {
  file?: string;
  line?: number;
  rule?: string;
  message?: string;
  zhSummary?: string;
  advice?: string;
}

export interface AuthorizationFamily {
  id: string;
  label: string;
  action: string;
  count: number;
  rules: string[];
  reason: string;
  samples: AuthorizationSample[];
}

export interface AuthorizationPageInput {
  project: string;
  nonce: string;
  cspSource: string;
  signer: string;
  planId: string;
  planReused: boolean;
  stalePlan: boolean;
  totalItems: number;
  families: AuthorizationFamily[];
  crossLine: Array<{ packageName: string; from?: string; to?: string; riskId: string; cveCount?: number }>;
  dm: Array<{ packageName?: string; reason?: string; cveCount?: number }>;
  terminalPolicy: 'report-and-finish' | 'stop-at-gates';
  existing?: { authorizationId?: string; expiresAt?: string };
}

function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** 族级动作翻译成人话：用户只需要知道“勾了会发生什么” */
const ACTION_TEXT: Record<string, { badge: string; tone: string; what: string }> = {
  'batch-auto': {
    badge: '可批量改',
    tone: 'ok',
    what: '这一族属于可逆小改（例如统一转义、统一格式），勾选后 AI 可以按族批量改，每批先出样本 diff。'
  },
  'batch-confirm': {
    badge: '先看样本再批量',
    tone: 'warn',
    what: '这一族能批量改，但改动会影响业务语义，必须先确认下面的样本符合预期；勾选表示你认可这一族的改法。'
  },
  'group-auto-manual': {
    badge: '能证明的自动、其余转人工',
    tone: 'warn',
    what: '按空值/来源分组：能证明安全的自动加保护，证明不了的留下来登记为人工项。'
  },
  manual: {
    badge: '只能人工',
    tone: 'muted',
    what: '这一族没有可复用的批量改法，勾不勾都会逐条留给你人工判断，AI 不会动。'
  },
  informational: {
    badge: '仅展示',
    tone: 'muted',
    what: '这不是缺陷，只是识别标记，不进入待修分母。'
  },
  backlog: {
    badge: '未分类',
    tone: 'muted',
    what: '规则表里没有对应族，按人工处理。'
  }
};

function actionMeta(action: string) {
  return ACTION_TEXT[action] ?? ACTION_TEXT.backlog;
}

/** 长路径占满整行会把样本压成三段：只显示末两段，完整路径放 title */
function shortPath(file?: string): string {
  if (!file) {
    return '';
  }
  const parts = String(file).split(/[\\/]+/).filter(Boolean);
  if (parts.length <= 3) {
    return String(file);
  }
  return `…/${parts.slice(-2).join('/')}`;
}

function sampleRows(samples: AuthorizationSample[]): string {
  if (!samples.length) {
    return '<div class="hint">这一类没有可展示的样本（已全部修复或未命中文件行）。</div>';
  }
  return `<div class="samples">${samples
    .map((sample) => {
      const where = sample.file
        ? `<code title="${esc(sample.file)}">${esc(shortPath(sample.file))}${sample.line ? ':' + esc(sample.line) : ''}</code>`
        : '<span class="hint">未定位到文件</span>';
      const extra = [sample.zhSummary, sample.advice].filter((item) => item && String(item).trim());
      return `<div class="sample">
        <div class="sample-head">${where}${sample.rule ? `<span class="rule">${esc(sample.rule)}</span>` : ''}</div>
        <div class="sample-msg">${esc(sample.message)}</div>
        ${extra.length ? `<div class="sample-extra">${extra.map((item) => esc(item)).join(' · ')}</div>` : ''}
      </div>`;
    })
    .join('')}</div>`;
}

function familyCard(family: AuthorizationFamily): string {
  const meta = actionMeta(family.action);
  const manualOnly = family.action === 'manual' || family.action === 'informational' || family.action === 'backlog';
  const checked = !manualOnly && family.action === 'batch-auto' ? ' checked' : '';
  const disabled = manualOnly ? ' disabled' : '';
  return `<div class="card" data-family-card="${esc(family.id)}">
    <div class="card-head">
      <h3>${esc(family.label)}<span class="count">${family.count} 项</span></h3>
      <span class="badge ${meta.tone}">${esc(meta.badge)}</span>
    </div>
    <div class="card-why">${esc(family.reason)}</div>
    <div class="card-what">${esc(meta.what)}</div>
    <div class="card-meta">
      <span>族 ID <code>${esc(family.id)}</code></span>
      ${family.rules.length ? `<span>规则 ${family.rules.map((rule) => `<code>${esc(rule)}</code>`).join(' ')}</span>` : ''}
    </div>
    <div class="samples-title">真实命中样本（最多 3 条）</div>
    ${sampleRows(family.samples)}
    <label class="choice${manualOnly ? ' off' : ''}">
      <input type="checkbox" data-family="${esc(family.id)}"${checked}${disabled}>
      ${manualOnly ? '这一族只能人工处理（不会授权给 AI 批量改）' : '同意这一族按上面的方式批量处理'}
    </label>
  </div>`;
}

export function getAuthorizationHtml(input: AuthorizationPageInput): string {
  const batchFamilies = input.families.filter((family) => family.action !== 'manual' && family.action !== 'informational');
  const autoCount = batchFamilies
    .filter((family) => family.action === 'batch-auto')
    .reduce((sum, family) => sum + family.count, 0);
  const confirmCount = batchFamilies
    .filter((family) => family.action !== 'batch-auto')
    .reduce((sum, family) => sum + family.count, 0);
  const manualCount = input.families
    .filter((family) => !batchFamilies.includes(family))
    .reduce((sum, family) => sum + family.count, 0);

  const crossLineCards = input.crossLine.length
    ? input.crossLine
        .map(
          (item) => `<div class="card cross" data-cross-card="${esc(item.packageName)}">
      <div class="card-head">
        <h3>${esc(item.packageName)}<span class="count">${esc(item.from || '?')} → ${esc(item.to || '?')}</span></h3>
        <span class="badge warn">跨大版本</span>
      </div>
      <div class="card-why">跨大版本升级可能改 API 签名、默认行为或传递依赖。授权前必须写下你核对过的证据，AI 才能动它。</div>
      <div class="card-what">证据要能复核：依赖树差异、受影响的 API 引用点、命中路径的测试/冒烟结果。只写“构建通过”会被拒绝。</div>
      <textarea data-evidence="${esc(item.packageName)}" rows="3"
        placeholder="例：dependency:tree 无新增冲突；该类共 3 处引用已逐条核对；导出口冒烟通过"></textarea>
      <div class="hint">不填 = 这一项不授权，AI 只会在终态报告里列出来。</div>
    </div>`
        )
        .join('')
    : '<div class="hint">这次计划里没有跨大版本升级项。</div>';

  const dmRows = input.dm.length
    ? `<ul class="dm-list">${input.dm
        .slice(0, 12)
        .map(
          (item) =>
            `<li><code>${esc(item.packageName)}</code>${item.cveCount ? `<span class="cve">${item.cveCount} 个 CVE</span>` : ''}<span class="dm-why">${esc(item.reason)}</span></li>`
        )
        .join('')}</ul>${input.dm.length > 12 ? `<div class="hint">另有 ${input.dm.length - 12} 项，写入时按同一条规则处理。</div>` : ''}`
    : '<div class="hint">这次计划里没有需要写 dependencyManagement 的间接依赖。</div>';

  const existing = input.existing
    ? `<div class="banner warn">已有一份生效授权 <code>${esc(input.existing.authorizationId)}</code>${
        input.existing.expiresAt ? `（${esc(String(input.existing.expiresAt).slice(0, 10))} 到期）` : ''
      }。这次生成会覆盖它，旧授权立即失效。</div>`
    : '';

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${input.cspSource} 'unsafe-inline'; script-src 'nonce-${input.nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>质量中心 · 一次性授权</title>
<style>
  body { font-family: var(--vscode-font-family); color: var(--vscode-foreground); background: var(--vscode-editor-background);
    margin: 0; padding: 20px 28px 40px; font-size: 13px; line-height: 1.6; overflow-x: hidden; }
  .wrap { max-width: 1040px; margin: 0 auto; min-width: 0; }
  /* 长路径/长类名会把卡片撑破：所有块都允许断行，且不许产生横向溢出 */
  .card, .sample, .sample-msg, .sample-extra, .card-why, .card-what, .banner, .stat, .hint, .foot-note {
    overflow-wrap: anywhere; word-break: break-word; min-width: 0; }
  h1 { font-size: 18px; font-weight: 600; margin: 0 0 4px; }
  h2 { font-size: 14px; font-weight: 600; margin: 22px 0 8px; }
  .meta { color: var(--vscode-descriptionForeground); font-size: 12px; margin-bottom: 12px; }
  .banner { margin: 10px 0 14px; padding: 9px 11px; border-radius: 3px; font-size: 12px;
    border-left: 3px solid var(--vscode-focusBorder, #007acc); background: var(--vscode-textBlockQuote-background, rgba(128,128,128,.1)); }
  .banner.warn { border-left-color: var(--vscode-editorWarning-foreground, #cca700);
    background: var(--vscode-inputValidation-warningBackground, rgba(204,167,0,.1)); }
  .banner.err { border-left-color: var(--vscode-errorForeground, #f48771);
    background: var(--vscode-inputValidation-errorBackground, rgba(244,135,113,.12)); }
  .stats { display: flex; flex-wrap: wrap; gap: 8px; margin: 12px 0 4px; }
  .stat { border: 1px solid var(--vscode-panel-border); border-radius: 3px; padding: 6px 10px; font-size: 12px; }
  .stat b { font-size: 14px; }
  .card { border: 1px solid var(--vscode-panel-border); border-radius: 4px; padding: 12px 14px; margin: 10px 0;
    background: var(--vscode-textBlockQuote-background, rgba(128,128,128,.05)); overflow: hidden; }
  .card-head { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
  .card-head h3 { font-size: 13px; font-weight: 600; margin: 0; min-width: 0; }
  .count { margin-left: 8px; font-weight: 400; color: var(--vscode-descriptionForeground); font-size: 12px; }
  .badge { font-size: 11px; padding: 1px 7px; border-radius: 10px; border: 1px solid currentColor; white-space: nowrap; flex: 0 0 auto; }
  .badge.ok { color: var(--vscode-testing-iconPassed, #73c991); }
  .badge.warn { color: var(--vscode-editorWarning-foreground, #cca700); }
  .badge.muted { color: var(--vscode-descriptionForeground); }
  .card-why { margin-top: 6px; }
  .card-what { margin-top: 4px; color: var(--vscode-descriptionForeground); font-size: 12px; }
  .card-meta { margin-top: 8px; font-size: 11px; color: var(--vscode-descriptionForeground);
    display: flex; flex-wrap: wrap; gap: 12px; }
  code { font-family: var(--vscode-editor-font-family, monospace); font-size: 11px;
    background: var(--vscode-textCodeBlock-background, rgba(128,128,128,.15)); padding: 0 3px; border-radius: 2px;
    overflow-wrap: anywhere; word-break: break-all; }
  .samples-title { margin-top: 10px; font-size: 11px; color: var(--vscode-descriptionForeground); }
  .samples { margin-top: 4px; display: grid; gap: 6px; min-width: 0; }
  .sample { border-left: 2px solid var(--vscode-panel-border); padding: 4px 0 4px 9px; font-size: 12px; }
  .sample-head { display: flex; gap: 8px; align-items: baseline; flex-wrap: wrap; min-width: 0; }
  .sample-head .rule { font-size: 11px; color: var(--vscode-descriptionForeground); }
  .sample-msg { margin-top: 2px; }
  .sample-extra { margin-top: 2px; font-size: 11px; color: var(--vscode-descriptionForeground); }
  .choice { display: flex; gap: 8px; align-items: center; margin-top: 10px; font-size: 12px; cursor: pointer; }
  .choice.off { color: var(--vscode-descriptionForeground); cursor: default; }
  .hint { margin-top: 6px; font-size: 11px; color: var(--vscode-descriptionForeground); }
  textarea { width: 100%; box-sizing: border-box; margin-top: 8px; font-family: inherit; font-size: 12px;
    color: var(--vscode-input-foreground); background: var(--vscode-input-background);
    border: 1px solid var(--vscode-input-border, var(--vscode-panel-border)); border-radius: 2px; padding: 6px 8px; resize: vertical; }
  .dm-list { margin: 8px 0 0; padding-left: 18px; font-size: 12px; }
  .dm-list li { margin: 2px 0; }
  .cve { margin-left: 6px; font-size: 11px; color: var(--vscode-editorWarning-foreground, #cca700); }
  .dm-why { margin-left: 8px; color: var(--vscode-descriptionForeground); font-size: 11px; }
  .policy { display: grid; gap: 8px; margin-top: 8px; }
  .policy label { display: flex; gap: 8px; align-items: flex-start; font-size: 12px; cursor: pointer;
    border: 1px solid var(--vscode-panel-border); border-radius: 3px; padding: 8px 10px; }
  .policy small { color: var(--vscode-descriptionForeground); font-size: 11px; display: block; }
  /* 底部按钮不许被说明文字挤变形：按钮固定宽度、说明自己换行到下一行 */
  .foot { position: sticky; bottom: 0; margin-top: 18px; padding: 12px 0; display: flex; gap: 10px;
    align-items: center; flex-wrap: wrap; background: var(--vscode-editor-background);
    border-top: 1px solid var(--vscode-panel-border); }
  button { font-size: 12px; padding: 5px 12px; border: none; border-radius: 2px; cursor: pointer;
    background: var(--vscode-button-background); color: var(--vscode-button-foreground);
    white-space: nowrap; flex: 0 0 auto; min-width: 64px; }
  button:hover { background: var(--vscode-button-hoverBackground); }
  button.secondary { background: var(--vscode-button-secondaryBackground, transparent);
    color: var(--vscode-button-secondaryForeground, var(--vscode-foreground)); border: 1px solid var(--vscode-panel-border); }
  .foot-note { font-size: 11px; color: var(--vscode-descriptionForeground); flex: 1 1 220px; }
</style>
</head>
<body>
<div class="wrap">
  <h1>一次性授权</h1>
  <div class="meta">${esc(input.project)} · 依据计划 <code>${esc(input.planId)}</code>${
    input.planReused ? '（盘上已有，未重算）' : '（本次现算）'
  } · 签字人 ${esc(input.signer)} · 有效期 7 天</div>

  <div class="banner">
    这份授权只写 <code>.quality-center/authorization.json</code> 与配套策略文件，<b>不改业务代码</b>。
    AI 只能读它、不能写它，所以必须由你在这里签字。勾选/填写后点「生成授权」，回侧栏点「复制给 AI 继续」即可。
  </div>
  ${input.stalePlan ? '<div class="banner warn">盘上计划与当前 pom 已不一致：跨大版本与 dependencyManagement 清单按这份计划算，AI 重算计划后新增的项仍会停在闸门。</div>' : ''}
  ${existing}
  <div class="err-slot" id="err"></div>

  <div class="stats">
    <div class="stat">扫描项 <b>${input.totalItems}</b></div>
    <div class="stat">可批量改 <b>${autoCount}</b></div>
    <div class="stat">需确认样本 <b>${confirmCount}</b></div>
    <div class="stat">只能人工 <b>${manualCount}</b></div>
    <div class="stat">跨大版本 <b>${input.crossLine.length}</b></div>
    <div class="stat">dependencyManagement <b>${input.dm.length}</b></div>
  </div>

  <h2>一、静态与安全扫描（按规则族）</h2>
  <div class="hint">勾上 = 这一族交给 AI 按族批量处理；不勾 = 登记为人工项。每个族下面给的是真实扫描命中的样本，不是示意。</div>
  ${input.families.map(familyCard).join('') || '<div class="hint">没有可归族的静态项。</div>'}

  <h2>二、跨大版本升级（需要你写兼容证据）</h2>
  ${crossLineCards}

  <h2>三、dependencyManagement（间接依赖锁版本）</h2>
  <div class="card">
    <div class="card-head"><h3>间接依赖 CVE<span class="count">${input.dm.length} 项</span></h3>
      <span class="badge warn">需要授权</span></div>
    <div class="card-why">这些包是别人带进来的，不能改直接依赖版本；只能在本项目 dependencyManagement 里锁版本（不影响其他模块）。</div>
    ${dmRows}
    <label class="choice"><input type="checkbox" id="include-dm" checked>允许按上面清单写入 dependencyManagement</label>
  </div>

  <h2>四、遇到未授权项怎么办</h2>
  <div class="policy">
    <label><input type="radio" name="terminal" value="report-and-finish"${
      input.terminalPolicy === 'report-and-finish' ? ' checked' : ''
    }>
      <span>一次到底（推荐）<small>未授权项写进终态报告，不再逐项中断；授权范围外的改动永远不会发生。</small></span></label>
    <label><input type="radio" name="terminal" value="stop-at-gates"${
      input.terminalPolicy === 'stop-at-gates' ? ' checked' : ''
    }>
      <span>停在闸门<small>每遇到一个未授权项就停下来等你确认，流程会被打断多次。</small></span></label>
  </div>

  <div class="foot">
    <button class="primary" id="apply">生成授权</button>
    <button class="secondary" id="close">取消</button>
    <span class="foot-note" title="authorization.json、upgrade-policy.json、release-policy.json、rule-family-decisions.json、sample-diff/授权样本预览.md">写入 5 个文件（authorization.json 等，都在 .quality-center/ 下）</span>
  </div>
</div>
<script nonce="${input.nonce}">
  const vscode = acquireVsCodeApi();

  function showErrors(lines) {
    const slot = document.getElementById('err');
    if (!slot) return;
    slot.innerHTML = (lines || []).length
      ? '<div class="banner err">' + lines.map((line) => line.replace(/[<>&]/g, '')).join('<br>') + '</div>'
      : '';
    if (lines && lines.length) slot.scrollIntoView({ block: 'center' });
  }

  document.getElementById('close').addEventListener('click', () => {
    vscode.postMessage({ type: 'closeAuthorization' });
  });

  document.getElementById('apply').addEventListener('click', () => {
    const families = Array.prototype.slice
      .call(document.querySelectorAll('[data-family]'))
      .filter((box) => box.checked && !box.disabled)
      .map((box) => box.getAttribute('data-family'));
    const evidence = {};
    const missing = [];
    Array.prototype.slice.call(document.querySelectorAll('[data-evidence]')).forEach((area) => {
      const key = area.getAttribute('data-evidence');
      const text = String(area.value || '').trim();
      if (text) evidence[key] = text;
      else missing.push(key);
    });
    const policyBox = document.querySelector('input[name="terminal"]:checked');
    const terminalPolicy = policyBox ? policyBox.value : 'report-and-finish';
    const dm = document.getElementById('include-dm');
    if (missing.length) {
      // 跨大版本项允许不填（= 不授权），但至少有内容时要能看清哪些没填
      showErrors(['跨大版本未填证据（这些项不会被授权）：' + missing.join('、')]);
    } else {
      showErrors([]);
    }
    vscode.postMessage({
      type: 'authorizationApply',
      families,
      evidence,
      terminalPolicy,
      includeDm: !!dm && dm.checked
    });
  });

  window.addEventListener('message', (event) => {
    const data = event.data || {};
    if (data.type === 'authorizationErrors') showErrors(data.errors);
  });
</script>
</body>
</html>`;
}
