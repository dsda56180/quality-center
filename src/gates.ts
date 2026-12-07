import * as fs from 'fs';
import * as path from 'path';

/**
 * 「下一步」的结构化问题。
 *
 * 以前侧栏把 readiness.blockers / conditions 拼成几句话给用户看，AI 那边也只拿到同样的陈述句，
 * 于是两边都在“复述结论”，用户没法回答、AI 只能停下写报告。
 * 这里把「只有人能定的那几件事」变成带选项的问题对象：
 * 面板按 ask 渲染成可点的选项，答案落到 gate-answers.json，AI 下一轮直接读，不必再问一遍。
 */
export interface GateOption {
  id: string;
  label: string;
  detail: string;
}

export interface GateAsk {
  id: string;
  title: string;
  hint: string;
  options: GateOption[];
  allowNote: boolean;
  /** 备注框占位文字：每个问题的例子不一样，别让用户猜该写什么 */
  notePlaceholder?: string;
  /** 需要在别的页面完成的（决策页 / 授权页），面板给一个跳转入口而不是选项 */
  open?: 'decisions' | 'authorization';
  /**
   * 数字的构成：只给“3131 项”用户没法核对，也不知道为什么算人工。
   * 每行给类别、条数、原因和具体规则，面板直接摊开。
   */
  breakdown?: {
    label: string;
    count: number;
    why: string;
    rules?: { rule: string; count: number }[];
    open?: 'decisions' | 'authorization';
  }[];
}

export interface GateAnswer {
  optionId: string;
  note?: string;
  at: string;
}

export type GateAnswerMap = Record<string, GateAnswer>;

const ANSWERS_FILE = 'gate-answers.json';

function answersPath(root: string): string {
  return path.join(root, '.quality-center', ANSWERS_FILE);
}

export function readGateAnswers(root: string): GateAnswerMap {
  try {
    const raw = fs.readFileSync(answersPath(root), 'utf8');
    const parsed = JSON.parse(raw) as { answers?: GateAnswerMap };
    return parsed && parsed.answers ? parsed.answers : {};
  } catch {
    return {};
  }
}

export function writeGateAnswer(root: string, askId: string, optionId: string, note?: string): GateAnswerMap {
  const answers = readGateAnswers(root);
  const trimmed = (note ?? '').trim();
  if (!optionId && !trimmed) {
    delete answers[askId];
  } else {
    answers[askId] = { optionId, at: new Date().toISOString(), ...(trimmed ? { note: trimmed } : {}) };
  }
  const file = answersPath(root);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify({ schemaVersion: '1', answers }, null, 2)}\n`, 'utf8');
  return answers;
}

/** 只丢掉“选项已经不适用”的答案；问题这轮没出现要保留——那是项目级决定，下次出现仍是已定案 */
export function pruneAnswers(asks: GateAsk[], answers: GateAnswerMap): GateAnswerMap {
  const alive: GateAnswerMap = {};
  const byId = new Map(asks.map((ask) => [ask.id, ask]));
  for (const [id, answer] of Object.entries(answers)) {
    const ask = byId.get(id);
    if (!ask || ask.options.length === 0) {
      alive[id] = answer;
      continue;
    }
    if (answer.optionId && !ask.options.some((option) => option.id === answer.optionId)) {
      // 选项本身没了（规则改了），旧答案作废，重新问
      continue;
    }
    if (answer.optionId || (answer.note ?? '').trim()) {
      alive[id] = answer;
    }
  }
  return alive;
}

/**
 * 把 blockers / conditions 里「只有人能定」的项摊成问题。顺序固定，方便用户形成肌肉记忆：
 * 风险卡 → 密钥 → 构建门禁 → 一次性授权 → 发布策略阈值 → 计划过期。
 */
export function buildGateAsks(input: {
  readiness?: { blockers?: string[]; conditions?: string[] };
  auth?: { active?: boolean };
  planStale?: boolean;
  pendingRisks?: number;
  /** 收尾算出来的“人工判断”账：总数、允许上限、逐类构成 */
  manual?: {
    count: number;
    limit: number;
    /** 口径修正说明：例如旧报告把可执行族重复算进人工，已从总数里剔除 */
    note?: string;
    breakdown?: {
      label: string;
      count: number;
      why: string;
      rules?: { rule: string; count: number }[];
      open?: 'decisions' | 'authorization';
    }[];
  };
}): GateAsk[] {
  const asks: GateAsk[] = [];
  const blockers = input.readiness?.blockers ?? [];
  const conditions = input.readiness?.conditions ?? [];
  const lines = [...blockers, ...conditions];

  if (input.pendingRisks && input.pendingRisks > 0) {
    asks.push({
      id: 'risk-pending',
      title: `风险卡：还有 ${input.pendingRisks} 张没拍板`,
      hint: '每张卡选一个方案就等于确认，AI 不会替你选。',
      options: [],
      allowNote: false,
      open: 'decisions'
    });
  }

  const secretLine = blockers.find((line) => /密钥|secret/i.test(String(line)));
  if (secretLine) {
    const count = String(secretLine).match(/[0-9]+/);
    asks.push({
      id: 'secrets',
      title: '密钥轮换：' + (count ? `还有 ${count[0]} 项未轮换/清理` : String(secretLine).replace('仍有', '').trim()),
      hint: '原值绝不进对话；轮换本身要在签发系统侧做，这里只定「代码怎么引用新值」。',
      allowNote: true,
      notePlaceholder: '变量名，例如 QC_DB_PASSWORD（不要贴原值）',
      options: [
        { id: 'env', label: '环境变量引用', detail: '改成 ${ENV_NAME} 占位，部署侧注入；备注里写变量名' },
        { id: 'config-center', label: '配置中心 key', detail: '改成配置中心 key，由配置中心下发；备注里写 key 前缀' },
        { id: 'defer', label: '只报告，不改引用', detail: '不改引用，未轮换项写进终态报告与 carryover' }
      ]
    });
  }

  const buildLine = blockers.find((line) => /构建|package|测试项|InvalidTestClass|测试/.test(String(line)));
  if (buildLine) {
    asks.push({
      id: 'build-gate',
      title: '构建门禁：' + String(buildLine),
      hint: 'AI 不会自己归因，选哪条它就走哪条；备注里可以点名先修哪个测试类。',
      allowNote: true,
      notePlaceholder: '先修哪个测试类，例如 InvalidTestClass',
      options: [
        { id: 'ci', label: '归为 CI/profile 环境依赖', detail: '本地 package 不含测试，测试在 CI 跑；报告里登记为该门禁口径' },
        { id: 'fix', label: '逐个定位真实缺陷', detail: '按失败用例逐个修到 package 通过；备注写优先修的类名' },
        { id: 'defer', label: '不修，只记录', detail: '构建失败写进报告，不允许出“可上线”结论' }
      ]
    });
  }

  const authRequired = lines.some((line) => /待授权|未授权|authorization[.]json|授权范围/.test(String(line)));
  if (authRequired && !input.auth?.active) {
    asks.push({
      id: 'auth',
      title: '一次性授权：authorization.json 还没生成',
      hint: '授权后 AI 才能按规则族批量处理；不授权它只能停在闸门或写进报告。',
      allowNote: false,
      options: [
        { id: 'deny', label: '不授权，写进报告', detail: '未授权项保留为条件项，写进终态报告，不声称已修' }
      ],
      open: 'authorization'
    });
  }

  const thresholdLine = conditions.find((line) => /人工判断|范围决策|明确排除/.test(String(line)));
  const manual = input.manual;
  if (thresholdLine || (manual && manual.count > manual.limit)) {
    // 原文是「人工判断 3131 项，超过发布策略阈值 0，最高只能到 conditional」——术语堆在一起没人看得懂，
    // 更糟的是它只给总数：用户不知道这 3131 是什么、为什么人工、从哪来的。
    // 这里给出可核对的构成，并把“上限”翻译成人力预算。
    const numbers = String(thresholdLine ?? '').match(/[0-9]+/g) || [];
    const manualCount = String(manual ? manual.count : numbers[0] ?? '');
    const limit = String(manual ? manual.limit : numbers[1] ?? '');
    const breakdown = (manual?.breakdown ?? []).filter((row) => row.count > 0);
    const lead = breakdown
      .slice(0, 3)
      .map((row) => `${row.label} ${row.count}`)
      .join('、');
    asks.push({
      id: 'threshold',
      title: `发布策略：${manualCount} 项没法自动改，允许上限 ${limit}`,
      hint:
        (breakdown.length > 1 && lead ? `${manualCount} 项不是一类东西：${lead}${breakdown.length > 3 ? ' 等' : ''}。下面逐类列了为什么。` : '') +
        `「允许上限」是发布策略给的人力预算（release-policy.json 的 maxManualItems），现在是 ${limit}；超了就只能给 conditional。` +
        (manual?.note ? `${manual.note}` : ''),
      allowNote: true,
      notePlaceholder: '放宽理由 / 排除口径，例如 只处理 P0、P1',
      ...(breakdown.length ? { breakdown } : {}),
      options: [
        { id: 'relax', label: '放宽上限（上线前人工过一遍）', detail: '改 release-policy.json 的人工项上限并写明理由；这些项仍要在上线前人工确认并留记录' },
        { id: 'exclude', label: '明确排除在本次范围外', detail: '登记为范围外条件，不声称已修；发布结论保持 conditional，报告里写清排除口径' }
      ]
    });
  }

  if (input.planStale) {
    asks.push({
      id: 'plan-stale',
      title: '升级计划已过期（pom 已改）',
      hint: '重算是重规划（基线按新 pom 重算），不是回滚。',
      allowNote: false,
      options: [
        { id: 'replan', label: '先重算计划', detail: 'quality_upgrade_plan(replace=true) 后继续' },
        { id: 'keep', label: '沿用旧计划（不重算）', detail: '不重算，但要按丢弃的进度重新核对，不能报“已全部生效”' }
      ]
    });
  }

  return asks;
}

/** 复制给 AI 的答复：只给选择结果 + 落地文件，不粘整份报告 */
export function buildGatePrompt(asks: GateAsk[], answers: GateAnswerMap): string {
  const answered = asks.filter((ask) => answers[ask.id] && (ask.options.length > 0 || (answers[ask.id].note ?? '').trim()));
  const missing = asks.filter((ask) => ask.options.length > 0 && !answers[ask.id]);
  const lines: string[] = [];
  lines.push(answered.length > 0 ? '已就「下一步」逐条作答，请按选择继续，不要再复述问题：' : '「下一步」还没有作答，先只做只读复盘。');
  for (const ask of answered) {
    const answer = answers[ask.id];
    const option = ask.options.find((item) => item.id === answer.optionId);
    lines.push(`- ${ask.title} → ${option ? option.label : '只写了备注'}${answer.note ? `（${answer.note}）` : ''}`);
  }
  if (missing.length > 0) {
    lines.push(`仍未答：${missing.map((ask) => ask.title).join('；')}`);
  }
  lines.push('答案同时写在 .quality-center/gate-answers.json：这些是项目级决定，跨轮次有效，按它执行、不要再问同一件事；只有答案被改掉或删掉才重新问。按它执行到收尾；只有出现新的、必须我决定的问题才停下来问，不要再输出整份“需要你决定的下一步”。');
  return lines.join('\n');
}

