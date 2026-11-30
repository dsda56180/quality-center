import type { UpgradePlanFile } from '../upgradePlanFile';

export interface PlanDiffReportInput {
  plan: UpgradePlanFile;
  state: 'stale' | 'drift';
  actualHash: string;
  basis: 'plan' | 'worktree';
  patch?: string;
}

interface DiffRow {
  location: string;
  before: string[];
  after: string[];
}

function esc(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[ch] as string));
}

function shortHash(hash: string): string {
  const body = hash.replace(/^sha256:/, '');
  return body.slice(0, 10);
}

function modeLabel(mode: string): string {
  if (mode === 'property') return '属性覆盖';
  if (mode === 'manage') return 'dependencyManagement';
  return mode;
}

function decisionLabel(decision: string): string {
  if (decision === 'manual') return '需人工处理';
  if (decision === 'policy-denied') return '策略阻断';
  return '不支持';
}

/** 把 unified diff 拆成“旧行 / 新行”成对的改动块，避免整段代码墙 */
function parseDiffRows(patch: string): DiffRow[] {
  const rows: DiffRow[] = [];
  let inHunk = false;
  let oldLine = 0;
  let newLine = 0;
  let before: { line: number; text: string }[] = [];
  let after: { line: number; text: string }[] = [];

  const flush = (): void => {
    if (!before.length && !after.length) return;
    const anchor = before[0]?.line ?? after[0]?.line ?? 0;
    rows.push({
      location: `pom.xml:${anchor}`,
      before: before.map((item) => item.text),
      after: after.map((item) => item.text)
    });
    before = [];
    after = [];
  };

  for (const raw of patch.split(/\r?\n/)) {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (header) {
      flush();
      inHunk = true;
      oldLine = Number(header[1]);
      newLine = Number(header[2]);
      continue;
    }
    if (!inHunk) continue;
    if (raw.startsWith(' ')) {
      flush();
      oldLine += 1;
      newLine += 1;
    } else if (raw.startsWith('-') && !raw.startsWith('---')) {
      before.push({ line: oldLine, text: raw.slice(1) });
      oldLine += 1;
    } else if (raw.startsWith('+') && !raw.startsWith('+++')) {
      after.push({ line: newLine, text: raw.slice(1) });
      newLine += 1;
    } else {
      flush();
    }
  }
  flush();
  return rows;
}

function candidateCards(plan: UpgradePlanFile): string {
  const labels = new Map((plan.groups || []).map((group) => [group.name, group.label]));
  const cards = (plan.candidates || []).map((candidate) => {
    const group = labels.get(candidate.group) || candidate.group;
    const crossLine = candidate.crossLine ? '<span class="tag warn">跨大版本</span>' : '';
    return `<article class="change">
      <div class="change-top">
        <span class="pkg">${esc(candidate.packageName)}</span>
        <span class="tag cve">${esc(candidate.cveCount)} CVE</span>
      </div>
      <div class="change-flow">
        <span class="from">${esc(candidate.from)}</span>
        <span class="arrow">→</span>
        <span class="to">${esc(candidate.to)}</span>
      </div>
      <div class="change-meta"><span>${esc(group)}</span><span>${esc(modeLabel(candidate.mode))}</span>${crossLine}</div>
    </article>`;
  }).join('');
  return `<div class="changes">${cards}</div>`;
}

function skippedCards(plan: UpgradePlanFile): string {
  const cards = (plan.skipped || []).map((item) => {
    const version = [
      item.installedVersion ? `当前 ${item.installedVersion}` : '',
      item.fixedVersion ? `可用 ${item.fixedVersion}` : ''
    ].filter(Boolean).join(' · ');
    return `<article class="skip">
      <div class="change-top">
        <span class="pkg">${esc(item.packageName)}</span>
        <span class="tag blocked">${esc(decisionLabel(item.decision))}</span>
      </div>
      <div class="change-meta"><span>${esc(version || '版本未知')}</span><span>${esc(item.cveCount ?? 0)} CVE</span></div>
      <p class="reason">${esc(item.reason)}</p>
    </article>`;
  }).join('');
  return `<div class="skips">${cards}</div>`;
}

function diffCards(rows: DiffRow[]): string {
  if (!rows.length) {
    return '<p class="empty">没有可展开的 pom 改动。</p>';
  }
  return `<div class="diff-list">${rows.map((row) => `<article class="diff-item">
    <div class="diff-loc">${esc(row.location)}</div>
    <div class="diff-pair">
      <div class="old">${row.before.length ? row.before.map((line) => `<span>− ${esc(line)}</span>`).join('') : '<i class="muted">（新增）</i>'}</div>
      <div class="new">${row.after.length ? row.after.map((line) => `<span>+ ${esc(line)}</span>`).join('') : '<i class="muted">（删除）</i>'}</div>
    </div>
  </article>`).join('')}</div>`;
}

export function renderPlanDiffReport(input: PlanDiffReportInput): string {
  const { plan, state, actualHash, basis, patch } = input;
  const candidateCount = (plan.candidates || []).length;
  const skippedCount = (plan.skipped || []).length;
  const total = candidateCount + skippedCount;
  const diff = parseDiffRows(patch || '');
  const stateLabel = state === 'stale' ? '计划已过期' : '计划与当前 pom 偏离';
  const stateText = state === 'stale'
    ? '计划生成后 pom 被改过；当前 pom 比计划新，插件不会自动覆盖。'
    : '当前 pom 与计划目标不一致；继续应用前需要先确认保留哪一版。';
  const diffTitle = basis === 'plan' ? '当前 pom 与计划目标的差异' : '工作区 pom 改动（旧计划没有目标快照）';
  const basisText = basis === 'plan'
    ? '每组先列计划目标快照，再列当前 pom。'
    : '每组先列 HEAD 里的 pom，再列当前工作区的 pom；这份旧计划没有保存目标快照，只能展示工作区改动。';

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';">
<title>计划差异报告 · ${esc(plan.planId)}</title>
<style>
  :root { color-scheme: light dark; }
  body {
    margin: 0; padding: 22px 26px 40px;
    color: var(--vscode-foreground); background: var(--vscode-editor-background);
    font-family: var(--vscode-font-family); font-size: 13px; line-height: 1.55;
  }
  .top { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; margin-bottom: 18px; }
  h1 { margin: 0 0 4px; font-size: 22px; font-weight: 650; letter-spacing: -.01em; }
  .sub { color: var(--vscode-descriptionForeground); font-size: 12px; }
  .badge {
    flex: none; padding: 3px 9px; border-radius: 999px; font-size: 11px; font-weight: 600;
    color: var(--vscode-editorWarning-foreground, #cca700);
    border: 1px solid var(--vscode-editorWarning-foreground, #cca700);
    background: color-mix(in srgb, var(--vscode-editorWarning-foreground, #cca700) 12%, transparent);
  }
  .summary { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; margin: 16px 0 18px; }
  .card {
    padding: 10px 12px; border: 1px solid var(--vscode-panel-border);
    border-radius: 6px; background: var(--vscode-editorWidget-background);
  }
  .card .k { color: var(--vscode-descriptionForeground); font-size: 11px; margin-bottom: 3px; }
  .card .v { font-size: 17px; font-weight: 650; }
  .card .v.small { font-size: 12px; font-weight: 500; word-break: break-all; }
  .note {
    margin: 0 0 22px; padding: 10px 12px; border-left: 3px solid var(--vscode-editorWarning-foreground, #cca700);
    background: var(--vscode-textBlockQuote-background); border-radius: 0 4px 4px 0;
  }
  h2 { font-size: 15px; margin: 26px 0 8px; font-weight: 650; display: flex; align-items: baseline; gap: 8px; }
  h2 .count { font-size: 11px; font-weight: 500; color: var(--vscode-descriptionForeground); }
  .hint { margin: -2px 0 10px; color: var(--vscode-descriptionForeground); font-size: 12px; }
  .changes, .skips { display: grid; grid-template-columns: repeat(auto-fill, minmax(250px, 1fr)); gap: 9px; }
  .change, .skip {
    min-width: 0; padding: 9px 10px; border: 1px solid var(--vscode-panel-border);
    border-radius: 6px; background: var(--vscode-editorWidget-background);
  }
  .change-top { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; }
  .pkg {
    min-width: 0; font-size: 12px; font-weight: 650; overflow-wrap: anywhere;
  }
  .tag {
    flex: none; display: inline-block; padding: 0 5px; border-radius: 3px;
    font-size: 10px; font-weight: 600; line-height: 16px;
  }
  .tag.cve { color: var(--vscode-textLink-foreground); border: 1px solid var(--vscode-textLink-foreground); }
  .tag.warn { color: var(--vscode-editorWarning-foreground, #cca700); border: 1px solid var(--vscode-editorWarning-foreground, #cca700); }
  .tag.blocked { color: var(--vscode-editorError-foreground, #f85149); border: 1px solid var(--vscode-editorError-foreground, #f85149); }
  .change-flow { display: flex; align-items: baseline; gap: 7px; margin: 7px 0 6px; font-variant-numeric: tabular-nums; }
  .change-flow .from { color: var(--vscode-descriptionForeground); font-size: 12px; }
  .change-flow .arrow { color: var(--vscode-descriptionForeground); font-size: 12px; }
  .change-flow .to { font-size: 15px; font-weight: 650; color: var(--vscode-textLink-foreground); }
  .change-meta { display: flex; flex-wrap: wrap; gap: 4px 10px; color: var(--vscode-descriptionForeground); font-size: 11px; }
  .reason { margin: 7px 0 0; color: var(--vscode-descriptionForeground); font-size: 11.5px; line-height: 1.45; }
  .muted { color: var(--vscode-descriptionForeground); }
  .diff-list { display: flex; flex-direction: column; gap: 9px; }
  .diff-item { border: 1px solid var(--vscode-panel-border); border-radius: 6px; overflow: hidden; }
  .diff-loc {
    padding: 4px 9px; color: var(--vscode-descriptionForeground); font-size: 11px;
    background: var(--vscode-editorWidget-background); border-bottom: 1px solid var(--vscode-panel-border);
    font-variant-numeric: tabular-nums;
  }
  .diff-pair .old, .diff-pair .new {
    padding: 6px 9px; font-family: var(--vscode-editor-font-family, monospace);
    font-size: 11.5px; line-height: 1.45;
  }
  .diff-pair .old { background: var(--vscode-diffEditor-removedLineBackground, rgba(248,81,73,.12)); }
  .diff-pair .new { background: var(--vscode-diffEditor-insertedLineBackground, rgba(63,185,80,.12)); }
  .diff-pair .old span { display: block; white-space: pre-wrap; overflow-wrap: anywhere; color: var(--vscode-gitDecoration-deletedResourceForeground, #f48771); }
  .diff-pair .new span { display: block; white-space: pre-wrap; overflow-wrap: anywhere; color: var(--vscode-gitDecoration-addedResourceForeground, #89d185); }
  .empty { padding: 18px; text-align: center; color: var(--vscode-descriptionForeground); border: 1px dashed var(--vscode-panel-border); border-radius: 6px; }
  @media (max-width: 760px) {
    body { padding: 18px 16px 32px; }
    .summary { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .changes, .skips { grid-template-columns: minmax(0, 1fr); }
  }
</style>
</head>
<body>
  <div class="top">
    <div>
      <h1>计划差异报告</h1>
      <div class="sub">${esc(plan.planId)} · 生成于 ${esc(plan.createdAt)}</div>
    </div>
    <div class="badge">${esc(stateLabel)}</div>
  </div>

  <div class="summary">
    <div class="card"><div class="k">计划项</div><div class="v">${total}</div></div>
    <div class="card"><div class="k">可执行</div><div class="v">${candidateCount}</div></div>
    <div class="card"><div class="k">未纳入</div><div class="v">${skippedCount}</div></div>
    <div class="card"><div class="k">当前 pom</div><div class="v small">${esc(shortHash(actualHash))}</div></div>
  </div>

  <p class="note">${esc(stateText)}</p>

  <h2>计划要求的变更 <span class="count">${candidateCount} 项</span></h2>
  <p class="hint">“计划基线”是生成计划时的版本，“计划目标”是计划准备升级到的版本。</p>
  ${candidateCards(plan)}

  <h2>未纳入计划的项 <span class="count">${skippedCount} 项</span></h2>
  <p class="hint">这些依赖需要人工处理或当前策略不允许自动写入。</p>
  ${skippedCount ? skippedCards(plan) : '<p class="empty">没有未纳入的项。</p>'}

  <h2>${esc(diffTitle)} <span class="count">${diff.length} 处</span></h2>
  <p class="hint">${esc(basisText)}</p>
  ${diffCards(diff)}
</body>
</html>`;
}
