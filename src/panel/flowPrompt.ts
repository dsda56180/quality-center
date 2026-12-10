/**
 * 「复制给 AI 继续」的正文。
 * 以前是一段机器流水：`secrets = defer` / `threshold = exclude` 这种选项 id 直接丢给 AI，
 * 授权范围一个字不提，数字也没说是哪一轮的。AI 拿到只能猜，用户也看不出问题在哪。
 * 现在按「现状 / 我已定的 / 授权范围 / 已确认的决策 / 请按顺序做」五段写，选项一律用当时看到的原话。
 *
 * 单独抽成纯函数：面板只负责收集事实，文案可被脚本直接打印核对，避免“说给用户听的”和“发给 AI 的”两套。
 */
import { isAuthorizationActive, loadAuthorization } from '../authorization';
import { RULE_FAMILY_TABLE } from '../ruleFamilies';

export interface FlowPromptAnswer {
  title: string;
  label: string;
  note?: string;
  /** 定案时间，只写到底哪一刻定的，避免和“AI 又跑了一轮”混淆 */
  at?: string;
}

export interface FlowPromptInput {
  project: string;
  /** 项目根目录：同一台机器上开多个项目时，光有名字 AI 可能认错 */
  projectPath?: string;
  run?: { phase?: string; status?: string; lastTool?: string } | null;
  blockers: string[];
  conditions: string[];
  /** 已接受的风险张数：缓解措施要执行，不能只写“已接受” */
  acceptedRisks?: number;
  answers: FlowPromptAnswer[];
  /** authorizationBriefLines 的输出：授权生效状态 + 放行了哪些族 */
  authLines: string[];
  /** 已经确认、还没执行的决策 */
  decided: { riskId: string; text: string }[];
  /** 已经交付执行过的决策张数 */
  deliveredCount: number;
  /** 已决定保留的族：不写这段，AI 下一轮又会把它们当“未完成”重做一遍 */
  retained?: { id?: string; label?: string; count: number; reason?: string; at?: string }[];
  /** 还没拍板的风险卡 */
  pending: { riskId: string; level?: string; title: string }[];
}

/**
 * 交给 AI 的授权说明：光写“不要替我放行未授权项”没用——AI 不知道哪些族被放行了，
 * 用户也看不出来“明明授权了，为什么一条都没改”。这里把生效/失效、勾了哪些族、各多少项写成人话。
 */
export function authorizationBriefLines(
  root: string,
  items: { kind?: string; id?: string; count?: number }[] | undefined,
  options?: { dependencyManagementAllowed?: boolean }
): string[] {
  const labelOf = (familyId: string): string => {
    if (familyId === 'backlog') {
      return '还没归类的 SpotBugs 规则';
    }
    const family = RULE_FAMILY_TABLE.find((candidate) => candidate.id === familyId);
    return family ? family.label : familyId;
  };
  const countOf = (familyId: string): number =>
    (items ?? [])
      .filter((item) => item.kind === 'rule-family' && String(item.id) === familyId)
      .reduce((sum, item) => sum + Number(item.count ?? 0), 0);
  const withCount = (familyId: string): string => {
    const count = countOf(familyId);
    return `${labelOf(familyId)}${count > 0 ? `（${count} 项）` : ''}`;
  };
  const loaded = loadAuthorization(root);
  if (!loaded.exists) {
    return ['- 这次没有一次性授权：规则族、跨大版本、依赖管理都只能逐项等我确认，不要自行扩权。'];
  }
  const value = loaded.value;
  if (!isAuthorizationActive(loaded) || !value) {
    const why =
      loaded.status === 'consumed'
        ? '已经用完（只对一轮有效，收尾后作废）'
        : loaded.status === 'expired'
          ? '已经过期'
          : loaded.status === 'revoked'
            ? '已被撤销'
            : '不生效';
    return [
      `- 上一份一次性授权${value?.authorizationId ? ` ${value.authorizationId}` : ''}${why}：` +
        '这一轮按「未授权」处理，不要按它扩权，也不要自己重建或改写授权文件。'
    ];
  }
  const accepted = value.static?.families.accepted ?? [];
  const rejected = value.static?.families.rejected ?? [];
  const manualOnly = value.static?.families.manual ?? [];
  const lines = [
    `- 一次性授权 ${value.authorizationId} 生效中（到期 ${String(value.expiresAt).slice(0, 10)}，终态 ${value.terminalPolicy}）；` +
      '只对这一轮有效，不要拿它当长期许可。'
  ];
  if (accepted.length) {
    const total = accepted.reduce((sum, familyId) => sum + countOf(familyId), 0);
    lines.push(
      `- 可以按规则族批量处理（共 ${accepted.length} 族${total > 0 ? `、${total} 项` : ''}）：` +
        `${accepted.map(withCount).join('、')}。` +
        '（这个合计数和上面「可执行项」的差，是上一轮授权下算的旧口径，以 quality_next 为准。）'
    );
  } else {
    // 这正是上一份授权的真实情况：状态是“已签发”，但 static.families 是空的，
    // 所以 AI 一条都不能批量改，只能把 2245 项全部留在报告里。不说这句，用户永远想不通。
    lines.push('- 这份授权没有勾选任何规则族：所以一条都不能批量改，只能逐项等我确认。');
  }
  if (rejected.length) {
    lines.push(`- 我明确不处理的族：${rejected.map(labelOf).join('、')}；不要改，也不要劝我重新授权。`);
  }
  if (manualOnly.length) {
    lines.push(`- 我要求人工判断的族：${manualOnly.map(labelOf).join('、')}；不要自动改，只写进报告。`);
  }
  const crossLine = value.upgrade?.crossLine?.packages ?? [];
  const dm = value.upgrade?.dependencyManagement?.packages ?? [];
  if (crossLine.length || dm.length) {
    // 五十个包名一次性铺满对话框没人看得下去：给前几个 + 总数，完整名单在授权文件里
    const brief = (names: string[], max = 6): string =>
      !names.length ? '无' : names.length <= max ? names.join('、') : `${names.slice(0, max).join('、')} 等 ${names.length} 个`;
    lines.push(
      `- 跨大版本只允许：${brief(crossLine.map((item) => `${item.packageName}@${item.to}`))}；` +
        `dependencyManagement 只允许：${brief(dm.map((item) => item.packageName))}（完整名单在授权文件里）。清单外一律不动。`
    );
    // 授权里列了 DM 名单，不等于打开了全局开关：策略里 allowDependencyManagement 仍是 false 时，
    // 只许这些包写版本覆盖，改 DM 段结构或打开开关都属于越权。
    if (dm.length && !options?.dependencyManagementAllowed) {
      lines.push(
        '- 注意：策略里全局 `allowDependencyManagement` 仍是关的。这 48 个包只允许写版本覆盖，' +
          '不要改 dependencyManagement 的结构，也不要把全局开关打开。'
      );
    }
  }
  return lines;
}

export function buildFlowPrompt(input: FlowPromptInput): string[] {
  const lines: string[] = [
    input.projectPath
      ? `继续质量中心这一轮的流程（项目 ${input.project}，根目录 ${input.projectPath}）。不要重启、不要重装、不要为了「干净」重扫整库。`
      : `继续质量中心这一轮的流程（项目 ${input.project}）。不要重启、不要重装、不要为了「干净」重扫整库。`
  ];
  // 段号按实际出现的段落数往下排：没有“已确认的决策”时不会从「三」直接跳到「五」
  const ORDINAL = ['一', '二', '三', '四', '五', '六'];
  let section = 0;
  const head = (title: string): string => `${ORDINAL[section++] ?? '·'}、${title}`;
  if (input.run) {
    lines.push(
      '',
      head('上一轮留下的状态（数字是上次收尾时的，执行前用 quality_next 取实时值，不要拿这段文字当结论）'),
      `- 阶段 ${input.run.phase ?? '未知'} · ${input.run.status ?? '未知'}` +
        (input.run.lastTool ? ` · 最近工具 ${input.run.lastTool}` : '') +
        '。'
    );
  }
  if (input.blockers.length) {
    lines.push(`- 收尾阻断 ${input.blockers.length} 项：`);
    input.blockers.forEach((item, i) => lines.push(`  ${i + 1}) ${item}`));
  }
  if (input.conditions.length) {
    // 条件原样照抄会带出旧数字（比如那条重复计入的 2197），还会把已经定过的事再说一遍。
    // 这里只报条数和位置，细节让 AI 按需读报告。
    lines.push(
      `- 另有 ${input.conditions.length} 条已登记的条件（不阻塞）：细节在 .quality-center/final-report.md 的 readiness 里；` +
        '里面若有旧数字，一律以 quality_next 的实时结果为准。'
    );
  }
  if (input.acceptedRisks) {
    lines.push(
      `- 已经接受的风险 ${input.acceptedRisks} 张：按风险卡里写的缓解措施执行，验证证据留在报告里；` +
        '不要再问我要不要接受，也不要因为“已接受”就不做缓解。'
    );
  }
  if (input.answers.length) {
    lines.push('', head('我这一轮已经定的（同一份也写在 .quality-center/gate-answers.json，别再问我一遍）'));
    input.answers.forEach((answer) => {
      lines.push(
        `- ${answer.title} → ${answer.label}` +
          (answer.note ? `（${answer.note}）` : '') +
          (answer.at ? `（${answer.at} 定案）` : '')
      );
    });
  }
  if (input.retained && input.retained.length) {
    const total = input.retained.reduce((sum, item) => sum + item.count, 0);
    lines.push(
      '',
      head('已经决定保留、不要再改的（这是定案，不是漏项）'),
      `- 合计 ${total} 项：` +
        input.retained
          .map((item) => {
            const family = item.id ? RULE_FAMILY_TABLE.find((candidate) => candidate.id === item.id) : undefined;
            const label = item.label || family?.label || item.id || '未命名';
            return `${label} ${item.count} 项${item.at ? `（${item.at} 定案）` : ''}`;
          })
          .join('、') +
        '。',
      '- 依据与撤销入口在 .quality-center/retention-decisions.json；不要把它们算进“可执行未处理”，也不要为了把数字清零而重做。',
      '- 只有我明确撤销某一族之后，才重新按新授权处理。'
    );
  }
  if (input.authLines.length) {
    lines.push('', head('授权范围（决定你能批量改什么）'), ...input.authLines);
  }
  if (input.decided.length || input.deliveredCount) {
    lines.push('', head('决策：已确认的、以及已经执行过的'));
    input.decided.forEach((item) => lines.push(`- ${item.riskId}：${item.text}`));
    if (input.deliveredCount) {
      lines.push(`- 另有 ${input.deliveredCount} 张决策已经交付并执行过，不要重复执行。`);
    }
  }
  if (input.pending.length) {
    lines.push('', `还没拍板的风险卡（${input.pending.length} 张，先别动，等我选）`);
    input.pending.forEach((risk) =>
      lines.push(`- ${risk.riskId}${risk.level ? `（${risk.level}）` : ''}：${risk.title}`)
    );
  }
  lines.push(
    '',
    head('请按这个顺序做'),
    '1) 先调 quality_next 拿当前阶段、可执行项和策略，核对上面的数字有没有变；变了以工具为准，不要在回答里沿用旧数字。',
    '2) 只处理授权范围内的项，按规则族批量改；每族报「改了多少文件、多少项、还剩多少」，没被授权的族一格都别动。已决定保留的项跳过。',
    '3) 改完跑 verify 和 quality_finalize，把新的 readiness 摆出来（通过/阻断/条件各几项），账本看 .quality-center/ledger.json。',
    '4) 只有还必须我拍板的事，用带选项的问题直接问我（每条 2-3 个选项，允许一句备注）；不要输出「需要你决定的下一步」这类清单报告。',
    '5) 不要替我放行未授权项，不要跳过 verify 和收尾，不要把没改过的项说成已修。',
    '6) 结论按证据写：还有阻断就是「未通过」，只剩条件就是「有条件通过」，不要自行升级成「已通过」「可上线」。'
  );
  return lines;
}
