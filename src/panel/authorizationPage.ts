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
  /** 中文风险说明：这条会造成什么 */
  risk?: string;
  /** 英文原始扫描信息，作为佐证放在最后一行 */
  raw?: string;
  severity?: string;
}

export interface AuthorizationFamily {
  id: string;
  label: string;
  action: string;
  count: number;
  rules: string[];
  reason: string;
  samples: AuthorizationSample[];
  /** 这一族摊开到项目里有多广：命中多少、落在多少文件、集中在哪几个文件、大概改多少行 */
  scope?: AuthorizationScope;
  /** 全部命中（截断到上限），用于「查看全部命中」按需展开 */
  all?: AuthorizationSample[];
  allTotal?: number;
}

export interface AuthorizationScope {
  hits: number;
  files: number;
  dirs: number;
  perFile: number;
  topFiles: Array<{ file: string; count: number }>;
  /** 命中最多的 3 个文件占全部命中的比例（0-1） */
  top3Share: number;
  /** 估计要改的行数区间；没有可靠口径时为 undefined（不编数字） */
  lines?: [number, number];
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

/** 严重度中文：和列表页保持同一套叫法 */
const SEVERITY_TEXT: Record<string, string> = {
  critical: '严重',
  high: '高危',
  medium: '中危',
  low: '低危',
  info: '提示'
};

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

/**
 * 命中位置做成可点链接：点一下在编辑器打开并定位到那一行。
 * 不用 href="#"：某些情况下空锚点会让 webview 滚回顶部，改用 role=link + 事件委托。
 */
function locLink(sample: AuthorizationSample, lineFallback = 1): string {
  if (!sample.file) {
    return '<span class="hint">未定位到文件</span>';
  }
  const line = sample.line || lineFallback;
  const label = `${shortPath(sample.file)}${sample.line ? ':' + sample.line : ''}`;
  return `<a class="loc" role="link" tabindex="0" data-open-loc="${esc(sample.file)}" data-line="${esc(line)}" title="点击在编辑器打开 ${esc(
    sample.file
  )}:${esc(line)}">${esc(label)}</a>`;
}

/** 这一族摊开到项目里有多广、大概要改多少行 */
function scopeBlock(family: AuthorizationFamily): string {
  const scope = family.scope;
  if (!scope || !scope.hits) {
    return '';
  }
  const max = scope.topFiles.reduce((top, item) => Math.max(top, item.count), 1);
  const bars = scope.topFiles
    .map(
      (item) => `<div class="bar-row">
        <a class="loc" role="link" tabindex="0" data-open-loc="${esc(item.file)}" data-line="1" title="点击打开 ${esc(item.file)}">${esc(
        shortPath(item.file)
      )}</a>
        <span class="bar"><i style="width:${Math.max(2, Math.round((item.count / max) * 100))}%"></i></span>
        <span class="bar-n">${item.count}</span>
      </div>`
    )
    .join('');
  const spread = `共 <b>${scope.hits}</b> 处，落在 <b>${scope.files}</b> 个文件、<b>${scope.dirs}</b> 个目录，平均每文件 ${
    scope.perFile
  } 处；最集中的 3 个文件占 ${Math.round(scope.top3Share * 100)}%`;
  const manualOnly = family.action === 'manual' || family.action === 'informational' || family.action === 'backlog';
  const size = scope.lines
    ? `按每处 ${
        family.action === 'batch-auto' ? '1-2' : '1-3'
      } 行估，合计约 <b>${scope.lines[0]}-${scope.lines[1]}</b> 行改动`
    : manualOnly
    ? '这一族 AI 不会动，改动量取决于你最后怎么判断，插件不编数字'
    : '改动量随样本确认结果变化，插件不编数字';
  const extra =
    family.action === 'batch-auto'
      ? '（机械改法：加防御性拷贝/统一转义/统一格式，不改业务分支）'
      : family.action === 'batch-confirm'
      ? '（改法会影响业务语义，逐条要先看样本 diff）'
      : '';
  return `<div class="scope">
    <div class="scope-row"><span class="scope-k">范围</span><span>${spread}</span></div>
    <div class="scope-row"><span class="scope-k">改动量</span><span>${size}${extra}</span></div>
    ${bars ? `<div class="scope-bars">${bars}</div>` : ''}
  </div>`;
}

function hitRows(samples: AuthorizationSample[]): string {
  return samples
    .map((sample) => {
      const msg = String(sample.message || sample.zhSummary || '').slice(0, 140);
      return `<div class="hit-row">${locLink(sample)}${sample.rule ? `<span class="hit-rule">${esc(sample.rule)}</span>` : ''}<span class="hit-msg">${esc(
        msg
      )}</span></div>`;
    })
    .join('');
}

function sampleRows(samples: AuthorizationSample[]): string {
  if (!samples.length) {
    return '<div class="hint">这一类没有可展示的样本（已全部修复或未命中文件行）。</div>';
  }
  return `<div class="samples">${samples
    .map((sample) => {
      const raw = String(sample.raw ?? '').trim();
      const zh = String(sample.zhSummary ?? '').trim();
      const main = zh || String(sample.message ?? '').trim();
      const advice = String(sample.advice ?? '').trim();
      const risk = String(sample.risk ?? '').trim();
      const sev = SEVERITY_TEXT[sample.severity ?? ''] ?? '';
      return `<div class="sample">
        <div class="sample-head">${locLink(sample)}${sample.rule ? `<span class="rule">${esc(sample.rule)}</span>` : ''}${
        sev ? `<span class="sev ${esc(sample.severity ?? '')}">${esc(sev)}</span>` : ''
      }</div>
        <div class="sample-msg">${esc(main)}</div>
        ${risk ? `<div class="sample-risk"><span class="sev-k">风险</span>${esc(risk)}</div>` : ''}
        ${advice ? `<div class="sample-extra"><span class="sev-k">建议</span>${esc(advice)}</div>` : ''}
        ${raw && raw !== main ? `<div class="sample-raw" title="${esc(raw)}">原始扫描信息：${esc(raw)}</div>` : ''}
      </div>`;
    })
    .join('')}</div>`;
}

/**
 * 规则清单：族内规则通常 1–3 条，直接列；未归类组的规则可能几十条，
 * 全摊出来会变成一屏乱码（79 条规则把整张卡糊住），所以先给前 8 条，其余折进 details。
 */
function rulesBlock(rules: string[]): string {
  if (!rules.length) {
    return '';
  }
  const chip = (rule: string): string => `<code>${esc(rule)}</code>`;
  if (rules.length <= 8) {
    return `<span>规则 ${rules.map(chip).join(' ')}</span>`;
  }
  return `<span>规则 ${rules.slice(0, 8).map(chip).join(' ')}
    <details class="rules-more"><summary>另有 ${rules.length - 8} 条规则</summary>
      <span class="rules-more-body">${rules.slice(8).map(chip).join(' ')}</span>
    </details></span>`;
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
      ${rulesBlock(family.rules)}
    </div>
    ${scopeBlock(family)}
    <div class="samples-title">真实命中样本（最多 3 条，点路径直接跳转到那一行）</div>
    ${sampleRows(family.samples)}
    ${
      family.all && family.all.length
        ? `<button class="ghost" data-toggle="${esc(family.id)}">查看全部 ${family.allTotal ?? family.all.length} 处${
            (family.allTotal ?? family.all.length) > family.all.length
              ? `（列出前 ${family.all.length} 条，其余同样规则）`
              : '（逐条列出，点路径可跳转）'
          }</button>
        <div class="all-hits" data-hits="${esc(family.id)}">${hitRows(family.all)}</div>`
        : ''
    }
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
  .rules-more { display: inline; }
  .rules-more summary { display: inline; cursor: pointer; color: var(--vscode-textLink-foreground, #3794ff); font-size: 11px; }
  .rules-more-body { display: block; margin-top: 4px; line-height: 1.7; }
  code { font-family: var(--vscode-editor-font-family, monospace); font-size: 11px;
    background: var(--vscode-textCodeBlock-background, rgba(128,128,128,.15)); padding: 0 3px; border-radius: 2px;
    overflow-wrap: anywhere; word-break: break-all; }
  .samples-title { margin-top: 10px; font-size: 11px; color: var(--vscode-descriptionForeground); }
  /* 命中位置是可点链接：看起来像代码，点一下跳到编辑器那一行 */
  .loc { font-family: var(--vscode-editor-font-family, monospace); font-size: 11px;
    color: var(--vscode-textLink-foreground, #3794ff); text-decoration: none; cursor: pointer;
    background: var(--vscode-textCodeBlock-background, rgba(128,128,128,.15)); padding: 0 3px; border-radius: 2px;
    overflow-wrap: anywhere; word-break: break-all; }
  .loc:hover { text-decoration: underline; }
  .scope { margin-top: 8px; padding: 8px 10px; border-radius: 3px; font-size: 12px;
    background: var(--vscode-textCodeBlock-background, rgba(128,128,128,.1)); }
  .scope-row { display: flex; gap: 8px; align-items: baseline; }
  .scope-row + .scope-row { margin-top: 4px; }
  .scope-k { flex: 0 0 auto; font-size: 11px; color: var(--vscode-descriptionForeground); }
  .scope-bars { margin-top: 8px; display: grid; gap: 3px; }
  .bar-row { display: flex; gap: 8px; align-items: center; min-width: 0; }
  .bar-row .loc { flex: 0 0 auto; max-width: 46%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .bar { flex: 1 1 auto; min-width: 30px; height: 6px; border-radius: 3px;
    background: var(--vscode-panel-border, rgba(128,128,128,.35)); overflow: hidden; }
  .bar i { display: block; height: 100%; background: var(--vscode-charts-blue, #3794ff); }
  .bar-n { flex: 0 0 auto; font-size: 11px; color: var(--vscode-descriptionForeground); min-width: 30px; text-align: right; }
  .ghost { margin-top: 8px; font-size: 11px; padding: 3px 8px; background: transparent; min-width: 0;
    color: var(--vscode-textLink-foreground, #3794ff); border: 1px solid var(--vscode-panel-border, rgba(128,128,128,.45)); }
  .ghost:hover { background: var(--vscode-list-hoverBackground, rgba(90,93,94,.35)); }
  .all-hits { display: none; margin-top: 6px; max-height: 340px; overflow: auto;
    border: 1px solid var(--vscode-panel-border); border-radius: 3px; padding: 4px 6px; }
  .all-hits.open { display: grid; gap: 2px; }
  .hit-row { display: flex; gap: 8px; align-items: baseline; font-size: 11px; min-width: 0; white-space: nowrap; }
  .hit-row .loc { flex: 0 0 auto; max-width: 50%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .hit-rule { flex: 0 0 auto; color: var(--vscode-descriptionForeground); }
  .hit-msg { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .samples { margin-top: 4px; display: grid; gap: 6px; min-width: 0; }
  .sample { border-left: 2px solid var(--vscode-panel-border); padding: 4px 0 4px 9px; font-size: 12px; }
  .sample-head { display: flex; gap: 8px; align-items: baseline; flex-wrap: wrap; min-width: 0; }
  .sample-head .rule { font-size: 11px; color: var(--vscode-descriptionForeground); }
  .sample-msg { margin-top: 2px; }
  .sample-extra { margin-top: 2px; font-size: 11px; color: var(--vscode-descriptionForeground); }
  /* 风险与严重度：用户要先知道"这条会出什么事"，再看怎么修 */
  .sample-risk { margin-top: 3px; font-size: 11px; color: var(--vscode-foreground); }
  .sev-k { display: inline-block; margin-right: 6px; font-size: 10px; padding: 0 5px; border-radius: 8px;
    color: var(--vscode-descriptionForeground); border: 1px solid var(--vscode-panel-border, rgba(128,128,128,.45)); }
  .sev { font-size: 10px; padding: 0 6px; border-radius: 8px; white-space: nowrap; border: 1px solid currentColor;
    color: var(--vscode-descriptionForeground); }
  .sev.critical { color: var(--vscode-errorForeground, #f48771); }
  .sev.high { color: var(--vscode-editorError-foreground, #f14c4c); }
  .sev.medium { color: var(--vscode-editorWarning-foreground, #cca700); }
  .sev.low { color: var(--vscode-charts-blue, #3794ff); }
  .sample-raw { margin-top: 3px; font-size: 10px; color: var(--vscode-descriptionForeground);
    opacity: .8; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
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
    align-items: center; flex-wrap: wrap; background: var(--vscode-editor-background, #1f1f1f);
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

  // 点示例会把焦点交给编辑器，回来时某些情况下 webview 会滚回顶部：
  // 点之前记住滚动位置，重新获得焦点时还原到原处（只还原这一次，之后用户自己滚就不管）
  var restoreY = null;
  window.addEventListener('focus', function () {
    if (restoreY === null) return;
    var y = restoreY;
    restoreY = null;
    window.requestAnimationFrame(function () {
      window.scrollTo(0, y);
    });
  });

  // 键盘也能打开：Enter / 空格等同点击
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const target = event.target && event.target.closest ? event.target.closest('[data-open-loc], [data-toggle]') : null;
    if (!target) return;
    event.preventDefault();
    target.click();
  });

  // 路径可点：发消息让扩展在编辑器打开并定位；「查看全部」只在本页展开，不新开页
  document.addEventListener('click', (event) => {
    const target = event.target && event.target.closest ? event.target.closest('[data-open-loc], [data-toggle]') : null;
    if (!target) return;
    const file = target.getAttribute('data-open-loc');
    if (file) {
      event.preventDefault();
      restoreY = window.scrollY;
      vscode.postMessage({
        type: 'openAuthorizationLocation',
        file,
        line: Number(target.getAttribute('data-line')) || 1
      });
      return;
    }
    const key = target.getAttribute('data-toggle');
    if (key) {
      event.preventDefault();
      const box = document.querySelector('[data-hits="' + key + '"]');
      if (box) {
        if (!target.getAttribute('data-label')) target.setAttribute('data-label', target.textContent);
        const open = box.classList.toggle('open');
        target.textContent = open ? '收起命中清单' : target.getAttribute('data-label');
      }
    }
  });

  window.addEventListener('message', (event) => {
    const data = event.data || {};
    if (data.type === 'authorizationErrors') showErrors(data.errors);
  });
</script>
</body>
</html>`;
}
