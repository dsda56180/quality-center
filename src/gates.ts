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
  /** 只写了备注、没选做法：不能当成已定案，否则 finalize 读不到做法又假装已经答了 */
  noteOnly?: boolean;
}

export type GateAnswerMap = Record<string, GateAnswer>;

const ANSWERS_FILE = 'gate-answers.json';

function answersPath(root: string): string {
  return path.join(root, '.quality-center', ANSWERS_FILE);
}

/** 「这批答复交付给 AI 了吗」的记账：答完不复制，AI 就不会按它执行，面板得说清这句 */
export interface GateDelivery {
  at: string;
  ids: string[];
}

interface AnswersFile {
  schemaVersion?: string;
  answers?: GateAnswerMap;
  delivered?: GateDelivery;
}

function readAnswersFile(root: string): AnswersFile {
  try {
    const raw = fs.readFileSync(answersPath(root), 'utf8');
    const parsed = JSON.parse(raw) as AnswersFile;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function readGateAnswers(root: string): GateAnswerMap {
  const parsed = readAnswersFile(root);
  return parsed.answers ?? {};
}

export function readGateDelivery(root: string): GateDelivery | undefined {
  const delivered = readAnswersFile(root).delivered;
  return delivered && typeof delivered.at === 'string' && Array.isArray(delivered.ids) ? delivered : undefined;
}

/**
 * 复制给 AI 之后记账。
 * 记账的意义：用户下次打开面板时，能分清「已经交给 AI、AI 也跑过一轮」和「只在面板上选过、还没交出去」——
 * 以前两种情况长得一模一样，用户只能怀疑面板没动、或者怀疑 AI 没读。
 */
export function markGateDelivered(root: string, ids: string[]): void {
  const file = answersPath(root);
  const parsed = readAnswersFile(root);
  const payload: AnswersFile = {
    schemaVersion: '1',
    answers: parsed.answers ?? {},
    delivered: ids.length ? { at: new Date().toISOString(), ids: [...new Set(ids)].sort() } : undefined
  };
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  } catch {
    // 记账失败不影响剪贴板本身：只影响面板能不能显示“已交付”，不阻塞用户
  }
}

export function writeGateAnswer(root: string, askId: string, optionId: string, note?: string): GateAnswerMap {
  const answers = readGateAnswers(root);
  const trimmed = (note ?? '').trim();
  if (!optionId && !trimmed) {
    delete answers[askId];
  } else if (!optionId) {
    // 只有备注不算“选了做法”，但也不能丢：面板要能提示“你只写了备注，没选做法”
    answers[askId] = { optionId: '', at: new Date().toISOString(), note: trimmed, noteOnly: true };
  } else {
    answers[askId] = { optionId, at: new Date().toISOString(), ...(trimmed ? { note: trimmed } : {}) };
  }
  const file = answersPath(root);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // 答案一改，上一次“已交付”就作废：不然面板会拿旧答复当已交付，AI 拿到的还是上一版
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
  /** exists/status 用来区分「从没授权」和「上一份已经用完/过期」，不许一律说成「还没生成」 */
  auth?: { exists?: boolean; active?: boolean; status?: string; authorizationId?: string; expiresAt?: string };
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
        { id: 'env', label: '改成读环境变量', detail: '代码里用环境变量占位（部署时注入），备注写变量名' },
        { id: 'config-center', label: '改成读配置中心', detail: '代码里用配置中心的 key，部署时下发；备注写 key 前缀' },
        { id: 'defer', label: '只报告，不改引用', detail: '代码先不动，未轮换的项写进终态报告和遗留清单' }
      ]
    });
  }

  const buildLine = blockers.find((line) => /构建|package|测试项|InvalidTestClass|测试/.test(String(line)));
  if (buildLine) {
    asks.push({
      id: 'build-gate',
      title: '构建门禁：' + String(buildLine),
      hint: 'AI 不会自己归因，选哪条它就走哪条；备注里可以点名先修哪个测试类。只写备注不选做法，等于没定。',
      allowNote: true,
      notePlaceholder: '先修哪个测试类，例如 InvalidTestClass',
      options: [
        { id: 'uat', label: '改到 UAT 环境验证', detail: '本地不追 package 通过；由 UAT 出具构建+冒烟记录，报告里注明这个口径' },
        { id: 'ci', label: '归为 CI/环境差异', detail: '本地 package 不含测试，测试其实在 CI 跑；报告里注明这个口径' },
        { id: 'fix', label: '逐个定位真实缺陷', detail: '按失败用例逐个修到 package 通过；备注写优先修的类名' },
        { id: 'defer', label: '不修，只记录', detail: '构建失败写进报告，不允许出“可上线”结论' }
      ]
    });
  }

  const authRequired = lines.some((line) => /待授权|未授权|authorization[.]json|授权范围/.test(String(line)));
  if (authRequired && !input.auth?.active) {
    // 以前不管文件在不在都写「authorization.json 还没生成」，可它明明已经签发并被这一轮用掉了（status=consumed）。
    // 用户看到的就是自相矛盾：AI 已经按授权跑完一轮，面板还在让他去生成授权文件。
    const auth = input.auth;
    const status = auth?.exists ? String(auth.status ?? '') : 'missing';
    const id = auth?.authorizationId ? `（${auth.authorizationId}）` : '';
    const title =
      status === 'missing'
        ? '一次性授权：还没有授权'
        : status === 'consumed'
          ? '一次性授权：上一份已用完，要继续得重新授权'
          : status === 'expired'
            ? '一次性授权：上一份已过期，要重新授权'
            : '一次性授权：上一份已失效，要重新授权';
    const hint =
      status === 'missing'
        ? '授权后 AI 才能按规则族批量处理；不授权它只能停在闸门或写进报告。'
        : status === 'consumed'
          ? `这轮 AI 用的是 ${String(auth?.authorizationId ?? '上一份授权')}，只用一轮，收尾后自动作废。要继续按规则族批量改，得再授权一次；不授权，剩下的项只能写进报告。`
          : `上一份授权${id}已经不生效${auth?.expiresAt ? `（有效期到 ${String(auth.expiresAt).slice(0, 10)}）` : ''}；要继续按规则族批量改，得重新授权。`;
    asks.push({
      id: 'auth',
      title,
      hint,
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
      title: `发布策略：有 ${manualCount} 项要人工判断，允许遗留 ${limit} 项`,
      hint:
        (breakdown.length > 1 && lead ? `这 ${manualCount} 项分几类，下面逐类写了是什么、为什么不能自动改：${lead}${breakdown.length > 3 ? ' 等' : ''}。` : '') +
        `「允许遗留」= 发布时最多能带多少项已知问题，现在设的是 ${limit} 项；超过，这次结论只能写「有条件通过」。` +
        (manual?.note ? `${manual.note}` : ''),
      allowNote: true,
      notePlaceholder: '理由 / 排除口径，例如 只处理 P0、P1，其余登记遗留',
      ...(breakdown.length ? { breakdown } : {}),
      options: [
        { id: 'relax', label: '允许带着这些已知问题发布', detail: '把上限改到能覆盖这些项，并在备注写理由；发布前仍要人工过一遍并留记录' },
        { id: 'exclude', label: '把这些项排除在本次范围外', detail: '登记为范围外条件，不声称已修；发布会标成「有条件通过」，报告里写清排除口径' }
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
  // 「只写了备注」不等于作答：做法没选，AI 无法据此执行。以前把它算进“已答”，
  // 于是复制出去的正文说“我已定的”，执行的 AI 却只能猜（nfdh 的 build-gate 就是这样卡住的）。
  const isDecided = (ask: GateAsk): boolean => {
    const answer = answers[ask.id];
    if (!answer) {
      return false;
    }
    if (ask.options.length === 0) {
      return Boolean((answer.note ?? '').trim());
    }
    return Boolean((answer.optionId ?? '').trim());
  };
  const answered = asks.filter((ask) => isDecided(ask));
  const noteOnly = asks.filter((ask) => Boolean(answers[ask.id]) && !isDecided(ask));
  const missing = asks.filter((ask) => ask.options.length > 0 && !answers[ask.id]);
  const lines: string[] = [];
  lines.push(
    answered.length > 0
      ? '已就「下一步」逐条作答，请按选择继续，不要再复述问题：'
      : '「下一步」还没有作答，先只做只读复盘。'
  );
  for (const ask of answered) {
    const answer = answers[ask.id];
    const option = ask.options.find((item) => item.id === answer.optionId);
    lines.push(`- ${ask.title} → ${option ? option.label : '已确认'}${answer.note ? `（${answer.note}）` : ''}`);
  }
  if (noteOnly.length > 0) {
    lines.push(
      `只写了备注、做法还没定（不要当成已定案，也别自己选一个）：${noteOnly
        .map((ask) => `${ask.title}${(answers[ask.id].note ?? '').trim() ? `（备注：${(answers[ask.id].note ?? '').trim()}）` : ''}`)
        .join('；')}`
    );
  }
  if (missing.length > 0) {
    lines.push(`仍未答：${missing.map((ask) => ask.title).join('；')}`);
  }
  lines.push('答案同时写在 .quality-center/gate-answers.json：这些是项目级决定，跨轮次有效，按它执行、不要再问同一件事；只有答案被改掉或删掉才重新问。按它执行到收尾；只有出现新的、必须我决定的问题才停下来问，不要再输出整份“需要你决定的下一步”。');
  return lines.join('\n');
}

