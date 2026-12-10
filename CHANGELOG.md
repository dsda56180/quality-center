# Changelog

## 0.32.77

本轮把 nfdh 现场剩下的“还会说两遍/还会算两遍”的地方收口，并让 AI 侧拿到的数字第一次与面板完全同源：

- **`quality_next` / `quality_status` 直接回传账本摘要**（`ledger`）：`actionable / awaiting / manual / retained / informational`、`byFamily`（只列还有欠账的族）、`retainedFamilies`（带依据与复核期限）、`backlog`。以前只给一句“仍有 N 项”，AI 只能拿扫描总数去减，减错就会把已决定保留的 1132 项重新算成未处理。`quality_next` 另带 `gate`（当前作答快照）。
- **「只写了备注」不再算已定案**（三处同一判定）：面板 `askDecided()` 只认 `optionId`；只写备注的项留在“等你定”，并单独一行提示「其中 N 项只写了备注、做法还没选」，备注会带给 AI 但不替它选做法；设置页对这类项不再打「已定案」，改写「只写了备注、做法还没选」。
- **复制给 AI 的正文同步修正**：只写备注的项不再混进“我已定的”，改为单独一段「只写了备注、做法还没定（不要当成已定案，也别自己选一个）」。nfdh 的构建门禁（备注“采用uat环境进行验证”却未选做法）现在会被如实呈现。
- **扫描基线支持逐规则对比**：`scan-digest.json`/`scan-baseline.json` 增加 `rules`（`来源:规则 → 条数`），`quality_scan(delta=true)` 输出 `delta.byRule`（基线优先，取变化最大的 15 条）。旧基线没有这项时明确回“做不到逐规则”，不拿总数变化冒充规则结论。
- **「已接受风险」补齐入口**：设置页新增「已接受风险：N 张签字信息不全」卡片，列出每张卡缺「缓解措施 / 到期日」，并给「去决策页补齐」按钮。补齐不要求重新决定接受与否。
- **信息项单列口径**：面板流程行复扫数后面直接写「（信息项 N 不计入）」，避免把接口清单 834 条当成还欠着的问题。
- `verify:ledger` 增加摘要一致性断言（摘要各项必须等于账本）；`verify:panel` 增加 `gateNoteOnlyNotDecided`（三处判定缺一不可）。
- 文档同步：`docs/TASK-LIST.md` 第 8 波（T68–T81）与 `docs/OPTIMIZATION-PLAN.md` §16.22（一本账与面板一致性）。

## 0.32.76

侧栏“一直显示在加载 / 点「去设置」没新页面”，按三条链路一起修，不再靠猜：

- **点「去设置」/「去授权」/「去决策」改用第一编辑组打开并抢焦点**。以前是 `ViewColumn.Active` + `preserveFocus: true`：侧栏有焦点时新页可能落在看不见的组里、或干脆不浮上来，观感就是“点了没反应”。现在固定 `ViewColumn.One` 且 `reveal(One, false)`，一定在编辑区弹出并落到前台。
- 打开动作全程有日志：`打开「需要你决定」页：项目名` → `「需要你决定」页已显示`；失败会写 `打开「需要你决定」页失败：<原文>` 并弹一次错误提示，不再静默。
- **新增命令兜底**：`质量中心：打开「需要你决定」页（侧栏进不去时用这个）`，命令面板可直接进，不依赖侧栏消息通道。
- **面板自检条**：HTML 里烤上版本号（`data-qc-version`）。扩展推送状态时带上自己的版本，两边不一致就在面板顶部直说「面板还是旧版 vX，扩展已是 vY，执行『重新加载窗口』」，同时写日志并弹一次提醒——以后“界面和你说的不一样”一眼可辨。
- **脚本异常不再静默**：`window.onerror` / `unhandledrejection` 会把错误原文画在面板顶部并回报扩展日志；每秒重绘也不会再因为一次异常就整块停住（这正是“一直像在加载”的成因之一）。
- `acquireVsCodeApi()` 失败不再让整页脚本崩掉（有替身），裸预览环境也能看到界面。
- 静态校验新增 `panelSelfCheck`、`editorPageOpensVisible`。

## 0.32.75

- **面板不再可能整块空白**：`resolveWebviewView` 里任何一步抛错，以前会导致 `webview.html` 永远没被赋值——界面一片空白、一直转圈，日志里也查不出原因。现在整段兜住：出错就把「兜底页 + 原始错误原文」直接画进侧栏，同时写进「质量中心」输出日志（`面板渲染失败：…`）。
- `push()` 外面加了一层保护（原实现改名 `pushNow`）：侧栏数据拼装出错只记一条 `面板数据刷新失败：…`，界面维持上一次的内容，不会把面板打空。
- 正常打开时也记一条 `面板已打开（项目名）`，以后判断“到底是没解析、还是解析了但渲染错”不用再猜。
- 静态校验新增 `panelErrorFallback`。

## 0.32.74

- **「去设置」改成常驻入口**。以前它只在该页还有待定项时才出现，三个决策答完就整条消失了——而那里恰好放着「已决定保留」清单（可撤销）、待授权范围、已接受风险，用户于是再也进不去。现在主面板操作栏里始终有一条 `去设置`（有待定项时显示 `去设置 · N 项待定`）。
- 设置页在**没有待定项**时不再装成“需要你决定”：标题改 `已定案的内容`，去掉「保存这些选择 / 保存并复制给 AI」（没有东西可存），只留 `关掉本页`，正文写明“这里只有已定案内容”。
- 面板静态校验加 `gateEntryAlwaysPresent`，防止以后再被“没待定项就隐藏入口”的写法退回去。

## 0.32.73

- 侧栏「流程」卡的静态修复行补上保留数：`人工 940 · 已保留 1132`。以前只有 940，用户看不出另外 1132 项是“你已决定保留”，还是会以为全是欠账。
- **同一件构建事实只留一句话**：有收尾报告时，顶部消息栏不再用「构建发现 pom 已偏离活动计划」这套旧措辞再说一遍，统一由报告里的「构建证据已过期（构建于 ⋯，之后又变过）」表达，避免同一屏两句话、两个说法。
- 说明位置关系：`已决定保留` 的可见列表与撤销按钮在「去设置 · 需要你决定」页底部（主面板只报数）；主面板那行数字由账本实时刷新。

## 0.32.72

- 「去设置 · 需要你决定」页新增**「已决定保留」卡片**：按族列出保留数与依据（定案时间、复核期限），每条带「撤销保留」按钮。以前保留只能靠 AI 或命令行改 JSON，用户看不见、也撤不了。
- 撤销即刻重算账本：面板 `push` 时若 `retention-decisions.json` / `rule-family-decisions.json` / `issues.json` 比 `ledger.json` 新，就按同一套 `buildLedger` 重写账本（只写 `ledger.json`，不碰报告、不消耗授权）。
- 侧栏「已决定保留」这个数改为读账本实时值；账本比报告新时明确补一句「保留决定刚改过，其余数字要等下一次收尾才刷新」，不让一个数假装全部实时。
- 撤销后的提示写清后果：这些项会重新算作可执行或待人工，数字等下一次收尾刷新。

## 0.32.71

- AI 指令（`agentPrompt.ts`）跟随新模型：完成契约第 5 条改为先读 `.quality-center/ledger.json`；用户说“这族剩下的不动 / 只修某类”时调用 `quality_retain` 登记保留，不许悄悄放弃也不许每轮再问。
- 第 9 条补两条硬约束：`verdict=blocked` 不是工具失败（`executed=true`），按 `nextActions` 处理阻断、禁止原地重试；`quality_retain` 必须写依据，撤销走 `action=revoke`，不许用改源码的方式“让账本好看”。

## 0.32.70

- **新增「一本账」（`src/ledger.ts`，落盘 `.quality-center/ledger.json`）**：可执行、待授权、人工、已决定保留、信息项只算一次，finalize / 面板 / 复制给 AI 的正文 / 报告都读同一份。以前四处各算一套，任何一处漏了「已决定保留」就会把同样的项重新算成“可执行未处理”——nfdh 那 1010 项反复把项目钉在 blocked，原因就在这里。
- **「决定保留」升为一等公民**（不再只有 accepted / manual / rejected 三档）：
  - 新增 MCP 工具 `quality_retain`（scope = family / rule / location），写入 `.quality-center/retention-decisions.json`；拒绝空泛依据（少于 6 个字），未知族名不落盘
  - 保留带依据、定案人、时间和复核期限（默认 6 个月）；到期自动回到可执行，保留不会变成永久豁免；`action=revoke` 可撤销
  - `rejected`（整族不做）不再被算成“人工判断”，改为保留——它本来就不是待办
  - 报告新增「已决定保留」一栏：按族列保留数 + 依据 + 定案时间，并写明“不计入未完成”
- **结论与调用成败分开**：`quality_finalize` 以前把“本轮 blocked”当 `isError` 返回，AI 以为工具挂了，nfdh 上重试了 30 次。现在返回 `executed` / `verdict` / `gate.meaning`，只有“没扫描、扫完又改了代码、队列没清”这类没产出结论的情况才算失败；文案明确写「blocked 是没通过，不是工具失败，不要重试同一调用」
- **证据有效期**：构建早于本轮扫描或 pom 已变时，阻断从「构建未通过」改成「构建证据已过期（构建于 ⋯，之后又变过）」，并给出重新 `quality_build` 的动作，不再拿旧日志当本轮结论
- **决策必须落地**：`gate-answers.json` 以前允许只写备注（`optionId` 为空），finalize 读不到做法又假装已经答了（nfdh 的 `build-gate` 就是这样丢了「采用 UAT 验证」这个决定）。现在只写备注会标 `noteOnly`；`build-gate` 增加一等选项「改到 UAT 环境验证」，选中后构建阻断降级为条件「本机没有构建证据，上线前必须补 UAT 的通过记录」
- **已接受风险不会被悄悄回滚**：读 `accepted-risks.json` 时以前会重新走严格校验，缺到期日就退回 `pending`，于是 14 张已签字的风险每轮都显示“待接受”，P0 阻断永远消不掉。现在历史记录按宽松口径读：仍是已接受，只标 `incomplete`，条件是「补齐缓解/到期日即可，不用重新决定」
- 面板收尾卡增加「已决定保留 N 项（你定过不再改，不算未完成）」；复制给 AI 的正文新增一段「已经决定保留、不要再改的」，并让第 2、3 步指向 `ledger.json`
- 新增 `scripts/check-ledger.cjs`（`npm run verify:ledger`，已并入 `verify:all`）：守恒（各档合计 = 扫描条数）、保留抑制可执行、撤销回到可执行、到期自动失效、空依据被拒、未知族名被拒

## 0.32.69

- 复制给 AI 的正文再补四处容易误事的地方：
  - 带上项目根目录（`D:\Idea_workspace\nfdh-unattended-backend`），开了多个项目时 AI 不会认错
  - 定案时间改成 `12-07 17:44`（`12/07` 容易被读成 7 月 12 日）
  - 已接受的风险写明张数，并要求「按风险卡里的缓解措施执行、留验证证据」——不能因为“已接受”就不做缓解
  - 授权里列了 dependencyManagement 名单时补一句：策略里全局 `allowDependencyManagement` 仍是关的，这些包只许写版本覆盖，不许改结构或打开开关
- 授权合计数（2178）与收尾里「可执行项」（2245）口径不一致时，正文直接说明这是上一轮授权下算的旧口径、以 `quality_next` 为准，不再让两个数字互相打脸
- 结尾加一条硬约束：结论按证据写，有阻断就是「未通过」、只剩条件就是「有条件通过」，不许自行升级成「已通过」「可上线」
- `check-panel-html` 的 `flowPromptSpeaksHuman` 追加 `allowDependencyManagement` 与「有条件通过」断言

## 0.32.68

- 「复制给 AI 继续」的正文重写：以前是 `secrets = defer` / `threshold = exclude` 这种内部选项 id + 一串没人解释的阻断，AI 只能猜、用户也看不出所以然。现在分五段：
  1. **上一轮留下的状态**——阶段/状态/最近工具，收尾阻断逐条；条件只报条数并指到 `final-report.md`（避免把报告里那条重复计入的旧数字再抄一遍）
  2. **我这一轮已经定的**——用你当时点的那句话（`只报告，不改引用`、`把这些项排除在本次范围外`），带定案时间；只写备注的项直接显示备注内容，不再输出「只写了备注」
  3. **授权范围**——授权 id、到期、终态；放行了哪几族、各多少项、合计多少项（中文族名，不是 `SPOTBUGS_*` 这种 id）；哪些族你要求人工判断；跨大版本/依赖管理只写前几个 + 总数（以前 48 个包名一次铺满对话框）
  4. **决策**——已确认待执行的、已经交付执行过的
  5. **请按这个顺序做**——先 `quality_next` 取实时数字（明确说“别拿这段文字当结论”）、只在授权范围内按族批量改并逐族报数、改完跑 verify 与 `quality_finalize`、只把真正需要拍板的事用带选项的问题问、不许放行未授权项/跳过收尾/把没改过的说成已修
- 正文抽成 `src/panel/flowPrompt.ts` 的纯函数（`buildFlowPrompt`、`authorizationBriefLines`），面板只收集事实——文案能被脚本直接打印核对，不会再出现「面板这么说、发给 AI 那么说」
- 授权说明补上最关键的一句事实：如果授权里没勾任何规则族，就明确写「一条都不能批量改」，而不是让 AI 和用户一起纳闷「明明授权了为什么没动」
- 「复制答复给 AI」也会带上当前授权范围，AI 不会把「已授权可批量」当成「还要你确认」
- `check-panel-html` 新增 `flowPromptSpeaksHuman`，并补回 `agentPromptPlainAuth`

## 0.32.67

- 修掉一句会把人带沟里的话：授权文件明明已经在（`auth-20261207-065949`，已被这一轮用掉、状态 `consumed`），面板却一律写「一次性授权：authorization.json 还没生成」，还配一个「去授权」——用户看到的自相矛盾就是这句。现在按真实状态分开说：
  - 从没签发 → 「还没有授权」
  - 已用完 → 「上一份已用完，要继续得重新授权」（说明它是只用一轮、收尾后自动作废）
  - 已过期 → 「上一份已过期，要重新授权」（带上有效期）
  - 已撤销/指纹不符 → 「上一份已失效，要重新授权」
  - 入口按钮跟着变：文件在就说「重新授权」，不在才说「去授权」
- 「选过了」和「交给 AI 了」不再长得一样：复制答复时往 `gate-answers.json` 记一笔 `delivered`，侧栏在已定案列表底下写出「这 N 项答复已于 ⋯ 复制给 AI；AI 随后跑了一轮（⋯）」；改了答案就把这条作废，提示「需要重新复制给 AI」
- 没有交付记录的老项目也能说清楚：拿「答案定案时间」和 AI 最近一次运行时间比，写「这 N 项 ⋯ 已定案；AI 之后跑过一轮（⋯），结果见上面流程。它没按这些答复走，就再复制一次」——不再一边说 AI 没动、一边催人复制
- 已经交出去之后，主操作从「复制答复给 AI」换成「复制给 AI 继续」；只在派生的那条栏里留一个低调的「再复制一次答复」，不再让人重复搬同一段话
- 授权栏补一行状态说明（`.pipeline-alt`）：「上一份一次性授权 ⋯ 已经用完（只用一轮，收尾后自动作废）」
- AI 的提示词（`agentPrompt.ts`）同步改人话：`已存在但失效（consumed）` 改成「上一份一次性授权 ⋯ 已经用完，只对一轮有效，这不等于『没有授权』」，避免 AI 转述成「授权文件还没生成」
- `check-panel-html` 新增 `authAskTellsTruth`、`gateDeliveryVisible`、`agentPromptPlainAuth`

## 0.32.66

- 「发布策略」整张卡改成说人话：标题从「934 项没法自动改，允许上限 0」改成「有 934 项要人工判断，允许遗留 0 项」；说明不再提 `release-policy.json`、`maxManualItems`、`conditional` 这些内部词，而是「允许遗留 = 发布时最多能带多少项已知问题；超过只能写『有条件通过』」
- 构成不再出现 `规则族 catch-exception / astgrep-semantic / qcsec-config` 这类内部 ID：类别用规则族中文名（过宽异常捕获、AST 语义规则、配置安全、依赖收敛、还没归类的 SpotBugs 规则），「为什么」用规则族表里的人话原因，不再复制「已转人工/被拒绝，不再自动批量处理」这句机器话
- 具体规则显示中文名（`Serializable 类含不可序列化字段 191`、`文件上传未做校验 30`、`配置里存明文口令 21`…），规则代码只放在悬停提示里作佐证；为此在 `zh.ts` 补了 19 条配置安全/AST 规则的中文名（`RULE_LABEL` + `ruleDisplayName`）
- 选项也改了：`放宽上限（上线前人工过一遍）` → `允许带着这些已知问题发布`，`明确排除在本次范围外` → `把这些项排除在本次范围外`；构建门禁的「归为 CI/profile 环境依赖」改成「归为 CI/环境差异」
- 收尾写出的 reason 同步改人话（`已转人工：<族原因>` / `还没授权，AI 不能自己决定：<族原因>`），下次 finalize 的报告不会再带回机器话
- 编辑器页底部按钮不再 `position: sticky`（长页面滚到一半时它会盖住选项），改为跟随文档流
- `check-panel-html` 新增 `breakdownSpeaksHuman`、`gateTitlePlain`

## 0.32.65

- 一个窗口只留一条操作栏：门禁（「下一步」里的问题）没答完时，侧栏下半屏的「AI 处理 · 先选范围」和「其他操作」不再渲染——AI 本来就要等答案才能继续，先给范围没有意义；这时唯一的操作栏就是「下一步」底下那一条
- 按钮不再散落：`去设置 · N 项待定` 与 `复制答复给 AI（N 项）`、`查看阻断` 归到同一条栏里，主操作整行、只读入口两列等宽；`去设置` 从问题卡中间挪到列表最下方
- `N 项待定` 只数真正要去那一页作答的（排除「去授权/去决策」这类另有入口的项），不再把授权那条也算成待选
- `check-panel-html` 的 `gateAnswersInEditorTab` 增加「wizard 操作区在门禁未答完时必须让位」的断言

## 0.32.64

- 「去设置」这一块收干净：侧栏「下一步」里只留每条问题的标题，「934 项不是一类东西：…」这类长解释、逐类构成与规则清单全部搬进编辑器页（那一页本来就有，之前是两边各渲染一遍）
- 「去设置 · 逐条选完确认」从整块顶部移到问题列表**下方**：先看清要定几件事，再决定去设置
- 旧报告的重复项彻底不再出现在构成里：`static-residual`（正好等于可执行族合计的那条，本项目 2197）在面板读盘校正时一并从 `completionItems` 剔除，934 的分类明细加起来就是 934，不再是「标题 934、明细 3131」
- `check-panel-html` 新增 `legacyResidualRowDropped`，`gateManualBreakdownShown` 改为断言「摊开在编辑器页、侧栏不再渲染构成」

## 0.32.63

- 「发布策略」「构建门禁」这类带选项的问题，不再在 340px 侧栏里「点一下就算作答」：侧栏只留构成和**一个**「去设置」入口，选项、备注与确认都在编辑器新标签页里完成，和授权页/决策页同一条路
- 新页「质量中心 · 需要你决定」：每条问题给标题、为什么问你、数字构成（每类条数 + 原因 + 具体规则），选项单选、备注可选；底部「保存这些选择」一次写入 `.quality-center/gate-answers.json`，「保存并复制给 AI」顺带把结论拼成指令复制出去；已定案的项显示日期，改主意直接重选再保存
- 侧栏的「去设置」整块只出现一次（以前每张卡各挂一颗一模一样的按钮）；`去授权` / `去决策` 仍各留在对应那条问题上，因为它们是不同的页
- 写盘仍由人触发：AI 运行期间作答会被拒并提示等它结束；保存后侧栏与页面同时刷新，「下一步」的已定案列表立即更新
- `check-panel-html` 新增 `gateAnswersInEditorTab`

## 0.32.62

- 修「同一个面板里有两套当前情况 + 两套操作，数字还互相打架」：消息栏不再重复报「⛔ 收尾未通过 · N 项阻断」「本轮比对 4225 → 4201」「最终验收」，收尾结论只由下方的状态卡和「下一步」承担，消息栏只留运行态
- 收尾卡只留结果数字与证据，顶部一句指针「收尾结论与你要决定的事项统一在上方『下一步』里」；删掉与「下一步」重复的「下一步怎么做」整块
- 「下一步」只列真正卡住计划的事：`planLevelBlocks`（pom 漂移 / 缺 mvn / 空计划 / 跨大线确认）；「构建未通过」「需要授权才能继续」这类已经在「下一步」里有专门卡片的不再重复一遍
- 同一动作只出现一次：有「去授权」时，主按钮行的「生成授权范围」「一次性授权并开始」收成指针文案，结果卡里的内联「逐项授权」也换成「入口在『下一步』的『去授权』」
- 数字口径统一：总览改用收尾统计的实际总数（`f.currentTotal`，本项目 4225 → 4201 与收尾一致）；范围选择不再报第三套「AI 可试 3841 / 只报告 80」，改为「具体可执行条数以『下一步』与授权页为准」；「只报告项」行去掉 3841/128 那组与实际 934 冲突的数字
- 人工项真数在面板侧就校正：`readFinalSummary` 识别旧报告里 `static-residual` 重复计入可执行族的特征，一次性把 `counts.manual` 与就绪度里的 `3131` 改写成 `934`，并把 `completionItems` / `manualBreakdown` / `maxManualItems` 一起交给 gate 渲染（不再各处各算一遍）
- `check-panel-html` 新增 `singleVerdictSurface` / `overviewUsesFinalTotal` / `noDuplicateAuthActions` / `manualCountNormalizedOnce` / `scopeBarDefersToLedger`，并同步改写了因这次合并而失效的 8 条旧断言

## 0.32.61

- 修一个会误导决策的算错：收尾把「已授权、AI 可批量处理」的规则族又算进了「人工判断」，本项目上凭空多出 2197 项，`3131` 其实是 `934`。现在人工项只统计真正没被任何规则族覆盖的项（`reportOnlyTotal - familyCoveredTotal - backlogCount`）
- 「人工判断」不再只给一个数字：`final-report.json` 新增 `manualBreakdown`（每类条数 + 为什么人工 + 具体规则），终态 md 里也有一张「人工判断项构成」表
- 侧栏发布策略卡直接把构成摊开：「规则表之外的规则 734 项 / 过宽异常捕获 76 / AST 语义规则 73 / 配置安全 48 / 依赖收敛 3」，每行给原因，规则多时只列前 4 条
- 旧报告兼容：面板识别「`static-residual` 恰好等于可执行族合计」这个重复计数特征，从总数里剔除并在提示里写明原因，不必等重跑收尾才看到真数
- 授权页补上以前完全隐形的 backlog：新增「规则表之外的 SpotBugs 项（未归类）」卡，写明共 79 条规则和各自条数（`SE_BAD_FIELD 191`、`UPM_UNCALLED_PRIVATE_METHOD 108`、`NM_FIELD_NAMING_CONVENTION 62`…），带范围、Top 文件与可展开的命中清单；规则多于 8 条时折叠成「另有 N 条规则」
- `check-panel-html` 新增 `gateManualBreakdownShown` / `manualBreakdownNoDoubleCount` / `authorizationBacklogVisible` / `authorizationLongRuleListCollapsed` / `manualGateShowsComposition`

## 0.32.60

- 不再用一句“该问题由 FindSecBugs 在字节码层识别为安全风险…把详情复制给 AI 评估”打发人。每条问题现在都给三行：**真实问题**（什么写法、为什么出事）、**风险**（会造成什么、攻击者能做什么）、**建议**（改哪一行）；右上角带严重度（严重/高危/中危/低危）
- 补齐中文词典：`SPOTBUGS_ZH` 从 25 条扩到 89 条，覆盖本次扫描的全部 89 个 SpotBugs/FindSecBugs 规则（含 BEAN_PROPERTY_INJECTION、IMPROPER_UNICODE、SE_BAD_FIELD、MS_MUTABLE_COLLECTION、PERMISSIVE_CORS、SPRING_CSRF_PROTECTION_DISABLED 等）；配置安全 10 条、AST 语义 9 条也各自补了后果说明
- 新增 `Issue.risk` 字段与 `localizeIssue()` 分发：SpotBugs / Checkstyle / Gitleaks / qcsec / AST / Trivy 六个来源都会填 risk，Trivy 的风险按 CVSS + 修复版本自动生成
- **读盘时重新中文化**：`readIssues()` 现在会按当前词典重算 `zhSummary/risk/advice`，所以旧 `issues.json`（0.32.60 之前扫的）不用重扫也能看到新文案——这正是你截图里还是老话的原因
- 授权页样本改成「中文问题为主 + 风险 + 建议 + 原始扫描信息（英文，折叠成一行佐证）」，严重度以彩色徽标展示；`SPRING_ENDPOINT` 明确标注为“端点标记，不是缺陷”（834 条，避免被当成工程量）
- 侧栏问题详情的「问题说明」下方新增「风险（等级）」一节；Checkstyle 兜底也去掉了“复制给 AI 处理”
- `check-panel-html` 新增 `issueTextHasRisk` / `authorizationSamplesShowRisk` / `issueDetailShowsRisk` / `issuesRelocalizedOnRead`

## 0.32.59

- 修「点几处示例就多出几个编辑器组」：以前每次都 `ViewColumn.Beside`，每点一下就从当前组再切一刀，几次之后变成一排窗口。现在第一次开一个组并记住列号（`authorizationLocationColumn`），之后所有示例都在同一组里换文件；列被关掉时自动退回重开一次
- 修「每点一次示例，授权页就滚回顶部」：两个原因一起修
  - `.loc` 去掉了 `href="#"` 空锚点（改成 `role="link"` + `tabindex="0"`，保留手型和键盘 Enter/空格），空锚点本身会触发滚动复位
  - 点之前记住 `window.scrollY`，webview 重新获得焦点时还原一次；之后用户自己滚不再干预
- 保留焦点在授权页上的那一版改动被回退：`preserveFocus` 会让文件在同一组里被 webview 挡住、点了像没反应
- `check-panel-html` 新增 `authorizationPageKeepsScroll` / `authorizationLocationReuseColumn`

## 0.32.58

- 授权页的命中路径变成**可点链接**：`src/.../Xxx.java:45` 点一下就在旁边打开该文件并定位到那一行（`showTextDocument` + `revealRange`），不用自己去搜；绝对路径直接用，相对路径按项目根解析，打不开会提示具体是哪个文件
- 每一族新增「范围 / 改动量」两块，不再只有一个数字：
  - 范围：`共 1276 处，落在 201 个文件、70 个目录，平均每文件 6.3 处；最集中的 3 个文件占 11%` —— 一眼看出是"集中在几个文件"还是"散在整个项目"
  - 命中最多的 5 个文件带条形图和命中数，路径本身也可点
  - 改动量：按每处 1-2 行（机械族）/ 1-3 行（需确认族）估出区间，例如 `约 1276-3828 行改动`，并写明改法性质；**只能人工的族不编数字**，直接写"AI 不会动，改动量取决于你怎么判断"
- 每族底部加「查看全部 N 处」：在本页展开命中清单（最多 120 条，单行显示 `路径:行 + 规则 + 摘要`，路径可点跳转），再点收起；不新开页、不撑爆页面
- 族卡数据抽到 `src/panel/authorizationFamilies.ts`（`buildAuthorizationFamilyCards`），真页面和预览脚本共用同一份计算，避免"预览一套、页面另一套"
- 底部固定操作条的背景加了兜底色，取不到主题变量时不会让正文透视叠字
- `check-panel-html` 新增 `authorizationPageLocClickable` / `authorizationPageScopeVisible` / `authorizationPageScopeBuilt`

## 0.32.57

- 答过的问题变成**已定案**：折叠成一行「✓ 密钥轮换：还有 7 项未轮换/清理 → 只报告，不改引用（QC_DB_PASSWORD）」，带「2026-12-07 已定，不再问你」和「重选」按钮；不再占「等你定」的数字，标题变成「下一步 · 3 件事等你定 · 2 项已定案」
- 答案真正跨轮次、跨 run 生效：`pruneAnswers` 以前只要这轮问题不出现就丢掉答案（密钥清零一轮、下次再来接着问），现在只丢掉「选项本身已经不存在」的旧答案，问题暂时消失时答案保留，问题回来仍是已定案
- 选项文案去掉「本轮」字样，改成长期口径：**只报告，不改引用** / **不修，只记录** / **不授权，写进报告** / **沿用旧计划（不重算）**
- 已定案 ≠ 门禁解除，写死在折叠行里：密钥选「只报告」显示「定案≠已轮换：安全门禁仍会挡发布，报告里记为遗留」；构建选「不修」显示「构建仍未通过，不能出“可上线”结论」；不授权、沿用旧计划同理
- `agentPrompt` 第 10 条补一句：`gate-answers.json` 里的答案是**项目级长期决定**，跨 run 有效，除非被改掉/删掉否则不要重问；答案只决定怎么办，不会自动解除门禁
- `buildGatePrompt` 同步措辞；只写了备注没选选项时显示「只写了备注（…）」而不是空白
- `scripts/check-panel-html.cjs` 新增 `gateDecidedCollapsed` / `gateDecidedKeepsAnswer`

## 0.32.56

- 修「下一步」选项错位：以前是胶囊 flex 换行，窄侧栏里会掉出一颗孤零零的按钮；而且 `.gate-body` 在 flex 里没有 `flex: 1`，每条问题的宽度跟着自己最长的那句走，5 条问题的左边界各不相同。现在选项改**竖排单列、等宽撑满**（`grid-template-columns: minmax(0,1fr)` + `.gate-body{flex:1 1 auto}`），330px 侧栏实测所有选项都是 289×26、左边界一致、零溢出
- 选项前加单选圆点（选中填充），选中态从「✓ 文字」改成整行高亮，扫一眼就知道哪些还没答
- 「一次性授权」那条里的入口从「打开授权页」改成 **「去授权」**，底部重复的「生成授权」在存在该问题时不再出现（同一件事只给一个入口）
- 「发布策略阈值」那条原样显示 `人工判断 3131 项，超过发布策略阈值 0，最高只能到 conditional`，没人看得懂。改成 `发布策略：3131 项只能人工判断，允许上限 0` + 一段人话解释（人工判断 = 插件不敢自动改的业务语义/架构/安全设计；上限是发布策略给的人力预算）+ 两个能读的选项：**放宽上限（上线前人工过一遍）** / **明确排除在本次范围外**
- 备注框占位文字按问题给例子：密钥「变量名，例如 QC_DB_PASSWORD（不要贴原值）」、构建「先修哪个测试类，例如 InvalidTestClass」、阈值「放宽理由 / 排除口径，例如 只处理 P0、P1」
- 给 gate 的边框/圆点加了颜色兜底，取不到 VS Code 主题变量时也不会变成没有边框的一行字
- `scripts/check-panel-html.cjs` 新增 `gateOptionsAligned` / `gateNotePlaceholders`，并把授权按钮断言同步为「去授权」

## 0.32.55

- 「下一步」从叙述变成**能回答的问题**：新增 `src/gates.ts`，把 `readiness` 里只有人能定的项算成 `GateAsk`（id / 标题 / 说明 / 2-3 个选项 / 是否允许备注），面板不再靠正则猜
  - 风险卡待拍板 → 打开决策页；密钥轮换 → 环境变量 / 配置中心 / 本轮只报告（可写变量名）
  - 构建门禁 → 归为 CI/profile 环境依赖 / 逐个定位真实缺陷（可写先修哪个测试类）/ 本轮不修
  - 一次性授权 → 打开授权页 / 本轮不授权；发布策略阈值 → 放宽 / 明确排除；计划过期 → 重算 / 沿用
- 侧栏每条问题渲染成选项胶囊：点一下就是作答（不再要“选完再点确认”），有备注框（失焦才写盘，边打字不重绘）；答过的那条打勾并高亮序号，标题显示「已答 1/5」
- 答案落 `.quality-center/gate-answers.json`，问题消失后旧答案自动失效（`pruneAnswers`），不会继续算“已答”
- 答过任意一条后，主操作变成「复制答复给 AI（N 项）」，复制出来是 5-10 行：每条选择 + 备注 + 「按 gate-answers.json 执行到收尾，不要再复述问题」
- 治「AI 总停」的一半根因：AI 提示词新增第 10 条——先读 `gate-answers.json`，有答案就执行；没答案时把这几项**整理成带选项的问题**直接问，不要输出「需要你决定的下一步」清单报告；`copyFlowPrompt` 也把已答项一并带上，不再要求 AI“逐条列出来等我回复”
- 实测：`buildGateAsks` 在真实 final-report 上出 5 条（密钥/构建/授权/阈值/计划），`writeGateAnswer` + `buildGatePrompt` 往返正确，问题消失后 `pruneAnswers` 归零；面板内联脚本实测点「环境变量引用」提交 `{type:gateAnswer, askId:secrets, optionId:env, note:"QC_DB_PASSWORD …"}`，横向溢出 0
- `scripts/check-panel-html.cjs` 新增 `gateAnswerWired` / `gateAnswersReachAi`

## 0.32.54

- 修「鼠标停在“生成授权”上一直闪」：侧栏每秒定时器无条件 `innerHTML = ...` 重建 flow 卡，按钮节点每秒被替换一次，原生 `title` 提示刚弹出就被销毁重来，看起来像在闪。现在把渲染结果和上一次比对，内容没变就不碰 DOM（`pipelineMarkup`），节点保持同一个
- 顶部消息栏同样加了 `msgMarkup` 去重，避免按钮提示被每秒重绘打断
- 内容真的变了（新增/消失阻断、清单条数变化）仍然照常重建，不会出现“状态不刷新”
- 实测：在页面里抓住 `生成授权` 的 DOM 引用，等 2.6 秒（跨 2 次定时器 tick）后仍是同一节点、`#pipeline` 的 HTML 长度不变；投递一份改了阻断的状态后，节点按预期重建、清单从 4 条变成 2 条
- `scripts/check-panel-html.cjs` 新增 `pipelineSkipsRedundantRender` / `msgBarSkipsRedundantRender`

## 0.32.53

- 侧栏「下一步」不再只挑一句阻断：把 `readiness.blockers / conditions` 里**只有人能定**的项逐条摊成清单（风险卡待拍板、密钥轮换、构建门禁、一次性授权、发布策略阈值、计划过期），标题写「下一步 · N 件事等你定（AI 就停在这里）」，与 AI final-report 里的「需要你决定」逐条对齐，不再各说一句话
- 每条清单项 = 加粗结论 + 一行灰字说明「为什么必须你定 / 你能怎么选」，例如构建门禁写明两条路（CI/profile 环境依赖 or 逐个定位真实代码缺陷）且「AI 不会自己归因」
- 清单为空时才回落到原来的单句下一步，面板不会出现空白区
- 修面板内联脚本里 `\d`、`\s`、`\.` 被 TS 模板字符串吞掉反斜杠的问题（`/^仍有\s*/` 实际编译成 `/^仍有s*/`，导致密钥那条标题带出多余空格并重复「密钥」二字）；改用 `[0-9]`、`[.]`、`trim()` 写法
- `scripts/check-panel-html.cjs` 新增 `pipelineListsEveryHumanGate` / `pipelineGatesFallback` / `panelRegexNoBackslash` 三条断言，防止清单退回单句、以及反斜杠正则再被吞
- 用内置浏览器在 718px 视口渲染真实 `final-report.json` 实测：4 条清单全部出齐（密钥 7 项 / 构建门禁 / 授权 / 计划过期），横向溢出 0，按钮 663×26 与 329×26 不变形

## 0.32.52

- 授权页排版修正：长路径/长类名会把卡片顶出边框，现在所有块都 `overflow-wrap: anywhere`、卡片 `overflow: hidden`，`code` 用 `word-break: break-all`
- 样本路径改成「末两段 + 行号」（`…/bo/FileServiceImpl.java:945`），完整路径放 `title`，不再一条样本占三行
- 底部按钮不再被说明文字挤成两行字：按钮 `white-space: nowrap` + 固定 `min-width`，说明文字自己换行；说明也从整串文件名缩成「写入 5 个文件（authorization.json 等，都在 .quality-center/ 下）」，完整清单在 `title`
- 决策页同样加了断行与 `overflow-x: hidden`，避免风险卡证据里的长类名撑破卡片
- 用 760px 宽视口实测（内置浏览器渲染真实数据）：`document` 横向溢出 0，卡片溢出 0，`生成授权` 72×27、`取消` 64×27，均为单行

## 0.32.51

- 授权改成独立标签页（`src/panel/authorizationPage.ts`），不再用 QuickPick 只丢一串族名和 `batch-confirm` 内部术语：
  - 每个规则族一张卡：人话解释「勾了会发生什么」、族 ID 与规则名、命中的**真实样本**（文件:行 + 规则 + 原文 + 中文摘要/建议），最多 3 条
  - 族级动作翻译成「可批量改 / 先看样本再批量 / 能证明的自动其余转人工 / 只能人工」，manual 族的勾选框直接禁用并写明原因
  - 跨大版本逐项一张卡：显示 `from → to`，要求写可复核的兼容证据（依赖树 / API 引用点 / 测试），弱证据在页面内报错不写入
  - dependencyManagement 列出 48 项间接依赖（含 CVE 数）并可勾选是否写；终态策略用两个说明卡替代 QuickPick
  - 顶部统计：扫描项 / 可批量 / 需确认样本 / 只能人工 / 跨大版本 / DM，底部说明会写入哪 5 个文件
- 页面提交即签字：点「生成授权」直接写入并关页，不再叠一层模态确认；失败把 `preview/apply` 的错误回显在页面顶部
- 面板侧只负责打开页面与执行写入：族清单、跨线清单、DM 清单都在提交时按盘上数据重算，不信任页面传来的结构
- `ruleFamilies.ts` 新增 `familyIdOfIssue`，样本与统计共用同一套匹配，避免“族里有 1276 项但样本对不上”
- 授权页内联脚本纳入 `scripts/check-panel-html.cjs` 编译校验（`authPageScriptSyntax`），避免页面脚本写错导致整页点不动
- 决策页空态：没有待提交决策时不再显示「已确认 0/0…还差 0 张」

## 0.32.50

- 修「生成授权点了没反应」：以前点一次就同步重算升级计划（拉仓库元数据，几十秒到几分钟，扩展宿主被占住，面板毫无反馈）。现在先读盘上已有计划（毫秒级），只有完全没有计划时才现算，并且带进度通知；`authorizeStart` 入口加了「收到一次性授权请求」日志，整条流程 try/catch 把异常弹出来，不再静默失败
- 授权摘要里标明「依据计划 X（盘上已有，未重算 / 本次现算）」，不让人误以为用的是刚重算的计划
- 按钮比例统一：`.pipeline-actions` 改成两列等宽网格，主操作整行、其余各占一格，长短不一的按钮不再把行拉乱
- 去掉按钮编号：`② 复制决策给 AI`、`② 复制给 AI 继续`、`① 去决策` 都改成无编号；单独一个 ② 会被读成“还有 2 项要做”
- 「复制决策给 AI」只在真的有“已确认但未交付”的决策时出现；全部交付过时主操作自动换成「复制给 AI 继续」，不再让人复制一份空的决策
- 授权按钮从「按规则族一次性授权」缩成「生成授权」，解释放进 tooltip
- 决策页：没有待提交决策时不再显示「已确认 0/0 张…还差 0 张」，改成一句「没有待提交的新决策；N 张已接受或已交付」，主按钮也从禁用态换成「复制给 AI 继续」

## 0.32.49

- 同一屏只报一次收尾结论：以前消息栏先给一条「⛔ 收尾未通过 · 3 项阻断」，紧接着又给一条「⛔ 本轮收尾未通过（结果仅供比对）」，读起来自相矛盾；现在闸门只由第一条（+ 下方状态卡）承担，比对数据改成中性标题「📊 本轮比对（仅供比对）」，不再带「未收尾/收尾未通过」字样
- 状态相关的动作全部改成同级按钮，不再藏成 10px 链接：主操作（去决策 / 复制决策给 AI / 复制给 AI 继续）填充色，中性动作（让 AI 帮我列选项、查看/修改决策、查看阻断）描边浅色，需要人签字的「按规则族一次性授权」用警示色；三个按钮按当前状态决定是否出现，同一行自动换行
- 去掉按钮上的解释性括号：「② 一次性复制决策给 AI」「② 复制决策给 AI（计划过期时先重算）」统一为「② 复制决策给 AI」，计划是否过期交给 AI 侧 `quality_next` 判断
- 「下一步」文案压缩：授权缺失只说「还缺一次性授权，AI 会停在授权闸门等你」，不再复述文件名和补签方式

## 0.32.48

- 面板补上「按规则族一次性授权」入口：AI 只能读 `authorization.json`、写它必须由人触发，之前只在 plan/apply 阶段露出，收尾被授权闸门挡住时侧栏没有任何入口；现在只要收尾条件里出现「待授权/未授权/授权范围」，就给出 `data-authorize-all` 按钮，走 `authorizeStart` 逐族勾选并写入 `authorization.json`
- `authorizeStart` 不再要求面板自己扫过一次（`runner.result`）：改用盘上的 `issues.json`，收尾阶段也能授权
- 授权状态进入快照（`auth.active/authorizationId/expiresAt`）：生效中显示「一次性授权 auth-… 生效中（到期日）」，缺失才提示补授权
- 修「状态对不上」：`status=blocked` 是收尾门禁结论，不是 AI 卡死；标题从「⛔ AI 已阻塞」改成「⛔ 收尾未通过 · 等你决定 / 收尾被阻断（会话已离线）」，并说明 AI 在等你补授权或给方案
- 计划过期文案不再断言「复制后 AI 会先重算基线」，改为按 `quality_next` 提示决定；复制内容带上授权现状，明确「没有生效授权就不要自己写 authorization.json、不要绕过闸门」

## 0.32.47

- 一次性复制决策的 prompt 去冗余：不再贴整段 JSON（decisions/alreadyHandled/remainingConditions 全量重复），不再写阶段/状态/回话时间等会过期的快照，旧决策只列 riskId，不再复述标题/理由
- 与 AI 当前上下文对齐：文案改为“新增 N 条决策，请并入当前修复继续执行”，不再要求“按这份结论一次性执行”、不再强制第 0 步重算计划
- 计划过期改为条件指令：只有 `quality_next` 仍提示过期时才 `replace=true` 重算，且明确“已完成的修复不要重做”
- 提示长度从约 100 行降到约 20 行；决策原文、验证项、剩余阻断仍保留

## 0.32.46

- 侧栏在 AI 已开始执行时仍显示「去决策（1 项）」：0.32.45 把“已交付”从“已决策”里排除了，导致已确认并交付的卡反过来被算成待决策；现在只要 `decision.confirmed` 成立就不再进入 `pendingRisks`，已交付/已接受只是收尾状态，不再要求重复拍板
- 顶部消息栏同步改为只统计“未拍板”的风险卡，避免 AI 执行中仍弹「去决策」入口
- 决策页标题按状态显示「待你处理 / 待提交」，已确认未交付的卡不会再被读成“还没决策”

## 0.32.45

- 修正决策页筛选条件写反：已确认但尚未复制给 AI 的卡（如新出现的 R-CORS）之前被当成“已处理”隐藏；现在只隐藏真正已交付的卡，新卡保持 1/1 可复制
- 修正复制时把“已确认未交付”当成已关闭的问题：`decisionClosesRisk` 必须同时满足已交付且内容指纹一致，才不进入本次复制
- `verify:panel` 增加反向断言，防止“`!decision.delivered`”这种把新卡挡掉的条件再次混入

## 0.32.44

- 复制决策时过滤旧的收尾阻断文案：风险卡刚补登记接受、但 `final-report.json` 还没重算时，blockers 里“N 个 P0 风险未接受：R-…”不再混进 `remainingBlockers`，避免 AI 以为还要再接受一次

## 0.32.43

- 决策不再“终身有效”：复制成功即写入 `deliveredAt`/`deliveredRunId`，标记为已交付 AI 执行；之后新增风险卡时，只展示和复制新卡，不再把已执行的旧决策重复算进 6 张
- 兼容历史记录：没有 `deliveredAt` 的旧决策，用 `risk-audit.jsonl` 里晚于决策 2 秒的 `renewed`/`accepted` 事件判定“AI 已执行过”；旧 run 的决策按 `runId` 过滤
- 同一 riskId 的卡如果标题/改动/证据/方案改过（指纹变化），旧决策不再算已关闭，要求重新决策
- 决策页只显示“未接受且未交付”的卡，底部注明已处理数量；一次性复制只带新增决策，并额外附上 `remainingBlockers` 与“执行完决策不要停、继续修构建/密钥/剩余项再 finalize”的明确步骤
- 修正“CORS 仍全放行”这类方案未被识别为保留残风险的问题：复制前补登记接受，避免 P0 再次卡在“未接受”

## 0.32.42

- 修侧栏「② 复制决策给 AI」点了没反应：0.32.41 只在决策页消息处理里加了 `copyAllDecisions`，侧栏消息 switch 没有对应 case，消息到了宿主后无人处理、静默丢弃；现在两个入口都接上，并在输出通道记录「收到一次性复制决策请求」
- `verify:panel` 新增 `sidebarDecisionsCopyWired`：要求侧栏和决策页各有一处 `case 'copyAllDecisions'`，防止再次出现“按钮能点、消息没人接”

## 0.32.41

- 侧栏与决策页对齐：`push` 把已确认的决策叠加进快照，流程图卡在判断“还要不要拍板”时同时排除 `decision.confirmed`；决策页全部确认后，侧栏不再出现「去决策（2）」，改为「② 一次性复制决策给 AI」
- 决策完成后的主操作改成复制**决策**，不再退化成复制“流程状态”；旁边只留「查看/修改决策」
- 升级计划过期不再让 AI 停在“状态已过期”：一次性复制时读取 `buildNextAction`，把 `plan.state=stale` 写进 payload，并要求第 0 步 `quality_upgrade_plan(replace=true)` 按当前 pom 重算基线（重规划，不是回滚），再执行决策；侧栏按钮文案也标注「先重算过期计划」
- 决策页顶部显示计划过期横幅，说明提交后 AI 会先重算基线；同时移除顶部重复的「复制给 AI 继续」
- `verify:panel` 增加决策叠加与 `data-copy-decisions` 断言

## 0.32.40

- 删掉风险卡里的说明性废话：标题回到「可选方案」，移除「AI 原样列出…」「在下方下拉框里选…」这类解释文字
- 下拉框默认什么都不选（占位项「选择方案即确认…」）；选中 A/B/C 立即写入决策并回显，不再需要「确认此决策」按钮，按钮已删除
- 选「其他」时展开文本框与残风险勾选，只保留一个「保存自定义决策」按钮；文本框为空会被拦下，保存时原文原样写入
- `verify:panel` 断言改为：必须有占位项、必须没有 `data-confirm-choice`，自定义保存入口 `data-save-custom` 存在

## 0.32.39

- 风险卡恢复「可选方案」的原样完整列表：A/B/C 的全文继续以列表形式展示，不再被下拉框折叠隐藏
- 下拉框移到「确认此决策」旁边：按钮行动区变成 `[下拉框：A. 保留…/B. 回退…/C. …/其他] [确认此决策] [让 AI 评估这张卡]`，读选项看上面的列表，做决定用这里的下拉框
- 「其他」输入框与「保留残风险」勾选只在选中「其他」时展开，避免每张卡都挂着一段灰掉的输入区
- `verify:panel` 增加断言，要求同时存在原样选项列表与按钮旁下拉框

## 0.32.38

- 自定义方案不再做关键词推断：选「其他」时，用户填写的内容按原文写入 `risk-decisions.json` 并原样进入给 AI 的 `plan` 字段；是否登记残风险改为卡片上的显式勾选（「这个方案会保留残风险」），不勾就只记录决策
- 判空收紧：客户端与宿主端都拒绝空白/纯空格的自定义方案，提示「不能为空」并聚焦输入框；A/B/C 选项不要求输入
- 「一次性复制全部决策给 AI」按钮不再置灰：未全部确认时点击会弹出未决策清单（`R-ID（标题）` 逐条），并提示回决策页确认；页面底部也持续显示「还确认 N/M、还差哪几张」
- 给 AI 的提示增加约束：`custom=true` 的 `plan` 必须按用户原文理解，不得改写、概括、补全或推断未写明的意图；原文有歧义先停下来问

## 0.32.37

- 合并「确认决策」与「接受残风险」两次操作：风险卡上的方案改成原生下拉框，选完点一次「确认此决策」即完成决策；当所选方案属于「保留 / 接受差异 / 容忍 / 延后」时，同一次确认会自动把残风险登记进 `accepted-risks.json`（缓解默认取方案描述，复查默认 180 天）并写审计，不再要求第二次点击
- 选择「回退 / 修复 / 移除 / 替换 / 迁移」这类消除型方案时，只记录决策，不登记接受；如果之前已经接受过该卡，会原子撤回 `accepted-risks.json` 中的签字并追加 `acceptance-revoked` 审计，避免“改选回退但风险仍算已接受”
- 移除风险卡里的「接受此风险」按钮与缓解/到期二次确认面板；已接受的卡片仍保留下拉框，可直接改选方案并重新确认
- `verify:panel` 的 `decisionFullPage` / `decisionOptionSelectable` 改为校验下拉框、自动接受语义与撤回逻辑

## 0.32.36

- 修「去决策」按钮点了没反应：顶部消息栏那条「N 张风险卡待你接受」的按钮曾经指向已删除的侧栏 `#decisions` 锚点，`scrollIntoView` 找不到目标就静默返回；现在改成直接发 `openDecisions` 消息打开编辑器决策页，并给旧的 `data-focus="decisions"` 留了兜底跳转
- 打开决策页增加输出通道日志（收到请求 / 已渲染 / 失败原因），以后再出现“没反应”可以直接在「质量中心」输出里定位是消息没到、还是 Webview 创建失败
- `verify:panel` 新增 `decisionEntryWired` 断言，禁止再把去决策按钮接回已删除的侧栏锚点

## 0.32.35

- 风险卡的方案选择从“选完立刻复制单张”改成“先确认决策”：每张卡点「确认此决策」才写 `risk-decisions.json` 与 `decision-confirmed` 审计，卡片状态变成「已确认决策」，可以重复修改后再次确认
- 每个方案组新增「其他（我自己写）」选项与文本框：不复用 AI 的 A/B/C 时，可以写清自己的方案、前提和验收标准，确认时一并记录
- 决策页底部新增总进度「已确认 N/M 张」与「一次性复制全部决策给 AI」：只有在未接受的风险卡全部确认后才可点击，否则按钮置灰并列出还差哪几张
- 一次复制的不是单张指令，而是整轮结构化结论：包含项目、阶段、每张卡的 `riskId/level/title/status/option/custom/plan/verification`，并附“按顺序执行、逐项 quality_next、复跑验证写证据、前提不成立就停”的统一要求
- `verify:panel` 的 `decisionOptionSelectable` 改为校验 OTHER 输入、确认按钮、一次性复制入口与 `decision-confirmed` 审计

## 0.32.34

- 决策页的风险卡「可选方案」从只读列表改成可选择的单选：A/B/C 前有 radio，默认勾选 AI 推荐项，用户可以直接拍板
- 新增「按所选方案继续（复制给 AI）」：记录选择到 `.quality-center/risk-decisions.json` 并追加 `option-selected` 审计事件，同时把「按方案 X 执行、不要改选、前提不成立就停下来」的指令复制到剪贴板
- 「选择方案」与「接受残风险」分开：选 B 回退或 C 升级不会被误记成认可现状；接受时若已选方案，会把 `option/optionText` 一并写进 `accepted-risks.json` 的 `acceptance`
- 「复制给 AI 继续」会带上已选定的方案清单，AI 不再重复推荐或擅自改选；`verify:panel` 新增 `decisionOptionSelectable` 断言

## 0.32.33

- 侧栏删除重复的「需要你决策」卡：既然决策与签字统一在编辑器里的完整页完成，面板不再重复列风险卡、也不再放接受按钮，只保留流程卡上的「① 去决策」入口（`verify:panel` 的 `riskDecisions` 换成 `singleDecisionSurface`，断言没有 `#decisions` 与 `renderDecisions` 残留）
- AI 状态卡在已有收尾报告时不再显示「最近一次工具失败」：顶部消息栏已给出同一组阻断摘要，重复信息没有价值；只有 AI 失败且还没有收尾报告时才显示失败原因
- 修复 `shortError` 仍回放原始 JSON 的问题：上一版正则写在模板字符串里，反斜杠被构建吞掉（`\s+` 变成 `s+`），JSON 截断后兜底匹配失效；改为 `split/join` + `String.fromCharCode` 做反转义与 `reason` 提取

## 0.32.32

- 去掉「两块流程」的重复：`AI 已阻塞 / 正在执行` 卡片不再渲染 8 个阶段 chip，阶段链只由下方「流程」卡统一展示（`verify:panel` 新增 `singleFlowDisplay` 断言）
- 修「最近一次工具失败」整段回放 MCP 原始 JSON：`shortError` 增加 8 层 content→text→JSON 解包、反转义与 `reason` 提取，实测把 237 字符的双层 JSON 压成「仍有 2209 个当前策略下可执行项未处理；构建未通过（package）…；仍有 7 处密钥未轮换/清理」

## 0.32.31

- 「去决策」不再只是侧栏里的小卡片：点击后在编辑器新开一个「质量中心 · 待决策」标签页，把收尾阻断、仍需满足的条件、下一步建议、以及每张风险卡的改动/影响/失败表现/证据/可选方案/推荐/回滚/验证全部按宽版面摊开，侧栏 340px 截断的问题不再存在
- 决策页支持就地接受风险：先展开「缓解措施 + 到期日」，确认后写 `accepted-risks.json` 与 `risk-audit.jsonl`，页面立即回显「已接受 + 接受人 + 到期 + 缓解」
- 决策页顶部提供「刷新」「复制给 AI 继续」「让 AI 列出方案与推荐（不会替你放行）」「关闭」；`applied accepted risks` 的覆盖逻辑抽成 `applyAcceptedRisks`，侧栏与决策页共用同一份状态
- 侧栏「① 去决策」「查看阻断」「看完整风险卡」统一改为打开该页；`verify:panel` 新增 `decisionFullPage` 断言
- 决策页用独立 webview 渲染并带 CSP/nonce，脚本通过 `acquireVsCodeApi` 回传动作；风险类型补上 `impact/evidence/rollback` 字段

## 0.32.30

- 修「决策」和「交给 AI」被摆成两个并列按钮、用户不知道该先点哪个：流程卡改成先后两步——有待接受风险时只给「① 去决策（N 项）」，决策清空后才出现「② 复制给 AI 继续」
- 保留一个明确的替代方案：流程卡与决策卡都提供小号链接「让 AI 帮我列选项」/「让 AI 列出方案与推荐」，复制内容包括阻断、风险卡与失败表现，并要求 AI 只给 2–3 个方案、代价和推荐，等用户回复编号后才继续，禁止自行接受风险、放行门禁或跳 verify
- 流程卡的「下一步」同步改为先决策后交接，不再在有待决项时提示“先解除阻断”
- `verify:panel` 新增 `decisionBeforeHandoff` 断言；`verify:upgrade` 的 patch 复现检查改为先解析 git 路径（PATH 缺失时找常见安装位置），环境差异不再误判成代码失败

## 0.32.29

- 修复「重启 Trae 一打开面板就开始全量重扫」：激活 1.5 秒后 `scanOnStartupIfStale` 会比对 `git status`/pom 输入，AI 刚改过 21 个文件必然对不上，于是自动跑 6 路扫描（几十秒到几分钟）
- 改为存在 AI 轮次台账（`run-state.json`）时不在启动时抢跑：仍复用上次结果，只把总览下的时间行写成「输入已变，未自动复扫（有 AI 台账）；需要最新结果请点扫描」，需要刷新时点一次扫描即可
- 没有 AI 台账的手工项目行为不变：输入确实变了仍自动复扫，输入未变继续复用

## 0.32.28

- 修复五路扫描被显示成「已在配置中关闭」：根因是 AI 调用 `quality_scan` 时传了 `only:["trivy"]` 做依赖复扫，插件把「本次范围外」说成了「配置关闭」，实际默认六路全开、项目里没有任何 settings 关闭记录；现在跳过原因区分「本次扫描范围只包含 trivy」与真正的「已在配置中关闭」，`agentApi` 新增 `limitedTo` 由 `agentOps.scanProject` 透传
- 新增「流程」全链路卡片（运行态卡下方、决策卡上方）：按 基线构建 → 基线扫描 → 确定性修复 → 依赖计划 → 依赖落盘 → 静态修复 → 复扫 → 收尾 逐节点给出 ✓/▶/⛔ 与证据（构建耗时、基线项数、计划号、落盘进度、复扫项数、收尾结论），并常驻一行「当前第 N/8 步 + 状态」和「下一步」说明
- 中断点给出决策入口：有阻断或未接受风险时，卡片直接出现「复制给 AI 继续」与「去决策」；复制内容包含当前阶段、全部收尾阻断、待接受风险卡与「先调 `quality_next` 再逐项请你拍板」的指令，贴到 Trae 即可继续，不需要用户复述上下文
- `verify:panel` 新增 `flowPipeline`、`scanScopeHonest` 断言

## 0.32.27

- 修复「执行中却显示空闲/关闭」的两处误读：工具结束 90 秒后不再继续宣称「AI 正在执行」，改为「N 分钟无工具调用 + 会话在线/离线」；被关闭的扫描器不再刷 5 条「已跳过」，合并成一行并指出可去扫描设置开启
- 修复收尾失败时消息栏回放半截 JSON：MCP 侧错误文本从 240 字节放宽到 4000，`summarizeToolError` 支持 8 层 content→text→JSON 解包，截断时只捞 reason 并给出可读结论
- 收尾被拒不再显示成「最终验收完成」：消息栏改「⛔ 本轮收尾未通过（结果仅供比对）」，并按 `readiness.blockers` 给阻断摘要，不再和状态卡重复同一段错误
- 新增「⏸ 需要你决策」卡片（运行态卡下方第一屏）：列出收尾阻断与全部待接受风险卡，点「接受」先显示签字人、缓解措施与到期日，二次确认后写 `accepted-risks.json` 与 `risk-audit.jsonl`，面板立即回显已接受
- 风险卡展示从 3 张放宽到 8 张；`verify:panel` 新增 `skipLinesMerged`、`riskDecisions` 断言

## 0.32.26

- 修复面板把「AI 还在工作」误报成「空闲、没有正在执行的任务」：面板原本只按 `run-state.json` 的更新时间判断，41 分钟没有 MCP 工具调用就直接断定空闲；实际 AI 可能仍在读代码、写文件、跑终端
- 面板改为只陈述能观测到的事实：显示「距上次工具调用 N 分钟」，并区分「会话在线」与「MCP 离线」——会话在线时说明 AI 可能在思考或执行插件外的操作，离线时才提示可能已停止
- 新增工具在跑判定：`run-state` 里 `lastToolStartedAt` 有值表示工具已开始未结束，快照新增 `toolRunning`；此时卡片显示「🛠 AI 正在执行 · 工具 · 已 N 分钟」，超过阈值只提示「没有新的进度事件，可能仍在跑或卡住」，不再被判成空闲
- 快照新增 `sessionLive`/`sessionClient`（由面板按 `mcp-client.json` 的 pid 存活判断），`verify:panel` 的 `honestIdle` 断言同步改为校验这两条证据，并禁止出现「没有正在执行的任务」

## 0.32.25

- 修复 SpotBugs 反复失败（`OutOfMemoryError: GC overhead limit exceeded`，面板显示「SpotBugs 未生成报告（退出码 1）」）：spotbugs-maven-plugin 的 `maxHeap` 默认只有 512MB，千级类项目在 `effort=Max` 下必然堆溢出，与代码无关
- 扫描时显式传 `-Dspotbugs.maxHeap`：默认按物理内存一半自动取值（1024–4096MB）；仍 OOM 时自动翻倍到 4096/8192 重试一次，重试仍失败才报错
- 新增设置 `qualityCenter.spotbugs.maxHeap`（`0` = 自动，上限 8192）；堆大小进入缓存指纹，调大后会重新分析而不是复用旧结果
- SpotBugs 执行超时从 4 分钟放宽到 5 分钟；OOM 时的报错改为给出本次堆上限、可调设置与「与代码缺陷无关」的结论，不再只甩 Maven 堆栈
- IDEA 插件扫描命令同步写死 `-Dspotbugs.maxHeap=4096` 并把超时放宽到 5 分钟
- 实测 `nfdh-unattended-backend`（2014 个源文件，Max + Low）：512MB 稳定 OOM；4096MB 下 99 秒产出 7.0MB 报告

## 0.32.24

- 修复「构建并扫描」在面板里毫无进度的问题：构建、工具安装这类长任务现在会同步到面板，消息栏常驻「任务（阶段）· 已用 N 秒」，猫咪进度条按阶段动画展示，计时每秒刷新；IDE 通知栏进度继续保留
- 面板新增任务「取消」入口：构建过程中可直接在面板取消，效果等同通知栏取消，取消后不再自动复扫
- 修复三张路线卡片的按钮变形：卡片内按钮受全局 `button { flex: 1 1 auto }` 影响，在纵向 flex 容器里被拉成整块并顶到上方，现改为 `flex: 0 0 auto` 且统一底部对齐
- 修复「全部依赖」标题被压成一列竖排（全／部／依／赖）：标题不参与收缩，空间不足时只让「高风险」标签换行，标题始终保持一行
- `verify:panel` 新增 `choiceButtonsNoGrow`、`choiceTitleKeepsOneLine` 回归断言

## 0.32.23

- 修复干净机器首次运行 Trivy 必失败：本地没有漏洞库时不再沿用 `--skip-db-update`，先执行 `--download-db-only` 预热，再进入离线扫描；预热后重新读取 `trivy --version` 刷新 DB 证据，避免 `finalize` 的 `cve-fresh` 误判证据缺失
- CI 模板改为直接下载官方 Trivy release 二进制（固定 0.77.0），不再依赖 `aquasecurity/setup-trivy` action；动作仓库不可解析、action 内部安装脚本失败都不再阻断门禁
- 在真实 GitHub 托管 `ubuntu-latest` runner 上以 PASS 夹具跑通 `ci gate`：Trivy/gitleaks 自动安装、DB 首次预热、package 构建、扫描与 finalize 全绿（run `46827274817`，1m56s）
- 已发布 `v0.32.23`（`56acdf9`），VSIX 16,922,267 bytes、sha256 `1384b559…`；用发布产物在 hosted runner 复验 run `46829559784`（1m31s PASS）
- `verify:gate-ux` 新增首次运行预热与 Trivy 安装断言；`verify:all` 全绿（217 + 20）

## 0.32.22

- CI 模板新增显式安装并校验 gitleaks：GitHub 托管 runner 不预装密钥扫描器，缺少时 `scan --all` 会让门禁直接 DENY；模板现在自包含，仍不自动修源码或自动豁免
- `verify:gate-ux` 新增“安装 gitleaks / 可执行校验”断言；`verify:all` 全绿

## 0.32.21

- 面板新增结构化豁免编辑器（T67）：check/covers 多选、reasonCode/control 下拉、owner/approver、到期时间、当前证据预览与写前 diff；写入前复用 `validateReleaseGateDocument`，硬检查、非法 covers、同人审批、过期、缺 evidence 都在表单外被拦截。原始 JSON 入口保留给高级排障
- `ci gate` 改为强制 `package` 并忽略本地升级计划漂移，不再受项目 `buildGate=compile` 或 partial 计划影响；在 `buildGate=compile` 的 PASS 夹具上实测仍为 `PASS/current` 退出 0
- `integrate --ci github --vsix-sha256 <hash>` 可把已发布 VSIX 哈希锁进工作流；`preflight` 对 `buildGate != package` 给出明确提示
- `status.releaseGate.historyCount` 改为全量可解析记录，新增 `historyWarnAt/historyWarning`；`release-gate history` 超过 500 条只提示归档，不自动删除
- 关闭 T32：干净 sms 授权 E2E 已由 T46 r5 严格复测与 T37 三场景覆盖，不再保留历史 `partial`
- 验证：`verify:all` 全绿；新增结构化豁免保存/删除/同人拦截、历史全量计数/阈值、CI 强制 package 与 sha256 锁定断言

## 0.32.20

- 新增 `release-gate init/validate/preflight`：默认只生成关闭态 v2 模板、不覆盖已有配置；`validate` 校验 schema/枚举/owner/approver/到期/v2 evidence；`preflight` 在 finalize 前拦截 `onlyFixed=true`、构建门阶不足、测试未执行、Trivy/DB 不新鲜、旧报告过期等问题，`--fix-settings` 才写设置
- 新增 `quality-center ci gate`：固定顺序 **build package → scan（onlyFixed=false）→ finalize → release-gate**；PASS 退出 0，WAIVER/DENY 退出 1，stale/invalid/missing 退出 2；`integrate --ci github` 生成无 IDE 依赖的 GitHub Actions 模板
- 豁免新增 `covers: string[]`：一条依赖风险豁免可同时覆盖 `high` 与 `jdk-blocked`；每个 check 仍独立校验计数/证据/期限，硬检查禁止覆盖；台账按覆盖项分别记 grant/revoke，旧单 check waiverId 保持兼容
- 新增 append-only `.quality-center/release-gate-history.jsonl`：记录 decision/freshness/checkSummary/basis/evidence，按证据去重；`release-gate history --limit N --json` 可读，`status.releaseGate` 暴露历史条数
- 结果面统一：`status --json` 增加独立 `releaseGate` 摘要；`release-gate --explain` 输出 14 项检查的修复动作/命令/责任面；MCP `quality_finalize` 坏配置返回 `status=invalid` 与 `nextAction`；面板展示失败修复动作与最近 10 次决策
- `integrate` 生成目录忽略 `release-gate-history.jsonl`，但显式放行团队共享的 `release-gate.json`
- 修正 CI 设计顺序：Trivy 必须先看到 package 产物，`scan → build` 会让 `cve-fresh` 误判“未基于构建产物”
- 验证：新增 `verify:gate-ux`，覆盖 init 不覆盖、硬检查 covers 拒绝、covers 双生效+双台账、preflight 修复设置、历史去重、explain、CI 模板

## 0.32.19

- 新增 `gateFacts`：在 `rules.mute`、聚合、baseline 之前计算原始计数；生产门禁 critical/high/密钥改用未过滤事实，新增硬检查 `facts`
- 新增 `release.basis` 与 `release-gate` 时效复核：finalize 后改 pom/git/源码，CLI 输出 `STALE` 并退出 2，`--require-pass` 不能再放行旧报告
- `cve-fresh` 加严：必须使用构建产物、`onlyFixed=false`、漏洞库 7 天内更新；`scanMeta` 记录 Trivy 版本、模式、DB `UpdatedAt/DownloadedAt`
- `build-result.json` 新增每个 jar 的 sha256 与 `artifactDigest`，构建证据同步绑定 `pomHash` 和产物
- 损坏/未知 schema 的 `release-gate.json` 不再静默关闭：CLI 返回 `invalid=true` 退出 2；面板/报告显示“配置无效 · fail-closed”
- `revoked` 豁免台账保留原 check/reason/control/owner/approver/expiry/evidence，不再只写 `unknown`
- `.vscodeignore` 排除 `.aoci/**`、`.aoci*`、`aoci.*`、`AGENTS.md`，本地打包不再带内部认知文件
- 验证：`verify:upgrade` 217、`verify:release-pass` 20、`verify:release-gate` 全过；PASS 夹具 14 项检查全 pass

## 0.32.18

- 生产门禁升到 `schemaVersion=2`：`release.evidence` 绑定构建/测试/扫描/修复四类 sha256，证据变化后旧豁免自动失效；v1 配置仍兼容
- 新增 `cve-fresh` 硬检查：只有本轮扫描包含 Trivy 且构建至少到 package，CVE 才能作为清零证据
- 新增独立可豁免项 `jdk-blocked`：统计计划中因需要更高 JDK 无法落盘的候选，和生产准入共 13 项检查
- 新增豁免台账 `.quality-center/release-waiver-ledger.jsonl`：只追加 `granted/invalid/invalidated/revoked`，重复 finalize 不重复写
- 面板生产准入卡支持逐项展开、证据短哈希、豁免状态和“编辑豁免”入口；新增命令「质量中心：打开生产准入配置」
- `issues.json` 落盘 `scanSources`；部分扫描不再把“没扫 Trivy”误判成 CVE 已清零
- 验证：`verify:upgrade` 215、`verify:release-pass` 16、`verify:release-gate` 全过；关闭态在干净 SMS r6 复核无 `release` 字段

## 0.32.17

- 新增项目级、默认关闭的生产准入门禁 `.quality-center/release-gate.json`；关闭时 finalize 不计算、不输出 `release`，报告/面板/status 均不显示
- 开启后输出 `PASS/WAIVER/DENY`：构建、构建新鲜度、测试、可执行未完成、密钥、critical 为硬检查；high/待授权/人工/不可用修复/已接受风险可逐项豁免
- 豁免必须带 reasonCode、control、owner、不同 approver 与到期时间；过期或计数增加自动失效
- 新增命令面板开关「质量中心：切换生产准入门禁（默认关闭）」与只读 CLI `quality-center release-gate`
- 修复无升级计划时密钥计数取 `remaining.secrets` 导致 gitleaks 8 被误判为 0；`secrets` 改从当前扫描 `bySource.gitleaks` 计算，并写入 `counts.secrets`
- 新增真实 PASS 夹具 `fixtures/release-pass` 与 `verify:release-pass`：真实 Maven 构建 + 10 个 JUnit + 六路扫描 0 项 → `PASS`

## 0.32.16

- 计划过期三按钮改为三等分单行：`grid` 均分可用宽度，每个按钮上限约 110px，避免宽窗口下被拉得很长
- 保持 18px 高、10px 字；窄窗口压缩单列宽度，文字居中并省略，不再换行或挤成不等宽

## 0.32.15

- 修正计划过期按钮被通用主按钮/次按钮样式反向放大：按钮改为自有选择器覆盖，强约束为单行、自然宽度
- 三个按钮再压到 18px 高、10px 字、`flex: 0 0 auto`，不再拉伸、不再跨行

## 0.32.14

- 计划过期卡的三个按钮改用短标签“更新计划 / 重新生成 / AI 分析”，完整说明保留在悬浮提示
- 三个按钮从等宽铺满改为自适应叠放，压到 22px 高、10px 字；窄窗口优先换行，不再挤压截断

## 0.32.13

- 计划过期卡从“扫描结果总览”内部提出来，作为同级、置顶的计划状态卡；三个操作按钮与它同组
- 计划差异计数改为“行改动”，不再把 pom 的 233 行改动说成 233 处问题
- 计划状态卡只在计划过期时出现；正常计划不占扫描总览位置

## 0.32.12

- “查看全部”不再打开原始 diff 文本，改为独立的“计划差异报告”页面：计划要求变更、未纳入项、当前 pom 改动分三块展示
- 报告用表格呈现依赖的基线 → 目标、CVE 数、处理方式、未纳入原因；pom 改动按旧行/新行并排展示，不再是一整段代码
- “查看全部”按钮缩小到 18px 高、10px 字号，保留实心底色和悬浮对比度

## 0.32.11

- “查看全部”从描边小按钮改成常亮实心按钮：主题链接色底、编辑器背景色字、加粗 11px，暗色与亮色主题都有足够对比度
- 悬浮改用链接激活色，避免回退到主题的浅灰按钮底导致浅底浅字
- 验证：对比度断言锁定实心底色、文字色和加粗，防止回退

## 0.32.10

- 修复“查看全部”点击无反应：差异卡不在 `#msgbar` 的点击委托范围内，改为渲染后直接绑定按钮
- “查看全部”从裸文字改成带描边的按钮，提高字号和点击高度；悬浮改为实心按钮配色，不再出现浅底浅字
- 差异标题不再整体降透明度，只弱化说明文字，按钮始终保持可读
- 验证：增加按钮直绑与对比度断言，防止再次退化成“看起来能点、实际没反应”

## 0.32.9

- 计划过期主按钮由“升级计划（保目标）”改为“更新计划（保目标）”，贴合它只重算基线、不改 pom 的实际行为
- 删除计划过期卡中的“建议”整段，原因与可选动作已经由标题、消息和按钮表达
- 过期差异卡新增“查看全部”：有计划目标快照时打开左右对比，旧计划无快照时展开全部工作区 pom 改动
- 新计划落盘 `pom.before.xml` 与 `pom.after.xml` 快照，差异卡改为“当前 pom 与计划的差异”，不再把工作区改动误标成计划差异
- 验证：补齐差异卡、查看全部、快照落盘与按钮文案断言

## 0.32.8

- 过期计划说明改得更明确：明确“当前 pom 比计划新，计划才过期”，不再写“不要回滚已验收的 pom”这种与 0 落盘事实不符的话
- 建议改为：以当前 pom 为新基线，保留目标版本或重新推导；不要为了迁就旧计划回滚 pom，会丢掉之后的修改
- 验证：新增断言，覆盖新说明并禁止旧文案回潮

## 0.32.7

- 修正 0.32.6 两行按钮过高的问题：改回单行紧凑按钮，高度与原来的普通次按钮接近；完整说明留在 `title` 悬浮提示
- 单行标签保持语义：升级计划（保目标）、重新生成（重推导）、AI 分析；不采用“应用变更/回滚变更”这类会误导实际行为的措辞
- 验证：更新面板断言，覆盖单行文案、同行布局、悬浮提示与已移除的底部说明

## 0.32.6

- 过期计划的三条路改成按钮内两行说明：升级计划/保留目标版本、重新生成/重新推导版本、AI 分析/只判断不改计划；删除按钮下方整行重复说明
- 每个按钮保留 `title` 悬浮提示，写清是否改 pom、是否回滚：rebase 与重新生成都只写计划文件，不回滚、不改 pom
- 验证：更新面板断言，覆盖两行按钮文案、同行布局与悬浮提示

## 0.32.5

- 过期计划的三条路放到同一行：升级计划、重新生成、AI 分析，等宽三列，不再上下分开
- 计划过期/偏离时隐藏“AI 处理”模块：旧计划不能再被 AI 消费；需要 AI 时只能先用只读的“AI 分析”判断方案，等计划有效后再开放
- 复制 AI 指令前增加服务端门禁：`stale`/`drift` 直接阻断并提示先升级/重新生成计划，不再自动改计划
- 验证：新增同一行布局、AI 模块隐藏与过期计划阻断断言

## 0.32.4

- 计划过期时新增“AI 分析后再决定”：复制一条只读决策指令，让 AI 读取 pom、旧计划、差异、issues 与策略，逐项判断该 rebase、重新生成还是先人工处理；用户确认前不写计划、不写 pom
- 两个计划按钮保留分开：rebase 保留原目标版本，重新生成会重新推导目标版本，二者语义不同；AI 分析作为第三条路，避免用户在不知道差异时二选一
- AI 分析明确禁止 apply 旧计划；选 A 才允许 `quality_upgrade_plan` 传 `rebasePlanId`，选 B 才重新生成，选 C 先停下
- 验证：新增面板断言，覆盖 AI 分析按钮、复制指令与禁止 apply 旧计划

## 0.32.3

- 计划过期不再重复提示：顶部说明行不再重复黄色警告卡里的“pom 改过、计划过期”，只保留一处原因
- 新增明确的“升级计划（保留目标版本）”主按钮：按当前 pom rebase，保留原计划目标版本；另保留“重新生成计划（重新推导版本）”作为次选
- 过期计划不再直接交给 AI：点击“AI 处理”时先自动 rebase 到当前 pom，再把新 planId 与基线写进指令；`drift`（已有落盘又被改）仍阻断，必须先重新决定基线
- 验证：新增面板静态断言，覆盖重复文案、rebase 按钮与 AI 前升级链路

## 0.32.2

- 启动复用更准确：`sameScanInputs` 现在同时比较 `gitHead` 与 `gitStatusHash`，HEAD 相同但工作区有改动也会重扫，不再误判“输入未变”
- 减少意外重扫：`qualityCenter.scanOnSave` 默认改为 `false`，避免切到面板时自动保存触发扫描；需要保存即扫可在设置中显式开启
- 扫描卡不再自相矛盾：真正开始扫描时把“输入未变（复用）”改成“重扫中：<原因>”，并记录开始扫描日志
- 验证：新增“git HEAD 相同但工作区改了 → 必须重扫”断言；`npm run verify:all` 全绿

## 0.32.1

- 运行态防误报：面板不再把“状态仍为 running、但阶段已结束且长时间无工具活动”的轮次显示成“正在执行”，改为“本轮未收尾 · 空闲 N”
- 状态一致：状态卡与消息栏共用同一判定；消息栏按 actor 显示 `AI（MCP）` / `CLI`，不再把 CLI 轮次误标成 AI
- CLI 阶段：`cli:scan` / `cli:build` 进入 `baseline_scan` / `baseline_build`（或复扫/静态修复），不再停在 `idle` 造成“执行中 + 空闲”同屏
- 验证：`verify:runstate` 增加 CLI 扫描阶段断言，`verify:panel` 增加“未收尾不冒充执行中”和 actor 标签断言

## 0.32.0

- 计划计数同源：`plan.json` 新增 `counts {total, eligible, blocked}`；旧计划由 `checkUpgradePlan` 现算，进度分母只用 eligible，skipped 与策略阻断统一计入 blocked
- 进度可读：`quality_next`/`quality_status` 与面板显示“已落盘 x/eligible 可执行（blocked 阻塞）”，不再拿 22 个计划项当 5 个可执行项的分母
- 差异摘要：`stale`/`drift` 返回 `diffSummary`（hunk 数与前 3 处文件/行号/旧值→新值），面板在门禁卡直接展示，不再只给两个哈希
- 计划 rebase：新增 `upgrade plan --rebase <planId>` 与 MCP `rebasePlanId`；保留原候选目标版本，只按当前 pom 重算 currentVersion，skipped 原因原样保留，新计划回到 pending
- 计划生命周期：`index.json` 增加 `active`；新计划写入后旧活动计划标 `superseded`；面板计划历史只铺开活动 + 最近 2 个，其余折叠；旧计划 log/revert 仍可读
- 复用可见化：扫描卡显示“结果 HH:mm · 输入未变（复用）”或“重扫中：pom.xml 在扫描后被改过”；非 git 仓库用 `pomHash + 源文件最大 mtime` 兜底
- 验证：`verify:upgrade` 180 项通过、`verify:panel` 全绿、`npm run verify:all` 全绿

## 0.31.4

- 扫描新鲜度抽成 `scanFreshness()`：最近一次构建只到 `compile` 且本次扫描包含 Trivy（全量或 `only=trivy`）时，`quality_scan` 返回 `cveEvidenceValid=false` 与 `freshnessWarning`，Trivy 结果不能作为 CVE 验收证据
- 全量扫描不再漏检：旧逻辑只在 `phase=apply && only=trivy` 时提示，全量复扫会给出“看起来完整、实际读旧 jar”的结果；现在只看 build gate，不看 run phase
- `scanFreshness` 固定返回 `includesTrivy/compiledOnly/cveEvidenceValid`，便于面板和后续自动门禁复用；非 Trivy 扫描、`package` 构建、无构建记录均不误报
- 验证：新增 `verify:freshness` 5 项断言并纳入 `verify:all`；`npm run verify:all` 全绿

## 0.31.3

- `quality_rule_family` 写入校验：只接受当前 `RULE_FAMILY_TABLE` 中存在的 `familyId`；未知 ID（含 backlog 规则名）返回 `isError` 与 `validFamilyIds`，且不写 `rule-family-decisions.json`
- 校验抽成 `applyRuleFamilyDecision()`（`ruleFamilyState.ts`），同时拒绝非法 `status`，避免覆盖已有决定
- `ruleFamilies.ts` 新增只读查询 `ruleFamilyIds()`/`isRuleFamilyId()`，规则表保持唯一合法集合
- 发布策略全字段生效：`requireTests=false` 不再强制“测试未执行”条件；`maxManualItems` 超出阈值时降为 `conditional`，不再让惰性字段只声明不生效
- 账本一致性：`completion.manual` 与 `counts.manual` 同源；`completion.eligibleRemaining` 改为逐项求和，AI 额外声明的可执行项进 `declared-eligible`；计划分母排除策略拒绝/跨大版本阻断项
- 范围覆盖补齐 `consolidation`：依赖收敛建议计入人工项与 `scopeCoverage`，不再在全量授权下被漏掉
- 验证：`verify:families` 增加已知族可写、未知 ID 拒绝且零写入、非法状态不覆盖断言；`verify:upgrade` 增加策略矩阵、账本/计数/范围对账；`verify:all` 164 通过

## 0.31.2

- 运行收尾标记：`RunState` 新增 `closedAt/closedStatus`，只有 `finishRun` 写入；`runSnapshot` 暴露 `closed/open/needsContinue/idleMinutes/continueHint`，未收尾的空闲轮次不再被读成“已完成”
- 续跑守门：`beginRun` 改为“未收尾就复用”，空闲超过 30 分钟也不再新建 run 或重建基线（无计划时最多 24h、有活动计划时 12h）；收尾后 `ensureRun` 强制开新一轮
- 状态与下一步：`quality_status` 同步 run 字段并在未收尾时追加入口提示；`quality_next` 在 `done`/`clean` 但 run 开着时降级为 `unfinished`，`handoff.md` 增加本轮运行行
- 面板：消息栏新增「本轮未收尾 · 空闲 N 分钟」与「继续本轮」，`continueRun()` 复用 runId 与基线；收尾后点击只提示已收尾
- 修正 `newRunId()` 同秒同 pid 冲突：追加 4 位随机后缀，收尾后立刻继续或并发开轮不再共用 runId
- 验证：`verify:runstate` 增加未收尾/空闲提示/空闲复用/收尾关闭/收尾后新 run 5 项断言

## 0.31.1

- 规则族决定持久化：新增 `quality_rule_family` 工具与 `.quality-center/rule-family-decisions.json`，支持整族 `accepted/rejected/manual`；`finalize` 读取决定，未决定的族仍计入可执行项，拒绝后转人工并允许收尾（`conditional`）
- 可执行项账本：`final-report.json` 增加 `completion`，把未落盘计划、静态规则族、backlog、密钥/策略阻断逐项列出；`eligibleRemaining` 取“AI 声明 / 计划剩余 / 未决定规则族”三者最大值，不再只信单一数字
- 授权范围覆盖矩阵：`scopeCoverage` 显示 upgrade/code/secrets/static 是否已进入阶段、还有多少项未处理；未进入阶段的授权范围只作为条件项，不冒充已完成
- 项目级发布策略：新增 `.quality-center/release-policy.json`（`minExecutedTests` / `requireTests` / `maxManualItems`），`integrate` 生成默认文件；测试门槛不再硬编码为 10
- 风险审计：`accepted-risks.json` 仍为当前快照，新增 append-only `.quality-center/risk-audit.jsonl`，记录接受、续期、撤销；风险事件与当前快照分离
- 收尾语义拆分：`status=completed` 只表示本轮 run 收尾，另给 `runClosed` 与 `releaseReady`；面板同步显示“本轮收尾/发布就绪”，避免把“收尾完成”读成“可上线”
- 构建计数修正：`packageBuilds` 只统计 `ok=true && gate=package`，失败 package 不再消耗成功配额；`quality_scan` 在 apply 阶段仅 compile 后扫 Trivy 时返回 `freshnessWarning`，提示可能读旧 jar
- 验证：`verify:runstate` 增加失败 package 不计数断言；`verify:upgrade` 增加规则族未决定/拒绝、发布策略、风险审计、`quality_rule_family` 工具与 integrate 默认发布策略断言；`npm run verify:all` 161 通过

## 0.31.0

- 计划状态拆成 `stale` 与 `drift`：pom 在计划生成后被改过但 **0 项落盘** 时判 `stale`（计划过期），只给一条警告 + “重新生成计划（`--replace`）”，不再作为永久阻塞；已有落盘后再手改 pom 仍判 `drift`，继续拦写入与构建
- 启动扫描改为按输入复用：`ScanResult` 记录 `inputs`（pomHash / git HEAD / git 工作区改动），`issues.json` 同步落盘；打开项目时输入没变就复用上次结果，变了才重扫，并把“为什么重扫”（pom 被改 / HEAD 变 / 工作区有改动）写进输出日志
- `quality_upgrade_check`、`upgrade check`、`quality_build`、`quality_next` 同步识别 `stale`：CLI 显示“计划已过期”并提示 `--replace`，构建门禁只对 `drift` 拒绝，`stale` 放行但结果仍标记为不可作计划验收证据
- 面板“注意”卡新增「计划已过期（pom 已变）」，`verify:upgrade` 新增 stale/drift 与扫描输入复用断言

## 0.30.1

- 构建检查点补硬上限：`RunState.packageBuilds` 记录本次 run 的 package 次数；达到 4 次后活动计划改用 compile，收尾 package 最多为第 5 次，超过 5 次也强制 compile
- `runSnapshot` 暴露 `packageBuilds`，面板/状态可核对是否触顶
- `check-rule-families` 增加 `packageBuilds` 上限断言（第 12 组、已 applied 且已 5 次 package 均回到 compile）

## 0.30.0

- 新增静态规则族影子分类：`ruleFamilies.ts` 用数据表把 10 个 Top 规则族分到 informational / batch-auto / batch-confirm / manual；`final-report.json` 增加 `ruleFamilies` 与表外 backlog，首轮只 dry-run
- 规则族批量确认 UX：prompt 要求每族只确认一次；拒绝整族登记 `carryover(manual, target=family:<id>)`，不逐条追问；面板显示族名、数量、处理方式
- 构建检查点：活动中计划每组自动 `compile`，第 3/6/9 组与全部落盘时 `package`，避免一个 run 反复 package；`chooseBuildGate` 可测试
- 续跑稳定性：存在活动计划时 30 分钟窗口外也复用 `runId`/基线（12 小时），不因 reload 清掉“修复前”快照
- 风险到期审计：接受风险必须带 `expiresAt`；过期自动降级 `blocked`，7 天内到期进入条件项
- 发布就绪度面板补齐规则族与 backlog；`verify:all` 增加规则族/构建检查点断言
- 文档归档：PROJECT-STATUS 与 OPTIMIZATION-PLAN 追加批次 2/3 实施状态

## 0.29.0

- `quality_finalize` 增加完成契约：`eligibleRemaining` 大于 0 时拒绝收尾；未传时按未落盘计划项推导，不能把 pending 计划当已完成
- `quality_finalize` 增加风险卡 `risks`：P0 未接受时 `status=blocked`，接受后写 `.quality-center/accepted-risks.json`；`acceptedBy/acceptedAt/mitigation` 缺一不可
- `final-report.json` 增加 `status`、`counts`、`risks`、`readiness`；`final-report.md` 不再以「下一步」结尾，改为「修复完成度 / 风险与接受 / 发布就绪度」
- 发布就绪度三级：`blocked`（P0 未接受、构建失败、密钥未清理、可执行项未清零）/ `conditional`（已接受风险、策略阻塞、人工项、测试不足）/ `ready`
- `SPRING_ENDPOINT` 标记为 informational：报告与面板同时显示 SpotBugs 原始 338 / 有效 261 / 信息项 77，不进入待修分母
- 面板结果卡展示发布就绪度、五类计数、风险卡摘要；不显示“构建成功”就当作可上线
- 新增 `docs/risk-cards/RISK-CARD-TEMPLATE.md` 与 `R-REDIS-SERIALIZER-01.md`，补齐 Redis 32 个 key 常量、A/B/C、回滚、验证和接受记录格式
- `resources/agent-prompt` 与 `quality_next` 的 done 文案同步完成契约：有可执行项继续修，P0 未接受不得收尾

## 0.28.21

- `quality_finalize` 增加静态阶段门禁：本次授权范围含 `all/static`、且 SpotBugs/qcsec/astgrep 仍有问题、但没有 `quality_phase(static_fix)` 声明时，拒绝收尾并说明还剩多少条
- 运行态记录本次 `scopes` 与显式声明过的阶段 `declaredPhases`，避免 build 的兜底阶段冒充 static_fix
- prompt 明确：静态阶段不是可选项；`consult` 模式也不能以“需要逐项确认”为由整段跳过，至少先产出第一批 1-5 条 diff
- `quality_next` 的 done 文案改为：若授权含静态/密钥，继续对应阶段，不要直接 finalize

## 0.28.20

- 上一轮复盘未回答时不默认执行 A，只做只读复盘与候选验证，不落盘；用户明确选择后再继续

## 0.28.19

- `quality_finalize` 新增 `carryover` 参数：AI 收尾时把「失败未落盘 / 已隔离 / 未完成 / 待人工」按类登记，写入 final-report.json 与 final-report.md 的「中途失败与待处置」段
- 下一轮启动的复盘段直接读取这些登记项，不再依赖聊天记录；failed/quarantined 项禁止原样重试
- 没登记时不推断“全部处理过”，仍按计划进度与 pomHash 重新核对

## 0.28.18

- 每轮启动前增加「上一轮复盘」：读取 final-report.json，对比 pomHash 判断报告是否 stale，列清失败未落盘、未完成、已失效项，并把失败版本坐标标为 quarantine，禁止原样重试
- 复盘后一次给出三种处置：复核后继续（默认）/ 只做未完成项 / 从当前 pom 重新评估；不额外增加提问轮次
- 最终汇总要求区分「实际落盘 / 已改未验证 / 仍隔离 / 未开始」，不再把扫描数下降等同全部修完
- 移除最终汇总末尾的复验命令：构建与复扫已在本轮执行，报告已含 exit code、pomHash、tests 状态；该命令只在无 MCP 的交接场景输出

## 0.28.17

- AI 范围操作压缩为一行：按钮改为「AI 处理」，范围/严重度/策略三个选择器缩小宽度并禁止换行，窄面板下不再拆成三行
- 上一轮修复结果摘要里的「已生效，非当前」说明替换为「查看报告」按钮，不再占用文字位置；原来的独立报告按钮移除
- 策略选项文案缩短为「仅可逆 / 语义确认 / 跨版本」，完整说明保留在 tooltip

## 0.28.16

- AI 范围条新增「策略」选择：只做可逆 / 语义改动确认 / 含跨版本确认；策略只决定 AI 能提出到什么程度，所有非可逆项仍必须先给 diff、风险、回滚并等用户确认
- 复制给 AI 的指令按策略注入边界：`safe` 只自动写确定性小改；`consult` 可提语义重构、依赖收敛、静态人工项；`deep` 可把跨版本/架构调整纳入方案，但逐组确认
- 范围边界不再一律写“架构只报告”；`consult/deep` 下静态与合并范围允许提出语义重构方案，但仍禁止未确认写盘
- 明确说明：git 只能回滚代码，不能回滚运行时故障、数据写入、缓存格式变化、外部调用；不可逆项必须先确认

## 0.28.15

- 当前计划即使遇到 pom/计划漂移，也不再让「生成升级计划」占蓝色主区域；主入口固定为「AI 处理已选范围」，「重新生成计划（只生成计划）」降为次要操作
- 上一轮结果只保留数字、构建/测试与报告入口；旧计划的待授权、跨版本、剩余项不再放在历史详情里提供按钮，避免历史 1 项和当前 2 项混用
- 当前页的待授权项直接显示并带「逐项授权」入口，计数取当前活动计划，不再从上一轮 final-report 取
- 计划生成增加 JDK 下限过滤：Spring Boot 3+/Spring 6+/Security 6+/Kafka 4+/AMQP 3+ 等目标版本在 Java 8 下直接进 skipped，不再作为可执行 cross-line 候选；需要先升 JDK 的项会写清原因
- 静态缺陷范围文案改为「可逐条尝试 N · 仅可逆小改」，不再暗示 AI 会修完所有 SpotBugs

## 0.28.14

- 修复升级预览“只看最新扫描、重新生成计划”导致的待确认项漂移：改为只读当前活动计划，上一轮报告显示 1 项时不会在预览里突然变成 2 项
- 升级预览页增加「返回」按钮；取消/返回都回到质量中心面板，不再只能停在预览页
- AI 收尾完成后自动在编辑器页签打开 `final-report.md`，同一报告只打开一次，避免反复抢焦点
- 结果卡只保留一个蓝色主操作「AI 修复剩余项」；逐项授权、跨版本说明、只报告项尝试降为对应行内的小入口
- 复制给 AI 的指令改为两阶段确认：需确认项先只输出清单并停止，用户明确确认后才调用 `quality_*` 写入
- 新增 MCP 工具 `quality_upgrade_authorize`：用户确认后按包写 dependencyManagement 白名单并重新生成计划，AI 不必再让用户回面板点授权
- 计划审阅规则：每个候选必须说明「引入路径 + 代码是否仍使用 + 动作（升级/锁定/排除/移除/迁移）+ 兼容性 + 回滚」，不能把“有修复版本”当成“应该升级”

## 0.28.13

- 当前计划不再重复显示“当前计划 · 待执行 / 升级计划 0/60 · 当前问题 663”标题行，扫描总览已经包含这些数字
- 当前计划的主操作改为「AI 处理已选范围」，蓝色主按钮；手动继续升级降为“其他操作”里的次要按钮
- 依赖收敛、跨大版本、静态人工项统一计入“需确认”；范围提示明确：AI 先给方案或 diff，等用户确认后继续执行，不再直接跳过
- 复制给 AI 的指令追加“确认后继续”规则：用户确认后立即调用 quality_* 执行，不需要重新复制指令

## 0.28.12

- 当前计划标题不再写“已落盘 0/60”，改为“升级计划 0/60 · 当前问题 663”，明确 60 是依赖项、663 是问题总量
- 有结果时左上角扫描按钮降为次要图标，提示改为“重新扫描：刷新问题结果，不推进当前计划”，不再和当前计划抢主操作
- 当前计划下的 AI 入口合并为一个「AI 处理已选范围」，范围、严重度在同一处选择；不再拆「AI 继续修剩余项」和「只修静态」两个按钮
- 复制给 AI 的指令追加“上一轮扫描留给用户确认的问题”，包含上一轮待授权间接依赖与跨大版本项，并明确标为历史参考

## 0.28.11

- 上一轮结果恢复“查看修复报告”入口；待授权、跨大版本、剩余项等需要确认的内容重新显示，只隐藏旧的“下一步”与旧计划按钮
- 当前计划“其他操作”恢复「AI 继续修剩余项」，与「只修静态缺陷 375 项」并列；前者把当前计划、剩余分类、构建门禁和阻塞边界一起交给 AI
- 当前计划在进入跨大版本组之前，直接提示“另有 N 项跨大版本待确认”

## 0.28.10

- 历史明细只保留结果数字，隐藏旧的“下一步怎么做”和旧计划按钮，避免和当前计划争主操作

## 0.28.9

- 已有计划直接进入当前计划，不再先让用户选「升级依赖 / 全部依赖」路线；路线选择只保留给还没有计划的首屏
- 首屏标题改为「当前计划 · 待执行/执行中」，删除上一轮与新一轮关系的说明段落
- 上一轮修复结果默认折叠并移到页面底部，只保留一行「已生效，非当前」入口
- 静态缺陷不再全部归为业务语义：范围显示「AI 可试 375 · 人工 20」，当前计划页提供「AI 修静态缺陷」入口，AI 先给 diff、确认后写入
- 最终报告与结果卡同步修正 SpotBugs 描述，不再把编码/防御性规范说成业务逻辑问题

## 0.28.8

- 上一轮修复结果默认折叠为一行历史：显示「805→663 · 计划 8/10 · 已生效，非当前」，需要时才展开明细
- 面板首屏只保留本轮扫描结果和当前计划；顶部 AI 状态卡不再重复上一轮的 805→663 与 8/10
- 明确两轮关系：上一轮已落盘项仍计入当前账本；新计划 `0/N` 是下一步待执行，不是回滚重来
- 上一轮的授权/跨版本/只报告入口仍保留在折叠明细里，不影响查看和继续处理

## 0.28.7

- 扫描进行中不再让结果卡冒充当前结论：顶部验收消息、结果卡标题都标注「正在重新扫描 / 重扫中」，并提示扫描完成后刷新
- AI 通过 MCP 推进时，保存代码不再触发额外复扫，避免 AI 自己的 `quality_scan` 与保存扫描叠加，出现“已有结果却还在扫描”
- 扫描结束后仍按原逻辑刷新账本和结果卡；用户手动保存代码的自动扫描不受影响

## 0.28.6

- 最终报告补齐剩余项：待授权间接依赖、跨大版本、只报告项、密钥分别列出包/版本/CVE/原因，并给下一步决策
- 最终报告补齐计划分组进度、测试失败/错误/跳过数、门禁与耗时；面板结果卡优先读报告里的 `remaining`，报告与面板同一口径
- 结果卡新增「尝试修复只报告项」：用户明确要求后，AI 先给 diff、逐条确认才写入；密钥永远排除
- 待授权按钮改为「授权覆盖 N 项」，明确这是按项写 `dependencyManagement` 的授权入口
- 修复收尾消息在 `renderMessages` 里误用未定义变量导致面板空白的问题

## 0.28.5

- 范围下拉从“类别计数”改为真实执行口径：每一类拆出「可自动 / 需确认 / 只报告 / 待授权」，不再让“全选 5 类”被误读成“全部都会改”
- 范围下方新增汇总条：已选 N 项、自动 X、需确认 Y、只报告 Z，另有待授权项单独标出；切换类别即时更新
- 「AI 修复」只在当前范围存在可自动写入项时启用；只选密钥等纯报告类别时禁用，并提示“只能报告位置，需先人工轮换”
- 范围菜单按内容宽度展开，明细不再被窄下拉裁切

## 0.28.4

- 收尾后如果又生成了新计划，不再把上一轮验收整块隐藏：保留结果卡，标成「上一轮修复结果」，并说明数字只代表上一轮
- 结果卡的剩余项改为读 `final-report` 自己那份 `plan.json`，不再用当前新计划的 skipped/cross-line 凑数
- 账本在收尾后又扫过一次时，同样保留上一轮结果并标注来源，避免用户看到空白面板

## 0.28.3

- 面板新增「本次修复结果」卡：按来源展示修复前 → 修复后与下降数，不再只有总数
- 收尾后直接列出剩余项及原因：待授权间接依赖、跨大版本、只报告需人工判断的静态/安全项，并给出每类下一步
- 新增「复制剩余项给 AI」：把剩余包、版本、CVE、边界、构建门禁和不可越过的阻塞写成一段续跑指令
- 新增「查看最终报告」「手动逐项处理」入口；手动入口直接滚动到问题列表
- 修复结果卡会在收尾后又生成新计划时隐藏旧验收，避免结果数字和下一步混用两套计划

## 0.28.2

- 升级过程留档：`plan` / `apply` / `revert` / 构建门禁各记一条事件到 `.quality-center/upgrade/upgrade-events.jsonl`，带来源（panel / cli / mcp / build）、前后哈希、包名、失败原因码与耗时
- 新增 `.quality-center/upgrade/index.json`：汇总每个计划的状态（pending / partial / applied / reverted）、进度、分组与最后动作，跨会话可直接读
- 门禁结果落 `<planId>/gates.json`；面板复扫事件记录升级前后依赖漏洞数与消除数，`qc build` / `quality_build` 命中活动计划时同样记门禁事件
- 回滚不再丢轨迹：回滚前的 `steps` 快照写进事件与 `reverted.json`，`steps.json` 仍按原语义清空
- `apply` 失败细分原因码（pom-drift / unknown-state / not-in-plan / cross-line-denied / policy-blocked / locate-failed / plan-mismatch），便于统计策略拒绝与定位问题
- 新增 `quality-center upgrade log [目录] [--plan id] [--limit N] [--json]`，直接读事件流与计划索引；`verify:upgrade` 增加 14 项事件日志断言

## 0.28.1

- AI 交接 prompt 的版本边界、框架目标、buildGate、分组顺序改为从 `plan.json` / `upgrade-policy.json` / `pom.xml` 推导，不再写死 Java 8 / 2.7.18 / package
- 启动前确认项与默认参数共用同一份边界事实；两者冲突时以 `qc next` 状态机为准
- `quality_agent_brief` 与 `qc prompt --json` 新增结构化 `facts`（boundary / 门禁 / 分组 / 确认项），面板与外部 Agent 不必解析 prompt 文本
- 详细阶段流程移入 `handoff.md` 的「执行流程」，prompt 从约 80 行压到 51 行，锚点与硬约束保留
- 新增 `verify:prompt`：用 Java 8 / Java 11 / 已授权 Java 17 三种项目校验边界与门禁，并禁止源码回写版本或门禁字面量
- 修复面板「复制给 AI」在 drive 模式只给固定短文案、不含项目边界的问题；`suggest` / `projectProfile` 的升级目标同样改由策略与版本表推导

## 0.28.0

- 多项目工作区：顶部「项目」下拉切换当前项目，扫描、修复、升级、构建、报告只作用于当前项目
- 其他项目只显示上次扫描摘要，不合并问题、不自动全量扫描
- 保存文件只重扫当前项目；保存到其他项目时标记「有改动」，不自动切换
- 项目清单支持 `quality-center.workspace.json` 显式声明，未声明时自动识别独立 Maven / Gradle 项目，Maven 聚合模块不拆分
- 每个项目的扫描缓存、issues、计划、基线、报告继续隔离在各自 `.quality-center`
- 新增命令「质量中心：切换当前项目」

## 0.27.80

- 报告「详细清单」不再带“（默认折叠）”字样
- 「其余修复建议」折叠内容改成与上方一致的编号列表，不再用 H3 大标题
- 优先处理与其余建议不再截断正文，修复第 2 条建议末尾被省略号截断的问题

## 0.27.79

- 报告改版：开头直接给核心看板、严重度分布、来源分布、高风险组件 Top 5、问题集中文件 Top 5
- 严重度/来源分布用方块条形图，占比与条长一致，重点一眼可见
- 修复建议只展开前 5 条，其余折叠
- 完整 CVE 明细与逐文件问题清单全部放进默认折叠的「详细清单」
- 修复从 `issues.json` 恢复结果时 `package` 未映射回 `packageName`，导致依赖组件名丢失

## 0.27.78

- 报告改用 `markdown.showPreview` 在当前编辑器组打开，不再用 `showPreviewToSide` 每次新建侧边编辑器窗口
- 打开后主动刷新 Markdown 预览，既复用原页签又能看到本轮最新内容
- 移除了「先关旧页签再开」的逻辑，避免每次点击都表现为新标签页

## 0.27.77

- 启动时若已恢复上次扫描结果，不再自动重新扫描；直接展示旧结果，由用户点扫描
- 启动自动扫描只保留给「从未扫描过」的项目；`scanOnStartup=false` 可完全关闭
- 扫描进行中点「查看报告」不再用旧结果覆盖报告，提示扫描完成后再打开
- 扫描完成后重开报告会先关闭旧预览页签，确保展示本轮最新内容

## 0.27.76

- 修复总览「查看报告」点击无反应：报告按钮不在 `msgbar` 的点击委托范围内，改为单独绑定消息
- 0.27.75 的自动打开报告、报告生成与设置项保持不变

## 0.27.75

- 每轮扫描后始终生成 `.quality-center/report.md`，不再依赖 `exportForAgent` 开关
- 手动扫描完成后自动在编辑器页签打开 Markdown 报告；保存触发的扫描不自动打开
- 总览右上角新增「查看报告」，可随时重新打开本次扫描报告
- 新增设置 `qualityCenter.report.openAfterScan`，默认开启，可关闭自动打开

## 0.27.74

- 扫描结果总览保留 6 格，标签标明合并来源：`代码质量+语义`、`静态+配置`
- 每个汇总格增加悬停明细，例如 `Checkstyle 88 + AST 语义规则 20`、`SpotBugs 377 + 配置安全 20`
- 依赖升级、可自动修复、人工判断等非来源分类也补充说明，避免被误认为能与下方标签直接相加

## 0.27.73

- AI 修复新增「严重度」下拉：全部 / ≥ 低危 / ≥ 中危 / ≥ 高危
- 选择会写入 AI 指令：只处理该等级及以上，低于该等级只报告
- 范围选择器宽度收紧，与严重度下拉同排展示

## 0.27.72

- 开始扫描按钮与 AI 修复按钮统一为固定蓝色底（`#0e639c`），不再跟随主题被渲染成灰色
- 悬停色统一为 `#1177bb`

## 0.27.71

- 扫描设置新增「手动扫描后运行 OpenRewrite 深度预演」，默认关闭；只生成 diff，不改源码
- 普通扫描完成后，工作台新增「深度重构（OpenRewrite）」建议条：可单独预演，发现可改文件后打开预览
- 深度预演加速：多模块 `-T 1C`、跳过测试编译与 Checkstyle/SpotBugs/Jacoco 等无关插件；工作区未变时复用缓存
- 深度预演只在手动扫描后自动触发，保存触发的扫描不叠加 Maven

## 0.27.70

- 三张手动卡改为等高拉伸：标题禁止换行，说明固定两行，按钮不换行，三卡高度与按钮基线完全一致
- 自动修复按钮文案缩短为「安全修复 86」，不再因换行撑高

## 0.27.69

- 三列手动卡改为内容高度固定两行说明，三张卡同高、按钮同一基线，不再出现多余空白
- 去掉「手动处理」分组标题
- AI 修复按钮移到范围下拉左侧，操作入口优先

## 0.27.68

- 修复打包遗漏：0.27.67 的 VSIX 误用了旧 out 目录，导致绿色高亮、单行总览、三列手动卡和编辑器预览页签都未生效；本版重新打包并包含全部改动

## 0.27.67

- 「查看升级方案」不再在侧边栏展开依赖计划，改为直接打开编辑器「依赖升级预览」页签

## 0.27.66

- 扫描总览的六个汇总格子从「标签一行、数值一行」改为单行左右对齐
- 手动处理三张卡改成三列一排，去掉「全部依赖」占整行的布局，减少纵向占用

## 0.27.65

- AI 修复框的绿色高亮进一步提亮，改用更鲜明的 #3fb950 边框与绿色光晕

## 0.27.64

- 修复工作台首屏去掉「修复工作台 · 先选处理路线」标题，总览直接置顶
- AI 修复框高亮改为更明显的绿色：绿色边框、浅绿底和绿色光晕
- 手动处理三张卡的操作按钮压缩为与 AI 修复按钮同高的小按钮，宽度自适应，减少行高占用

## 0.27.63

- AI 路线只保留一个「交给 AI 修复」按钮和「首选」标签，删除路线说明、AI 编排说明、复制方式说明、MCP 说明共四段重复解释
- 删除「为什么 AI 优先」卡片；「全部依赖」改为占满整行的风险卡，手动路线保持三块
- 路线选择页标题统一为「先选处理路线」，并去掉标题下重复的同一句说明
- AI 入口改为「AI 修复」按钮，用金色 ★ 标识首选；AI 框使用聚焦色边框、浅蓝底和轻微光晕高亮

## 0.27.62

- 路线选择页彻底去依赖化：标题下不再显示「已落盘 0/10 · 19 项待决定」，改为「先选一条处理路线」
- 总览在路线选择页把「待决定」换成「人工判断」，并隐藏「19 项间接依赖待你授权」的说明；依赖决策只在进入升级路线后出现
- 计划态与待写入态的说明统一为「扫描完成；先选一条路线，写操作都会先预览」，不再提前暗示依赖升级

## 0.27.61

- 扫描完成后改为「先总览、再选路线」：默认只展示总览与路线入口，不再把依赖升级提醒、待决定项和升级主按钮同时铺在首屏
- 只有用户选择「升级依赖」后，才进入依赖升级路线并显示属性覆盖提醒、待决定项、依赖阻塞和「升级计划明细」；其他路线不再混入依赖专属内容
- 「修复明细」收缩为「升级计划明细」，只保留依赖候选与跳过项；代码质量、密钥、静态与配置的逐项明细不再出现在升级路线
- 路线入口改为 AI 优先：首选「交给 AI 修复」，并说明 AI 会通过 MCP 调用插件的扫描、自动修复和依赖升级工具；手动升级、自动修复、全部依赖作为可选路线排在后面
- 新增「更换处理方式」返回入口；仅在没有落盘时允许返回。已有落盘步骤或已应用计划会自动留在升级路线，避免上下文丢失
- 升级路线移除「安全自动修复」和 OpenRewrite 高级入口，避免用户选了依赖升级后仍看到跨类别操作
- 路线切换使用扫描时间作为 key：新扫描自动回到路线选择，旧状态刷新不会重置用户当前路线
- `verify:all` 120 项通过

## 0.27.60

- 修复扫描后的信息顺序：先展示「扫描结果总览」，再给出处理方式；不再一上来就用主按钮替用户选依赖升级
- 总览新增依赖升级、可自动修复、代码质量、静态与配置、密钥、待决定六类计数，并标出「N 个依赖覆盖 M 条 CVE」
- 计划刚生成、还没落盘时改为四种并列入口：升级依赖、自动修复、全部依赖一次升级、交给 AI 修复
- 「全部依赖」明确为一次升级全部依赖，标为高风险；跨大版本仍跳过，不冒充“全部修复所有问题”
- 保留「怎么选」提示：先依赖升级消 CVE，再自动修复确定性问题，剩余静态/语义/密钥交给 AI 或人工
- 底部原「修复总览」改名「修复明细」，只作为展开明细，不再承担首屏总览职责
- 计划执行中、构建失败、复扫验收等验证态仍保留单一「推荐下一步」，避免在门禁中间误切路线

## 0.27.59

- 修复工作台把阻塞、警告和「待决定依赖」移到主按钮上方，不再藏在折叠的「修复总览」里
- 待决定的间接依赖改为一条说明，不再重复放「打开升级预览」按钮；主按钮会直接打开可逐项授权的预览
- 直接依赖都处理完、只剩间接依赖时，主按钮改为「处理待决定 N 项」，不再误导成「重新扫描验收」
- 写入过计划后，「其他操作」始终提供「回滚到计划前」，并在按钮上标注高风险
- 次级操作统一提示“先预览、确认后写入、失败可回滚”
- 扫描或修复执行中，工作台写操作统一禁用并显示原因，避免重复触发
- 未扫描、扫描 0 项时也展示修复工作台空状态，不再只靠消息栏提示
- 窄面板下阻塞条、待决定条和回滚按钮允许换行

## 0.27.58

- 面板「修复方案」重构为「修复工作台」：主按钮只跟随当前状态变化，统一下一步动作
- 工具栏移除「深度修复」「升级依赖」两个写操作图标，避免与计划卡入口重复
- 自动修复改名为「安全自动修复」，AI 入口改为「交给 AI 修复 · 全部 5 类」，并明确只复制提示词
- 「深度修复」和「全部依赖一次升级」收进可折叠的「高级修复」，并标注会改源码 / 改 pom
- 原「修复方案」明细改为「修复总览」，保留计划、收敛、代码、密钥、静态的可读明细
- 面板消息栏不再重复出现「一键修复」，修复入口集中到工作台

## 0.27.57

- 「依赖升级预览」页把 19 项传递依赖直接内联展示，和可升级项同页可见，不再关闭当前页签或跳独立页面
- 每项展示当前版本、修复版本、CVE 数和引入方，支持逐项勾选、全选，再按项授权后重新生成计划
- 打开预览页不再额外跑 `mvn dependency:tree`，直接复用已有依赖树与计划数据，避免空白等待
- 面板里的「需要你决定」入口改为「打开升级预览，一并选择」，不再单独打开只有 19 项的页面

## 0.27.56

- 修复「依赖升级预览」页仍显示原始 `allowDependencyManagement=false` 和裸 19 项清单：改为「需要你决定」说明，并加「查看 19 项与处理方式」入口
- 修复方案折叠摘要增加「19 待决定」，折叠状态下也能看到还有多少项需要用户决定
- 旧版已打开的预览页不会自动重绘；关闭后重新点「手动执行」或重新生成计划即可加载新页面

## 0.27.55

- 面板不再直接抛 `allowDependencyManagement=false`：19 项未自动升级改为「需要你决定」，明确这是传递依赖、不是漏扫，并说明原因与下一步
- 新增「未自动升级的依赖」说明页：按包展示当前版本、修复版本、CVE 数与引入方，解释为什么没有按钮
- 支持只授权选中的包写入 `dependencyManagement`（按项白名单），不打开全局开关、不直接改 pom；授权后重新生成计划，仍在预览页逐项确认 diff
- 策略新增 `dependencyManagementAllowlist`，兼容已有 `allowDependencyManagement=false` 配置

## 0.27.54

- 修复「修复范围」下拉框看不清/像消失：箭头改成真实节点，不再依赖 Webview 常吞掉的 `summary::after`
- 把「复制给 AI 修复」放回范围下拉同一行，恢复“先选范围、再复制指令”的操作习惯；上一版把它移到操作区底部，导致下拉和按钮视觉上分离

## 0.27.53

- 修复「修复方案」折叠按钮在 Webview 里不显示：改用真实图标节点，并补「展开 / 收起」文字提示
- 把「复制给 AI 修复」收进修复方案操作区，与「手动执行框架升级」「自动修复可自动项」并列；修复范围只负责选范围，不再自带 AI 按钮
- 手动执行框架升级改成编辑器页签预览：列出本组依赖的目标版本、版本来源与 pom 逐条 diff，允许勾选后执行
- 自动修复改成编辑器页签预览：按文件列出逐行改动（红/绿 diff），支持全选或逐项勾选后应用，不再只弹一个确认框

## 0.27.52

- 「修复方案」标题改为左对齐，展开/折叠图标换成更大的带框按钮，折叠态和展开态都更容易识别
- 手动升级确认窗改用白话：不再只提“构建门禁”，直接列出要升级的依赖、版本和漏洞数；写入后会编译并跑测试，失败可回滚
- 自动修复确认窗列出规则分类、涉及文件和改动范围；不再只给一个总数
- 发布流程恢复：本版通过 GitHub Release 触发 `publish.yml` 发布到 Open VSX，解决 0.27.3–0.27.51 只推 main、没有正式 Release 的问题

## 0.27.51

- 修复范围下拉改成浮层，展开时不再把面板横向/纵向撑大；点击外部自动收起
- 全面修复方案增加「自动修复可自动项 86 项」明确入口；依赖升级和代码修复仍分开执行，避免回滚边界混在一起
- 代码/静态节明确标注：一键修复只覆盖 Checkstyle 确定性规则，SpotBugs / qcsec / astgrep 交给 AI 或人工
- 依赖收敛增加“按当前 pom 与源码 import 统计”的说明，避免被理解成通用建议清单

## 0.27.50

- 计划明细并入「全面修复方案」的依赖升级一节，不再作为独立折叠项
- 全面修复方案补齐全部范围：依赖收敛、代码质量（Checkstyle / astgrep）、密钥、SpotBugs、配置安全 qcsec
- 删除卡片顶部的长段“优先范围”说明和重复的依赖分组 chips；只保留一行元信息
- 阻塞/注意移进全面修复方案展开区，折叠时不再露出零散的注意事项

## 0.27.49

- 全面修复与升级计划合并为一个「质量修复方案」：修复范围收进紧凑多选下拉，依赖升级不再单列成大按钮
- 多选范围支持组合 AI 指令：`copyScopes` 面板消息、Provider、MCP `scopes` 与 CLI `--scope a,b` 全链路打通；包含 `all` 等价全选
- 计划明细、全面修复方案默认折叠；展开后由整页滚动查看，面板不再出现无法滚动的超长内容
- 自检更新：panel 28 项、scope 12 项，新增多选组合与折叠/滚动断言

## 0.27.39

- AI 状态卡移到严重度汇总上方，先看 AI 在做什么，再看扫描计数
- MCP 接入状态改成工具栏小圆点图标，不再占用一整行；绿色已接入、黄色需启用、红色配置错误，点击可检测/打开配置
- 修复 AI 状态消失/阶段全灰：CLI 兜底命令不再把 autopilot 运行标成 `done`；工具调用遇到终止阶段会恢复可读阶段；阻塞/待确认也保留阶段进度
- 工具错误改成单行可读摘要（例如“执行失败 · exitCode 1 · gate package · 测试 3 个，错误 1”），不再把整段 MCP JSON 塞进面板
- 修复 `quality_fix write=true` 的 `ENOENT`：补丁目录现在递归创建，确定性修复不再因缺少 `patches/` 整次失败
- 新增 `npm run verify:runstate`；自检 panel 7 项 + runstate 3 项 + upgrade 120 项

## 0.27.38

- 修复面板顶部抖动：AI 运行态不再驱动猫咪进度条和结果摘要显隐，进度条只跟随“面板扫描 / 深度修复”，并去掉空文案导致的孤立 `...`
- AI 执行期间面板进入只读态：隐藏顶部所有操作按钮、升级向导、修复/构建条、问题级“修复/复制”和建议操作，改为展示独立 AI 状态卡：当前阶段、阶段进度、最近工具、更新时间、失败/阻塞、测试跳过与 pom drift
- AI 结束后面板展示 `quality_finalize` 的插件口径验收：基线 → 当前、按来源变化、计划进度、构建/测试；不再把旧计划进度伪装成“AI 还在执行”
- 收尾门禁：`quality_finalize` 拒绝早于源码/pom 变更的旧扫描，强制“改完 → 复扫 → 收尾”，避免 AI 声称完成但面板仍是旧结果
- AI 运行结束后面板自动回到同一份账本；若 AI 没写最终报告，面板自动补一次完整复扫并在完成后刷新
- 新增 `npm run verify:panel` 与 `npm run verify:all`；自检 120 通过 / 0 失败

## 0.27.37

- 新增运行状态层：`.quality-center/run-state.json` + `events.jsonl`，MCP/CLI 每次工具调用都写 `tool.start/tool.end`，固定阶段机 `baseline_build → baseline_scan → fix → plan → apply → static_fix → rescan → finalize`；面板只读投影，不再维护第二份状态
- 面板实时联动：监听 `run-state.json` / 事件 / issues / 计划 / build-result / pom，250ms 防抖重建台账；顶部显示“AI 执行中 / 阶段 / 最近工具 / 多久前更新”，卡住、策略阻塞、测试跳过、pom drift 都有提示；AI 运行中面板写操作锁定并置灰
- 构建契约：`build-result.json` 增加 `planId / drift / tests`；pom 偏离活动计划直接拒绝构建；策略新增 `runTests`（默认 true），强制覆盖 pom 的 `maven.test.skip=true`，并读 surefire 报告区分 `executed / skipped`
- 计划/apply 门禁：新建计划要求当前 pom 的成功构建记录；旧计划里需要新增 `dependencyManagement` 的候选在 apply/check/next 阶段统一跳过并列为策略阻塞，不再只靠 plan 阶段过滤
- 新增 `quality_finalize`：由插件从基线快照、当前 issues、plan steps、build-result 计算修复前/后、按来源变化、首次可见、计划进度、构建/测试与阻塞，写 `final-report.json / final-report.md`；AI 只转述
- 新增 `quality_phase`：AI 进入静态修复/复扫时显式推进阶段，面板不再把手工改代码阶段显示成“依赖落盘”
- 新增确定性修复审计：`quality_fix write=true` 同步保存 before 快照、patch、`fix-result.json`（含 before/after 哈希）；新增 `quality_fix_rollback`，修复后又被改过的文件拒绝覆盖
- 新增 MCP 调用审计 `.quality-center/mcp-calls.jsonl`；`integrate` 为已有策略补齐新键；CLI 写操作也进入 RunState
- 自检 119 通过 / 0 失败

## 0.27.36

- 修复 Trae 等不展开 `${workspaceFolder}` 的客户端：MCP 配置改为项目内 `qc.cjs` 绝对路径并带 `cwd`；面板检测到配置里残留字面量变量时显示 `broken`（“MCP 配置未展开变量”）
- 升级策略新增 `allowDependencyManagement`，默认 `false`：需要新增 `dependencyManagement` 才能固定的传递依赖 CVE 直接跳过并写明原因，不再把 AI 引向手改 pom
- `upgrade plan` / `quality_upgrade_plan` 增加“单活动计划”门禁：已有 `pending/partial` 计划时拒绝再生成第二个（CLI 需显式 `--replace`，MCP 需 `replace=true`），避免一组只落一部分又开新计划
- autopilot 提示词补充：阶段 5/6 不再新建计划；半组落盘视为缺陷并回滚整组；复扫按来源对比，SpotBugs 首次可见不算回归

## 0.27.35

- `quality_agent_brief` 新增 `mode=autopilot`：先做一次目标确认（范围、JDK/框架边界、门禁），确认后一次执行到收尾，不再每步停下等用户
- autopilot 流程覆盖静态问题、确定性修复、依赖升级、构建止损与最终全量复扫；中途只有 JDK 11/17/21、Spring Boot 3、跨线无兼容版本等硬阻塞才再次询问
- 默认保留 Java 8 / Boot 2.7.18，不擅自改 source/target、不跳测试；安全设计、密钥轮换、大范围重构只报告
- 面板“复制给 AI”改为 autopilot 入口：一次目标确认 + 连续执行 + 最后复扫

## 0.27.34

- 打开工具面板时检测 MCP：未配置或异常会弹一次提示，可直接「生成/修复 MCP 配置」
- 新增 `qualityCenter.mcp.notifyMissing`（默认开启），不想被提醒可关闭
- 提醒只在每个面板会话触发一次，不随扫描/刷新反复弹窗
- 状态条同步区分：未配置 → 已配置 → 已接入（真实客户端心跳），配置缺失/服务异常提供对应动作

## 0.27.33

- MCP 服务在真实客户端 `initialize / tools/list / tools/call` 时写 `.quality-center/mcp-client.json` 心跳（客户端名、版本、pid、时间、工具数）
- 面板状态检测读取心跳并校验 pid 是否存活：Trae 已启用并连上后显示“MCP 已接入 · Trae”，不再只停留在“已配置”
- 面板自检客户端 `quality-center-panel` 不写心跳，避免把自检误判成 IDE 已接入
- 心跳文件不进版本库，只作为本地接入证据

## 0.27.32

- 工具面板新增 MCP 状态条：`未配置 / 已配置 / 已就绪 / 异常`，显示识别到的编辑器、配置文件和工具数
- 状态检测不只读 `.trae/mcp.json`，还会启动 `qc.cjs mcp` 发 `initialize + tools/list`，确认服务真的响应
- Trae 的项目级 MCP 需要手动启用/信任，插件没有公开 API 读取该开关，因此 Trae 下自检通过显示“已配置 · 需在 IDE 启用”，不虚报“AI 已能用”
- 状态条支持「检测」「接入/修复」「查看配置」，双击打开 MCP 配置文件

## 0.27.31

- MCP 新增 `quality_agent_brief`：一次返回完整驱动指令 + 当前状态机快照，AI 不再需要用户粘贴长 prompt
- MCP `initialize.instructions` 明确“用户要求全权推进时先调 quality_agent_brief”；面板复制改为一句 MCP 入口指令，CLI 作为无 MCP 的兜底
- JDK 8 路径真实回归：AI 从 Boot 3 冲突回到 Java 8 / 2.7.18，framework 构建成功 15.4 秒，independent 落盘后停在 cross-line（8/11）
- 新增 `quality_agent_brief` 协议断言，自检 113 通过 / 0 失败

## 0.27.30

- 策略新增 `targetJavaVersion`：回答“源码也升 JDK”时，计划会真正包含 `<java.version>` 从旧值到目标值的迁移，而不是只改 Boot 父 POM
- `targetJavaVersion` 与 Boot 3.x 父 POM 一起进入 `framework` 原子组，一次 apply 同步落盘；不再把已授权的 Java/Boot 3 迁移误判为“未知跨大版本”而阻断
- drive prompt 明确冲突调整要写 `targetJavaVersion`，并保留门禁、框架目标、跨大版本的冲突处理项
- 新增 Java 8 → 17 / Boot 2.4.2 → 3.2.12 计划断言（含 `pom.diff`），自检 111 通过 / 0 失败

## 0.27.29

- 启动前确认遇到回答冲突时，不再只“停在 plan”：要求 AI 按用户回答调整 `upgrade-policy.json`（JDK 映射、buildGate、allowNextFrameworkLine），再用 `qc upgrade plan` 生成新计划并对比差异
- 明确 JDK 冲突的两种语义：只换运行 JDK 时计划可不变；源码/框架跨到 Boot 3.x 时必须新建计划单独评估
- 新增冲突调整断言，自检 104 通过 / 0 失败

## 0.27.28

- `prompt --drive` 增加“第 0 步：启动前确认”：先问 JDK、buildGate、跨大版本、属性覆盖与最小编译修复权限，用户回答前禁止 `apply`
- 面板复制提示同步说明“启动后会先问 JDK/门禁/跨版本”
- 新增启动前确认断言，自检 103 通过 / 0 失败

## 0.27.27

- 计划分组把“属性覆盖框架 BOM”的候选并入 `framework` 原子组（如 `okhttp.version`、`mysql.version`），避免框架组单独落盘后必然出现 BOM 解析失败
- 新增该分组的回归断言，自检 102 通过 / 0 失败

## 0.27.26

- `explain` 兼容 Maven 3.6.3 的 `Failure to find ...` 报错形式，`okhttp.version` 覆盖 BOM 时能稳定判成 `property-collision`，不再落成 `unknown`
- 新增该日志形态的回归断言，自检 101 通过 / 0 失败

## 0.27.25

- 确认框文案统一为“执行「组名」”，不再说“只升级”
- 向导用途句改为“你可以直接执行，或复制给 AI 驱动整个流程”，与按钮行为一致

## 0.27.24

- 升级向导卡改成“升级建议”语义：说明这是根据扫描结果给出的升级计划建议，用户可以直接执行，也可以复制给 AI 推进
- 去掉“先落盘、再门禁、失败只处理这一组”的流程说教；主按钮改为「执行「组名」」，并把「复制给 AI 执行」提升为同级按钮
- 不同状态只保留一句用户视角说明（计划 / 执行 / 构建 / 失败 / 复扫 / 完成），技术细节留在 handoff 与 prompt

## 0.27.23

- 新增 `qc prompt --drive` 与面板「复制给 AI 全权推进」：把唯一状态机、10 轮执行循环、退出条件、禁止手改/跳测试/碰运气写成可直接粘贴的执行授权
- 新增命令面板「复制 AI 全权推进指令（升级）」；`prompt` 同时支持 `--plan`、`--failure <文件>` 与 `--json`
- MCP 初始化说明同步：用户授权后可按 `quality_next` 连续执行到 done / needs-confirm / blocked

## 0.27.22

- 合并 main 上的 0.27.0–0.27.2：保留升级向导与状态机，同时带回 SARIF / GitHub Actions 注解 / 单规则静音 / 同文件聚合 / SpotBugs 失败恢复

## 0.27.21

- 重开 / 重载 IDE 后优先从 `.quality-center/issues.json` 恢复上一次扫描结果与升级向导，仓库内事实源优先于扩展 storage 缓存
- 修复扩展刚激活时 `storageUri` / 工作区尚未就绪却把 `cacheLoaded` 提前置真的问题，缓存不会再“一次没读到就永久放弃”

## 0.27.20

- 确认框改为「执行动作 / 稍后 / 取消」，在 Trae 的模态实现下只出现一个取消按钮；回滚同样改为「回滚 / 先不回滚」

## 0.27.19

- 修复 Windows 路径大小写导致扫描缓存被判定为“另一个项目”的问题：重载窗口后直接恢复上一次 719 条结果和向导，不再显示“尚未扫描”、也不必重扫 70 秒

## 0.27.18

- 确认弹窗只保留一个「取消」（VS Code 模态框自带的那个），不再出现两个取消按钮
- 失败后的「查看日志」直接打开 `.quality-center/build.log`，不再跳到混有 IDE 导入日志的输出通道

## 0.27.17

**面板终于和 CLI/AI 走同一条升级主线：先看“下一步”，再只升级当前组。**

- 侧边栏新增“升级向导”卡：直接消费 `qc next` 的 `state / title / progress / groups / blockers / warnings`，面板不再自己算一套进度
- 主按钮改为 **只升级「当前组」**：一次只落 framework → family → independent → cross-line 中的一组，组后自动跑策略门禁
- 成功后提示“继续下一组 / 打开交接”；失败 **保留现场**（不再静默回滚），弹窗给 `原因 / 影响 / 建议`，可选“回滚到计划前 / 查看日志 / 复制给 AI”
- 新增“生成升级计划”“跑构建门禁”“查看失败原因”“打开交接”四个面板动作；构建改用 `buildProject`，与 CLI/MCP 共用 `buildGate` 与 `build-result.json`
- 向导顶部显示分组进度（已完成 / 进行中 / 未开始）与属性覆盖告警（如 `okhttp.version`），点开就能看到“为什么现在不能开下一组”
- 向导按钮改为逐按钮直接绑定并加大命中区域，避免侧边栏窄宽度下点不中

## 0.27.15

**把“下一步做什么”收敛成唯一状态机，并给每个新会话留一页交接。**

- 新增 `qc next` / MCP `quality_next`：把扫描、计划、步骤、构建结果收敛成 `state / action / command / why / blockers / warnings`，同时刷新 `.quality-center/handoff.md`；面板、CLI、AI 不再各推一套流程
- 新增 `.quality-center/handoff.md`：做到哪、下一步命令、已落盘步骤、阻塞与硬性规则，新 Agent 读一页即可接上
- 新增 `qc explain` / MCP `quality_explain`：把构建失败翻译成「原因 / 影响 / 建议」，覆盖属性覆盖 BOM（`Non-resolvable import POM`）、坐标不存在、依赖解析失败、编译错误（文件/行号）、依赖收敛冲突
- 新增 `.quality-center/build-result.json`：每次构建都写（成功也写），`next` 不再靠 `build.log` 的时间猜“这次构建是不是针对当前 pom”
- `build` 真正读取策略：`buildGate`（compile/package/test）与 `mavenArgs` 驱动实际命令；失败输出直接给翻译后的三段结论
- 框架组落盘前预检项目属性覆盖：`okhttp.version`、`kotlin.version`、`mysql.version` 等会提前告警，避免“升完框架才发现 BOM 解析失败”
- 修正边界：还没落任何一组时，基线构建失败只告警，不误报成“上一组失败”
- Skill / agentPrompt / README / manifest 的入口统一为 `qc next`，构建失败先 `qc explain`
- 自检扩到 **96 通过 / 0 失败**（新增状态机、交接文件、属性预检、失败翻译、构建失败/通过后的下一步断言）

## 0.27.2

**修掉面板里两个 `undefined` 标签页。**

- 面板内联脚本的 `SRC_LABEL` 只登记了四个旧来源，0.18 之后新增的 `qcsec`、`astgrep` 没有补上：`updateTabs()` 用 `SRC_LABEL[key] + 计数` 重写标签文字，分组标题也用同一张表，于是出现「undefined 19」「undefined 13」与「UNDEFINED (13)」分组。现补齐为「配置安全」「语义规则」，两处都加了 `|| key` 兜底，后续新增来源不会再渲染成 undefined
- 顺带更新设置弹窗里 qcsec / astgrep 的能力说明（原描述只列了少量规则）

## 0.27.1

**SpotBugs 失败不再是一句废话，并且能自己从「报告写不进去」里恢复。**

- 错误信息改为提取真正的原因：优先 `Failed to execute goal` 那一段，其次 POM 解析 / 依赖解析 / 文件创建失败的关键行；去掉 `Picked up JAVA_TOOL_OPTIONS`、下载进度、`[Help N]` 链接与重复的 `[ERROR] [ERROR]` 前缀
- 完整 Maven 输出落盘到 `.quality-center/logs/spotbugs.log`，面板里只给结论 + 日志路径，不再截断成 5 行
- 报告写失败（`Cannot create file` / `FileResourceCreationException` / 拒绝访问）时自动重试：先把 `target/spotbugsXml.xml` 上的占位目录挪成 `.bak-<时间戳>` 再原路重跑；仍失败则把报告改写到 `.quality-center/spotbugs-out`，成功就正常出结果
- 报告路径改用 `stat().isFile()` 判断，`target/spotbugsXml.xml` 被误建成目录时不再抛 `EISDIR` 打断整轮扫描

## 0.27.0

**一次性补齐高危语义规则与配置层规则，并把「能力开关」交到使用者手里。**

- 源码语义层新增 15 条规则：`AST_ZIP_SLIP`、`AST_OPEN_REDIRECT`、`AST_XXE_UNHARDENED`、`AST_INSECURE_RANDOM`、`AST_JWT_NO_VERIFY`、`AST_TIMING_UNSAFE_COMPARE`、`AST_COOKIE_FLAGS_MISSING`、`AST_ARBITRARY_FILE_READ`、`AST_TEMPLATE_INJECTION`（含 FreeMarker / Velocity 的 `evaluate`/`getTemplate`/`new Template(StringReader)`）、`AST_LDAP_INJECTION`、`AST_JDBC_URL_INJECTION`、`AST_LOG_INJECTION`、`AST_CONSOLE_SENSITIVE_OUTPUT`、`AST_UNSAFE_DESERIALIZATION`、`AST_UPLOAD_EXTENSION_UNCHECKED`
- 数据流补强：同方法内 `String sql = "…" + name` 再执行、`ProcessBuilder` 传变量参数、`webClient.get().uri(var)` 都能命中；`StringBuilder` 只在 append 出现非字面量时才记为污点（修掉一处误报）
- 配置层新增 16 条规则：Druid `filters: config` 与 `allow:` 留空、Nacos 身份标识未换、Spring Security 内置账号、`health.show-details: always`、`management.base-path: /`、错误堆栈回传、SQL / 根日志 DEBUG、默认激活 dev profile、会话 Cookie 关 HttpOnly/Secure、会话超时 ≥8h、`static-locations` 映射本地目录、MySQL `allowPublicKeyRetrieval` + 明文链路、springdoc 暴露 actuator、Knife4j 关 Basic 认证
- yml 解析器现在能区分「空值叶子」与「嵌套映射」，`allow:` 这种空值写法不再漏检
- Mapper `${}` 支持位置分级（ORDER BY / LIMIT 降为中危）与片段归属（标注 `<sql id>` 及引用它的 `<select id>`）
- 新增单规则开关 `qualityCenter.rules.mute` / `--mute`（规则 id、`SEC_*` 前缀通配、来源名），静音条数写入 `summary.mutedByRule`
- 新增 SARIF 2.1.0 导出（`--sarif`，并默认写 `.quality-center/report.sarif`）、GitHub Actions 注解（`--gha`）与同文件聚合（`qualityCenter.aggregate` / `--aggregate`，仅 medium 及以下）
- 靶场新增 34 个用例（含 `ast-misc-safe` / `ast-template-engine-safe` / `config-safe-baseline` 三个负例集合），矩阵扩到 **91 个用例，PASS 91 / GAP 0 / FAIL 0**
- 文档：README 与 `docs/RULES.md` 同步到 36 条配置 + 2 条 Mapper + 27 条 AST，新增「工程质量能力」表与逐条规则表

## 0.26.0

**把两条已有规则的数据流补上，再加两条配置组合。**

- `AST_PATH_TRAVERSAL_UPLOAD` 支持同方法内局部变量中转：`String name = file.getOriginalFilename(); new File(dir, name)` 现在会报；如果同名变量被 `FilenameUtils.getName(...)` 重新赋值则放行
- `AST_SQL_STRING_CONCAT` 覆盖链式 `append`：`sb.append("... ").append(orderBy)` 以及直接把 `new StringBuilder("...").append(name).toString()` 塞进 `executeQuery` 的写法
- 新增 `SEC_DATASOURCE_DISABLED_SSL`：JDBC 连接串显式 `useSSL=false` / `sslMode=DISABLED` / `sslmode=disable`
- 新增 `SEC_MANAGEMENT_PORT_SHARED`：`exposure.include: '*'` 且没配 `management.server.port`，管理面与业务共用端口
- 反例靶场同步扩充：`ast-upload-path-hardened` 增加“变量 + FilenameUtils 收敛”的写法，`ast-sql-building-hardened` 增加“链式 append 全字面量”的写法，`management-port-isolated` 锁定独立端口不告警
- 靶场新增 6 个用例，矩阵扩到 **57 个用例，PASS 57 / GAP 0 / FAIL 0**
- 文档：`docs/RULES.md` 补 2 行、更新可变信息流局限，README/配置项说明同步为 20 条配置 + 2 条 Mapper + 12 条 AST

## 0.25.0

**继续把「能检出来但不误报」的边界往外推：Druid 面板组合、上传路径穿越、SQL 的 format/append 写法。**

- 新增 `SEC_DRUID_STATVIEW_NO_USERNAME`：`stat-view-servlet.enabled=true` 但没配 `login-username`，账号会回落到内置 admin
- 新增 `SEC_DRUID_STATVIEW_RESET_ENABLED`：`stat-view-servlet.reset-enable=true`，可被用来重置/清空监控数据
- 新增 `AST_PATH_TRAVERSAL_UPLOAD`：`getOriginalFilename()` 直接出现在 `new File` / `Files.write` / `transferTo` 等落盘调用里；用 `FilenameUtils.getName` / `Path.getFileName` / `UUID.randomUUID` 收敛的不报
- `AST_SQL_STRING_CONCAT` 扩展两种常见写法：
  - `String.format("select ... %s", name)`：SQL 模板字面量 + 非字面量参数
  - 同方法内 `StringBuilder/StringBuffer` 逐段 `append` 后把整体交给执行调用；只有全字面量 append 的不报
- 靶场新增 6 个用例（3 正例 + 3 个误报回归集合），矩阵扩到 **51 个用例，PASS 51 / GAP 0 / FAIL 0**
- 文档：`docs/RULES.md` 补 3 行并更新局限（builder 跨方法/先 append 再 replace 会漏报、路径穿越先存变量会漏报），README/配置项说明同步为 18 条配置 + 2 条 Mapper + 12 条 AST

## 0.24.0

**补齐「路径从配置注入」的判定，并把 Nacos 密钥与 Gateway 端点纳入配置层。**

- `AST_PERMIT_ALL_SENSITIVE_PATH` 的常量展开再扩展：
  - 局部变量只在调用所在的同一方法体内查找，避免跨方法同名变量干扰（原来全文件查找）
  - 新增 `@Value("${key:/actuator}")` 默认值解析：匹配器参数写成 `basePath + "/**"` 时，也按默认值判断是否命中敏感路径
- 新增 `SEC_NACOS_TOKEN_SECRET_KEY`：`nacos.core.auth.*.token.secret.key` 为空、`SecretKey0123456789…` 官方示例值、或 `nacos/secret/changeme` 类弱值时告警（这是能伪造任意用户 token 的常见配置疏漏）
- 新增 `SEC_ACTUATOR_GATEWAY_EXPOSED`：`management.endpoint.gateway.enabled=true`，`/actuator/gateway/routes` 会泄露全部路由、refresh 可触发刷新
- `SEC_ACTUATOR_EXPOSE_ALL` 把 `gateway` 纳入敏感端点集合，但把单端点告警让给上面的专用规则，避免同一配置报两条
- 靶场新增 6 个用例（3 正例 + 3 个误报回归集合），矩阵扩到 **45 个用例，PASS 45 / GAP 0 / FAIL 0**
- 顺手清掉了 `fixtures/cases/*` 里由扫描过程生成的 `.quality-center` 目录，保证靶场可重复
- 文档：`docs/RULES.md` 补 2 行、更新常量展开的局限说明，README/配置项说明同步为 16 条配置 + 2 条 Mapper + 11 条 AST

## 0.23.0

**按「覆盖做全做深 + 不失准」继续补齐：Spring Security 常量白名单与 `web.ignoring()`、PrintWriter 变量中转、模板层未转义输出、MyBatis `<if>` 白名单上下文、Redis／Nacos／RabbitMQ／Kafka 配置风险。**

- `AST_PERMIT_ALL_SENSITIVE_PATH` 扩展：
  - 匹配器参数是 `static final String[]` 或局部常量时，先把同文件常量字面量展开再判断，`antMatchers(WHITELIST).permitAll()` 不再漏检
  - 新增 `web.ignoring().antMatchers(...)` 判定——它绕过整个过滤器链，按高危报
  - 敏感路径清单补 `/management`、`/nacos`、`/sentinel`、`/heapdump`、`/threaddump`、`/configprops`、`/prometheus`、`/eureka`、`/jmx`
- `AST_XSS_RESPONSE_WRITE` 扩展：
  - 覆盖同方法内 `PrintWriter out = resp.getWriter()` 的变量中转（`write/print/println/append/printf/format`）
  - 已有 `HtmlUtils.htmlEscape` / `StringEscapeUtils` / `Encode.forHtml` / `sanitize` 等转义处理的写法不再报
- 新增 `AST_XSS_TEMPLATE_UNESCAPED`：Thymeleaf `th:utext` 渲染动态表达式、JSP `<%= %>` 直出请求参数/请求头；`th:text`、`escapeXml`、JSTL `c:out` 的写法不报
- `SEC_MYBATIS_DOLLAR_SUBSTITUTION` 上下文判断：
  - `<if test="x == 'a' or x == 'b'">` 这类字面量白名单约束下的 `${x}` 放行；只判空（`x != null`）或与其他变量比较仍报
  - MyBatis-Plus 的 `${ew.customSqlSegment}` / `${ew.sqlSegment}` / `${ew.paramNameValuePairs...}` 放行
- 新增 4 条中间件配置规则：`SEC_REDIS_NO_PASSWORD`（空口令或远端实例未配 password，dev/test profile 豁免）、`SEC_DEFAULT_CREDENTIAL_USERNAME`（Nacos `nacos`、RabbitMQ `guest`）、`SEC_NACOS_AUTH_DISABLED`（`nacos.core.auth.enabled=false`）、`SEC_MQ_SASL_PLAINTEXT`（Kafka SASL JAAS 明文口令）
- 靶场新增 11 个用例（6 正例 + 5 个误报回归集合），矩阵扩到 **39 个用例，PASS 39 / GAP 0 / FAIL 0**
- 文档：`docs/RULES.md` 补 8 行并更新局限（常量只展开同文件一层、模板只认 Thymeleaf/JSP、白名单豁免要求字面量 `==`/`eq`），README/配置项说明同步为 14 条配置 + 2 条 Mapper + 11 条 AST

## 0.22.0

**能力继续做深：注解 SQL、`statementType=STATEMENT`、SSRF、反射型 XSS 四条新规则，同时专门做了一轮误报治理。**

- 新增 `AST_MYBATIS_ANNOTATION_SQL`：`@Select/@Insert/@Update/@Delete` 注解文本里出现 `${` 即报（与 Mapper XML 规则对齐，注解写法不再漏检）
- 新增 `SEC_MYBATIS_STATEMENT_TYPE`：`statementType="STATEMENT"` 会让 MyBatis 退回普通 Statement，`#{}` 也失去绑定保护
- 新增 `AST_SSRF_EXTERNAL_URL`：`new URL(非字面量)`、`RestTemplate / WebClient` 的首个参数非字面量（`getForObject` / `getForEntity` / `postForObject` / `postForEntity` / `patchForObject` / `exchange`）
- 新增 `AST_XSS_RESPONSE_WRITE`：`response.getWriter().write/print/println` 参数非字面量
- 误报治理（每条都加进靶场锁住）：
  - `@CrossOrigin` 补上「只写 `maxAge` 等属性、未写 origins/value」的情况——Spring 默认仍是通配，此前会漏报；显式白名单数组仍不报
  - 明文口令规则放行 `ENC(...)`、`{cipher}`、`sm:`/`vault:`/`sops:`/`aws:`/`kms:` 等密钥托管写法
  - `dev/local/test/it` profile 里的 Swagger 与 devtools 开关按正常用法忽略，避免把本地配置当生产问题
  - SSRF 与命令执行只放行纯字面量参数；`RestTemplate` 首个参数以字面量开头（固定地址 + 变量 path）不报
- 靶场新增 6 个用例（4 正例 + `ast-safe-patterns-2`、`config-false-positive-guards` 两个误报回归集合），矩阵扩到 **28 个用例，PASS 28 / GAP 0 / FAIL 0**
- 文档：`docs/RULES.md` 补 4 行并更新局限（dev profile 豁免、密钥托管放行、XSS 仅覆盖 `getWriter()`、常量中转会报可用 baseline 忽略），README/配置项说明同步为 10 条配置 + 2 条 Mapper + 10 条 AST

## 0.21.0

**补齐配置层最后两块空白：Swagger 文档开放与 MyBatis `${}` 注入。**

- 新增 `SEC_SWAGGER_PUBLIC`：`springdoc.api-docs.enabled` / `springdoc.swagger-ui.enabled` / `springfox.documentation.enabled` / `knife4j.enable` 显式为 `true` 时报中危；`knife4j.production: true` 视为「生产关闭」的正确写法，不报
- 新增 `SEC_MYBATIS_DOLLAR_SUBSTITUTION`：扫描含 `<mapper>` 的 XML，逐行定位 `${...}` 并给出表达式原文；先抹掉 XML 注释（保留换行，行号不漂移），注释里的示例写法不会误报；`#{}` 预编译写法不报
- 这两条归到 `qcsec`（配置与资源层），不新增扫描器：面板「配置安全」Tab、`report.md`、`summary`、CLI/MCP 都直接生效
- 靶场新增 4 个用例：`swagger-public`、`swagger-hardened`（production + springdoc 关闭的反例）、`mybatis-dollar-substitution`（含注释干扰项）、`mybatis-hash-only`（纯 `#{}` 反例），矩阵扩到 **22 个用例，PASS 22 / GAP 0 / FAIL 0**
- `docs/RULES.md`：配置层 9 条 + Mapper 1 条全部标为已覆盖，`docs/RULES.md` 与 README 的「缺口」段清空，改为写明新局限（Swagger 只认显式开关、MyBatis 只认 XML 里的 `${}`，`@Select` 注解与 `statementType="STATEMENT"` 不在范围内）

## 0.20.0

**AST 语义规则从 3 条扩到 7 条，代码层常见注入面基本覆盖。**

- 新增 `AST_SQL_STRING_CONCAT`：`executeQuery` / `executeUpdate` / `execute` / `query` / `queryForList` / `update` 等调用的参数里出现「字面量 + 变量/调用」的二元表达式。只看 AST 上的 `binary_expression` 是否含 `identifier` / `method_invocation` / `field_access`，`"a" + "b"` 纯字面量拼接不报；`PreparedStatement` + `?` 占位符的反例不误报
- 新增 `AST_CROSS_ORIGIN_WILDCARD`：`@CrossOrigin(origins = "*")`、裸 `@CrossOrigin`（默认就是通配）、以及 `allowCredentials = true` 的组合（后者直接升为高危）
- 新增 `AST_SPEL_INJECTION`：`parseExpression` / `Ognl.getValue` 的参数不是字面量即报（变量、拼接、String.format 都算外部可控）
- 新增 `AST_RUNTIME_EXEC_CONCAT`：`Runtime.exec` 的参数非字面量、`new ProcessBuilder(..., "-c", ...)` 走 shell
- 每条规则都配正反例：新增 `ast-sql-string-concat`、`ast-crossorigin-wildcard`、`ast-spel-injection`、`ast-runtime-exec` 与反例集合 `ast-hardened-patterns`（预编译 SQL + 显式来源 + 字面量表达式 + 固定命令，四类均不得告警），矩阵扩到 **18 个用例，PASS 18 / GAP 0 / FAIL 0**
- 文档同步：`docs/RULES.md` 代码层补 4 行并写明新局限（SQL 只覆盖拼接结果直接进执行调用、变量中转会漏报；`@CrossOrigin` 不合并全局 CORS 配置），README 与配置项说明改为 7 条规则口径

## 0.19.0

**新增第六类扫描：AST 语义规则（`astgrep`），代码层不再只有字节码视角。**

- 接入 `@ast-grep/napi`（原生 napi）+ `@ast-grep/lang-java`（tree-sitter Java wasm），直接解析 Java 语法树，不依赖 Maven、不需要先编译
- 实现 3 条起步规则：
  - `AST_PERMIT_ALL_SENSITIVE_PATH`：`permitAll()` 覆盖 `/actuator`、`/admin`、`/druid`、`/swagger`、`/doc.html`、`/h2-console`、`/jolokia` 等敏感路径，或出现 `anyRequest().permitAll()`。判断只取**该调用链自己的**匹配器参数（`antMatchers` / `requestMatchers` 等），多行链式写法里 `.antMatchers("/x").hasRole(...)` 不会被同一语句里的敏感路径带偏（这条在第一版里误报过，已加反例用例锁住）
  - `AST_LOG_SENSITIVE_FIELD`：`log/logger.debug|info|warn|error(...)` 的参数里出现 password / token / secret / idcard / mobile 等敏感字段
  - `AST_UPLOAD_WITHOUT_VALIDATION`：`MultipartFile` 参数所在方法体内没有 `getSize()`、`getContentType`、扩展名白名单、`@Size` 等校验
- 引擎按平台打包：`scripts/fetch-astgrep.mjs` 把 Windows x64/arm64、macOS x64/arm64、Linux x64/arm64 六个平台的 napi 二进制补齐进 vsix（约 13.6 MB），用户侧无需额外下载；平台不匹配时该层以「已跳过」说明原因，其余扫描器不受影响
- 打包链路修正：此前 `vsce package --no-dependencies` 会把 `node_modules` 整个排除，导致装出来的扩展加载不到 AST 引擎；改为 `npm run package`（先补平台二进制再打包），GitHub Actions 同步改用该命令，`.vscodeignore` 增加 `!node_modules/@ast-grep/**` 并排除 `idea-plugin/`、`tools/`、`.quality-center/` 等无关目录
- `IssueSource` 扩为六值，面板新增「语义规则」Tab 与开关（面板内设置、快速模式均包含），新增配置项 `qualityCenter.astgrep.enabled`；`report.md` 分组、`summary` 计数、CLI `--only astgrep`、MCP `quality_scan` 枚举全部同步
- 规则靶场扩到 13 个用例（新增 permitAll 正例/反例、日志敏感字段、上传缺少校验），`npm run rules:matrix` = **PASS 13 / GAP 0 / FAIL 0**；`docs/RULES.md` 把代码层这 3 条从缺口改为已覆盖，并写明 AST 层局限（只解析 Java 源码、不解 Spring 装配、常量拼接路径会漏报）
- 文档：README 六类口径 + AST 章节与打包说明，`skills/` 三个 Skill 与 `manifest.json` 同步六类并补 `--only astgrep` 用法

## 0.18.0

**这是一个跨大版本的更新：从四类扫描扩到五类，新增插件内置的配置层安全扫描器 `qcsec`。**

- 新增第五类扫描器 **`qcsec`（配置安全）**：直接解析 `application*.yml / yaml / properties` 与 `bootstrap*.yml`，不依赖任何外部二进制，纯 Node 文本解析
- 实现 9 条配置层规则：
  - `SEC_DRUID_STATVIEW_DEFAULT_PASSWORD`：Druid 面板默认/弱口令（`admin` / `123456` 等），以及「面板已开启但没配口令」会回落默认口令的组合判断
  - `SEC_DRUID_STATVIEW_PUBLIC_BIND`：`stat-view-servlet.allow` 配成 `0.0.0.0` 或 `*`，等于把监控面板对全网开放
  - `SEC_JDBC_ALLOW_MULTI_QUERIES`：JDBC URL 打开 `allowMultiQueries=true`，SQL 注入可升级为堆叠执行
  - `SEC_ACTUATOR_EXPOSE_ALL`：`management.endpoints.web.exposure.include: "*"`，或单独开启 `env` / `heapdump` / `threaddump` / `jolokia` / `shutdown` / `configprops` / `restart`
  - `SEC_CORS_WILDCARD_WITH_CREDENTIALS` / `SEC_CORS_WILDCARD`：CORS 通配源，带不带凭证分别给高危与中危
  - `SEC_PLAINTEXT_PASSWORD_PROPERTY`：配置里直接写明文口令（`${ENV}` 占位视为已外部化）
  - `SEC_DEVTOOLS_ENABLED`、`SEC_SSL_DISABLED`
- 规则支持**跨键组合**判断：yml 拍平成「键路径 + 值 + 行号」后，能看出「面板 enabled 但没有 login-password」这类单行匹配发现不了的问题；yml 与 properties 两种写法都覆盖
- `IssueSource` 扩为五值（`checkstyle` / `gitleaks` / `trivy` / `spotbugs` / `qcsec`），并同步接入面板 Tab 与筛选、面板内设置与快速模式、`.vscode/settings.json` 的 `qualityCenter.qcsec.enabled`、`report.md` 分组、`AgentSafe`/`AgentPayload` 的 `summary`、CLI `--only`、MCP `quality_scan` 的枚举
- 规则靶场扩到 9 个用例：新增 `cors-wildcard-credentials`、`config-hardening-mixed`（devtools + SSL 关闭 + 口令已外部化的反例）。`npm run rules:matrix` 结果 **PASS 9 / GAP 0 / FAIL 0**，配置层从「4 个 GAP」全部转绿
- 修复 SpotBugs 结果缓存指纹仍写着 `findsecbugs-1.12.0`，升级到 1.14 后会命中旧缓存、看不到新增的 144 条安全规则；改为 `findsecbugs-1.14.0` 强制失效重扫
- 文档同步：README 改五类口径（功能、环境要求、配置项、CLI/MCP、扫描速度、面板内设置、规则覆盖度），`docs/RULES.md` 把配置层 8 条标为已覆盖、Swagger 保留缺口，`skills/` 三个 SKILL.md 与 `manifest.json` 更新为五类并给出 `--only qcsec` 用法

## 0.17.20

- **修复 FindSecBugs 从未生效**：`spotbugs-maven-plugin` 的 `plugins` 参数在 plugin.xml 里没有 userProperty，`-Dspotbugs.plugins=...` 传不进去，所以此前只跑了 SpotBugs 核心规则（144 个安全 pattern 全部空转）。实测：MD5 + `new Random()` 的探针只报 `DMI_RANDOM_USED_ONLY_ONCE`/`DM_DEFAULT_ENCODING`，pom 里配了 FindSecBugs 后才出现 `WEAK_MESSAGE_DIGEST_MD5`/`PREDICTABLE_RANDOM`
- 改为在项目根复制一份 `.qc-spotbugs-pom.xml` 注入 FindSecBugs（basedir 与 target 路径不变），`mvn -f` 运行后删除；项目自己已配 `findsecbugs` 时不改动原 pom；注入失败（非 Maven / 无 pom.xml）会作为扫描异常上报，不再静默降级
- FindSecBugs 升到 1.14.0（144 个 pattern，含 Spring `CorsRegistry` 的 `PERMISSIVE_CORS`、`SPRING_CSRF_PROTECTION_DISABLED`）
- 新增 `fixtures/` 规则靶场：7 个最小样例（CORS 正例/反例、CSRF 关闭、Druid 默认口令、Druid 加固、`allowMultiQueries`、Actuator 全暴露），每个带 `expect.json` 声明必须命中与禁止命中的规则
- 新增 `npm run rules:matrix`：跑真实扫描对比期望，输出 PASS / GAP / FAIL，编译失败也会显式列出；新增 `docs/RULES.md` 规则清单（CWE 映射 + 已覆盖/缺口 + 用例对应）
- 实测结果：代码层 3 个用例全部 PASS（`PERMISSIVE_CORS`、`SPRING_CSRF_PROTECTION_DISABLED` 均能命中，白名单写法不误报）；配置层 4 个用例为 GAP，确认当前没有任何扫描器覆盖 `application.yml`

## 0.17.19

- 新增 **MCP 服务端**（`out/cli.js mcp`，`npm run mcp`）：stdio + 换行分隔 JSON-RPC 2.0，零依赖，暴露 `quality_scan` / `quality_build` / `quality_tools_status` / `quality_tools_install` / `quality_report` / `quality_fix` 六个工具，agent 可直接以工具调用方式跑扫描与修复，不必记 CLI 参数
- MCP 请求串行处理：避免并发拉起多份 mvn / trivy，stdin 关闭时等所有请求收尾再退出；stdout 只放协议消息，日志全走 stderr
- CLI 新增 `fix` 子命令：应用四条确定性修复规则（`UnusedImports` / `RedundantImport` / `ModifierOrder` / `SimplifyBooleanExpression`），默认只预览并列出「文件 + 行号 + 规则」，`--write` 才落盘
- 抽出 `src/fixerCore.ts`：确定性修复变成纯函数（`planLineFix` / `applyFixesToContent`），IDE 面板的「一键修复」与 CLI/MCP 共用同一份规则实现，不再各自维护；删除类规则只删真正的 `import` 行，行号漂移时宁可不改
- 抽出 `src/agentOps.ts`：扫描 / 构建 / 工具安装 / 报告 / 修复统一成返回纯数据的操作层，CLI 与 MCP 共用，避免两套实现行为分叉
- 新增 `quality-center-mcp` Skill（MCP 配置样例、工具语义与调用顺序），`skills/manifest.json` 增加 MCP 工具清单，README 补充 MCP 接入章节

## 0.17.18

- 新增无界面 CLI（`out/cli.js`，`npm run agent`）：`scan` / `build` / `tools status` / `tools install` / `report`，用同一套扫描器、同一份基线，可在纯 Node 环境与 CI 中运行，不依赖 vscode API
- CLI 输出契约固定：stdout 只放结果，进度与日志走 stderr；`--json` 输出 `AgentPayload`（`schemaVersion: "2"`，含 summary / issues / ignored / suggestions / skipped / missingTools / nextActions，问题带相对路径与绝对路径、`fixable`、CVE 修复版本）；退出码 `0` 通过、`1` 有达到阈值的问题（`--fail-on` 默认 high）、`2` 工具缺失或执行失败、`3` 用法错误
- 新增 `skills/` agent 接口包：`quality-center-scan`、`quality-center-tools`、`quality-center-dependencies` 三个 Skill，外加 `manifest.json`（CLI 入口、命令、退出码、Skill 列表）与 README
- `.quality-center/issues.json` 与 CLI 输出统一加上 `schemaVersion`，作为稳定的 agent 契约
- `src/maven.ts` 与 vscode 解耦：编辑器内读用户设置，纯 Node 环境下按默认值走国内镜像，使 CLI 能复用完全相同的 Maven 行为
- README 新增「给 AI agent 的接口（CLI + Skills）」章节：命令、退出码、输出结构、Skill 触发场景

## 0.17.17

- 安装与构建改为流式执行：不再等命令跑完才拿结果，边跑边读输出，通知栏与面板顶部实时显示当前阶段（下载 / 解压 / 校验、模块 / 阶段）和已用时间，下载时显示百分比
- 安装与构建都可取消：点通知栏取消会结束整棵进程树，并提示「已取消（用时 N 秒）」，不再需要等超时
- 结束反馈补齐：安装成功提示路径与用时，失败提示退出码、用时、末尾输出并提供「查看日志 / 安装文档」；构建成功报出 `target` 下生成的 jar 与耗时，失败给出末尾 6 行原因（含超时判断）
- 修复便携安装在这台机器上「点下去没反应」：Maven 官方源实测只有 8 KB/s，脚本改为华为云镜像优先、Maven Central 与 Apache archive 兜底；下载改用系统自带 `curl.exe`（带重试、连接超时与单文件上限），慢源失败会立刻换下一个源并说明原因，不再挂满 10 分钟
- 修复 PowerShell 安装脚本在中文环境下解析失败：`.ps1` 以 UTF-8 BOM 写入，并在脚本内设置 `[Console]::OutputEncoding`，中文进度标记不再乱码
- 构建前先解析 `mvn`：找不到时直接提示「去安装 Maven / 安装文档」，而不是跑来一句构建失败
- 错误详情进一步去噪：`curl` / `winget` 的进度条与纯百分比行不再占据「失败原因」的最后几行
- GitHub Actions 升级到 Node 24 运行时：`checkout@v5`、`setup-node@v5`（Node 22）、`upload-artifact@v6`、`softprops/action-gh-release@v3`，消除 `Node.js 20 actions are deprecated` 警告

## 0.17.16

- 新增 `scripts/release.mjs` 一键发版（`npm run release`）：校验工作区干净 / 分支为 main / tag 未占用 → bump `package.json` 与 lock → 补 `CHANGELOG.md` 段落（已有则复用，缺则用上个 tag 以来的提交生成）→ `tsc` 与 `vsce package` 双校验 → commit + tag `v<version>` + push → `gh release create` 触发 `publish.yml` → 轮询 Actions 结果并确认 Open VSX `latest` 已指向新版本
- 发版脚本支持 `--dry-run`（只打印计划）/ `--no-wait`（不等 Actions）/ `--no-verify`（不等线上校验）/ `--branch`，校验或编译失败即中止，不会留下半成品提交
- 新增发版前的文档闸门：校验 README 是否覆盖 `package.json` 中全部 28 个配置项与 7 条命令、是否残留写死的 vsix 版本号、`description` 是否为空或超长，不达标直接拒绝发版（临时可 `--skip-docs`）
- README 补齐遗漏：命令表 4 条补到 7 条，配置表补 `qualityCenter.exportForAgent`，安装示例改用 `<version>` 占位，合并重复且过期的「发布」章节
- 明确文档与商店页的关系：`README.md` 随 vsix 一起打包，Open VSX / VS Code 市场展示的扩展介绍页正文就是该文件，因此每次发版必须同步更新

## 0.17.15

- 新增 `scripts/install.mjs` 跨平台一键安装脚本（Windows / macOS / Linux）：自动识别 Trae CN、Trae、Cursor、VS Code、VSCodium 的 CLI 与安装路径（优先 Trae CN），自动挑选最新 vsix 并 `--install-extension --force` 安装，`--build` 可先编译打包
- 外部工具的一键安装改为按系统自动选择：Windows `winget` → Chocolatey → Scoop → 官方产物便携安装；macOS `Homebrew` → 官方产物便携安装；Linux `Homebrew` → 官方产物便携安装（无需 sudo，`apt/dnf/pacman` 作为备用命令展示）
- 便携安装不写系统 PATH：Windows 落在 `%LOCALAPPDATA%\quality-center\tools`，macOS / Linux 落在 `~/.quality-center/tools`，`resolveBinary` 会自动搜索该目录；Maven 在 winget 源里没有官方包，改为下载 `apache-maven-3.9.9` 便携版，解决「有 JDK 却没有 mvn」导致的 SpotBugs 跳过
- 需要 sudo 的发行版安装不代跑，改为把命令复制到剪贴板并在终端手动执行，避免卡在密码输入
- 缺失外部工具不再静默跳过：扫描结束后弹出提示，提供「去安装」，装完自动重新扫描；面板底部「已跳过」提示行增加「安装」入口
- 新增配置 `qualityCenter.notifyMissingTools`（默认 true），提示过的工具在本次会话内不再重复弹窗，也能选「不再提示」整体关闭
- Maven 缺失单独识别：扫描前统一用 `resolveBinary('mvn')` 解析，找不到就直接提示而不是让 Checkstyle / SpotBugs 各跑一次失败的命令；解析到的绝对路径会传给扫描器，规避 IDE 先于工具安装启动导致的 PATH 过期
- 工具定位不再只依赖 `where` / `which`：先按 PATH 自己扫一遍（含 PATHEXT 兜底），再退回 shell 查找；`winget.exe` 这类「应用执行别名」用目录项兜底识别，避免误判为未安装
- 过滤 JVM 噪声：`Picked up JAVA_TOOL_OPTIONS: ...`、`OpenJDK 64-Bit Server VM warning` 等日志不再顶掉真正的错误详情，Checkstyle / SpotBugs / Gitleaks / Trivy 的错误只保留最后几行有效输出
- SpotBugs / Checkstyle 未生成报告时给出可操作的原因（超时、插件拉取失败、mvn 不在 PATH）和复现命令
- Gitleaks / Trivy 能定位到文件但执行失败（架构不匹配、被拦截等）时按「运行错误」上报，不再误报成「未安装」

## 0.17.14

- Trivy 漏洞库更新改为在扫描结束后后台进行（上限 10 分钟）：国内镜像本身可达，但漏洞库约 1.8GB、下载需数分钟，放到后台后扫描不再等待，下次扫描自动使用新库

## 0.17.13

- 修复代码检查长时间无法完成的问题：命令执行到超时时间后直接结束整棵进程树并立即返回，不再因为 mvn / trivy 子进程继续存活、占住输出流而卡死
- Trivy 漏洞库更新改为扫描前限时（90 秒）执行，失败就直接用本地库离线扫描；同一会话 6 小时内不再重复尝试，避免每次扫描都被网络阻塞

## 0.17.12

- 修复任务结束瞬间进度条只显示一半就消失的问题：完成时先把蓝色填充补满 100%，停留约 0.7 秒让用户看到完成状态，再逐只淡出猫咪并收起进度条

## 0.17.11

- 修复猫咪跑到右端时被可见「拉回」左侧的问题：奔跑改由 requestAnimationFrame 逐帧推进，猫队完整跑出右侧后瞬时回到左侧重新进入，不再出现倒拉动效

## 0.17.10

- 修复「第 1/3 步」时蓝条只有一小块的问题：进度改为按当前步骤号计算（第 1/3 步 = 33%，第 2/3 步 = 66%）
- 猫咪改为从左边缘进入后向右奔跑，不再在起点淡入浮现；跑到右端后从左侧重新进入

## 0.17.9

- 修复点击开始后猫咪要等一会儿才出现的问题：奔跑动画改为从最左侧起点开始，并在任务开始时强制重启动画，猫咪立刻出现在起始位置
- 跑到右端后淡出、从左侧重新淡入，避免瞬移

## 0.17.8

- 猫咪恢复全程循环奔跑：猫队从左侧持续跑向右侧（5.2s 一轮），不再停在左端
- 蓝色填充独立表示完成度（扫描器/阶段），与猫咪奔跑互不干扰；阶段完成时仍会减少一只猫

## 0.17.7

- 修复蓝色进度条不反映进度的问题：此前动画改的是填充块的 `left`，导致蓝色段在整个轨道上“游走”；现在填充块固定在左侧、宽度按真实进度延伸，高光在填充内部单独流动
- 猫咪增加持续奔跑动作（前后 5px 轻微移动 + 上下 6px 跳跃，逐只错开延迟），长时间阶段不再看起来静止不动

## 0.17.6

- 猫咪与进度条同步：猫队右边缘贴住蓝色填充前沿，随进度平滑右移（0.35s 过渡），不再独立循环奔跑
- 恢复猫咪 24px、轨道 11px 的尺寸，不再用缩小元素来回避对齐问题

## 0.17.5

- 修复任务结束时剩余猫咪同时消失的问题：任务结束后猫咪按 100ms 间隔逐只淡出，再收起进度条
- 深度修复阶段与实际步骤对齐：预演为「运行配方 → 生成修复补丁 → 整理预览」，应用为「备份改动 → 运行配方 → 收集改动 → 校验编译」

## 0.17.4

- 猫咪改为站在进度条轨道上（脚底贴轨道上沿），不再悬在轨道上方
- 进度条蓝色填充改为反映真实进度：扫描按扫描器数量，深度修复与依赖升级按阶段数，不再固定 34%

## 0.17.3

- 猫咪改为沿进度条从左向右奔跑（不再固定在中间），完成阶段时对应猫咪消失
- 猫头改为圆角方形脸，外耳深色、内耳粉色，方形轮廓下耳朵依然清晰
- 深度修复展示多阶段猫咪：预演/备份 → 运行配方 → 收集改动 → 校验编译，顶部显示「第 N/M 步」
- 依赖升级也显示进度条与猫咪：解析依赖树 → 对齐 BOM 版本；应用时 写入 pom → 校验编译

## 0.17.2

- 猫咪头像从 emoji 改为内联 SVG，内置 10 种品种：橘猫、狸花猫、奶牛猫、黑猫、白猫、三花猫、暹罗猫、蓝猫、银渐层、玳瑁猫
- 统一圆脸、三角耳、高光眼睛的扁平风格，深色主题下黑猫也保持清晰轮廓；22px 进度条尺寸下仍可区分品种

## 0.17.1

- 猫咪进度条改为按任务数展示：N 个待执行项对应 N 只不同品种/颜色的猫咪，每完成一项减少一只；暂停扫描时猫咪同步暂停
- 深度修复阶段没有分项进度，保留一只猫咪

## 0.17.0

- 新增「显示全部可用配方」：通过 `rewrite-maven-plugin:discover -Ddetail=true` 列出类路径上的全部 OpenRewrite 配方（约 1400 个），并带上官方 displayName 与 description
  - 新增配方不再需要升级插件；开启后可在设置里搜索、按风险分组勾选
  - 风险按 id 启发式分级：迁移、测试、删除/依赖变更类为高风险，其余为需确认的中风险
  - discover 结果按插件生命周期缓存，首次约 10 秒，可在设置中关闭
  - 设置面板新增配方搜索框，勾选状态在筛选时不会丢失
- 配置新增 `qualityCenter.openRewrite.showAllRecipes`（默认关闭）

## 0.16.1

- 深度修复配方按项目画像动态过滤，避免展示不适用配方：
  - Spring Boot 迁移仅在检测到对应 Spring Boot 版本时出现（2.7：2.x < 2.7；3.0：Spring Boot 2.x 且 Java ≥ 17）
  - Java 升级配方仅在当前 Java 版本低于目标时出现（Java 8 → 11、Java 11–16 → 17）
  - JUnit 4 → 5 迁移仅在检测到 JUnit 4 时出现
  - 设置弹窗显示「已按当前项目过滤：Java 8 · Spring Boot 2.4.2 · JUnit 4」
- 配方库从 6 个扩充到 19 个：低风险 8 个、中风险 6 个、高风险 5 个；`rewrite-maven-plugin` 统一为 6.0.5，配方包统一基于 rewrite 8.44.1，混选不会出现类路径冲突
- 项目画像新增 JUnit 版本识别

## 0.16.0

- 深度修复配方改为「插件内置配方库 + 面板设置里按风险分组勾选」，不再需要用户自己查 Maven 坐标：
  - 新增 `qualityCenter.openRewrite.autoRecipes`（默认开启），自动启用低风险配方（清理无用导入、简化布尔表达式、去除多余括号等）
  - 设置弹窗新增「深度修复配方」区块：低风险自动启用并置灰，高风险（如 Spring Boot 2.7 代码迁移）需手动勾选
  - 配方所需依赖包随选中配方自动带入，插件版本按配方兼容性自动选择
- 依赖升级预览补充版本来源与联动关系：
  - 每个升级项标注当前版本来源（父 POM / 导入的 BOM / pom 直接声明 / 传递依赖）
  - 升级 BOM 或父 POM 时列出会被一并解决的子依赖；显式写了版本的依赖不会被 BOM 升级覆盖，仍单独提示
  - 展示依赖树中的版本冲突（其它分支选择的版本、被 BOM 调整的声明），多个可选版本时在预览里直接下拉选择
- 新增 Spring Boot 升级支持：2.x（<2.7）可一键升级到 2.7.18，同时处理显式固定的 `spring-boot-maven-plugin` 版本；升级并通过编译后可继续执行 rewrite-spring 代码级迁移（高风险，需确认）
- 写回 pom 统一遵循「版本抽离」标准：硬编码版本、传依赖覆盖、属性多处共用等情况都会抽离为 `<artifactId>.version` 属性，`<properties>` 中统一管理

## 0.15.1

- 修复深度修复预览里中文注释显示为乱码：OpenRewrite 用 JVM 默认字符集读写源码，Windows 上默认编码可能不是 UTF-8，现在会按项目源码编码启动 Maven，补丁中的中文可正常显示
- 预演补丁若仍含无法解码的字符，会直接拦截并提示，避免把乱码写回源码
- 内置静态分析配方库 `org.openrewrite.recipe:rewrite-static-analysis`，无需再手动配置 `openRewrite.recipeArtifacts`
- 配方推荐文案改为说明配方库已内置，只需把配方加入白名单

## 0.15.0

- 依赖升级不再只支持「显式声明版本」的依赖：
  - 由 BOM / 父 POM 管理版本的依赖，可直接补一个显式 `<version>` 固定版本；
  - 传递依赖通过写入 `<dependencyManagement>` 覆盖实际解析版本；
  - 版本属性被多处引用时，改为只固定当前依赖，不再整项跳过
- 升级预览页按「直接依赖 / 版本覆盖」分组，每项标注写回方式
- 未纳入自动升级的项改为按原因折叠分组，避免一长串重复说明
- 新增 `dependencyManagement` 或版本标签时保持 pom 原有缩进

## 0.14.0

- 深度修复预演结果会缓存：关闭预览页签后再次点击「深度修复」，直接复用上次 dry-run 结果并重新打开预览，不再重新扫描
  - 缓存键包含 HEAD、工作区改动、配方与插件版本，任一变化都会自动重新预演
  - 应用修复后缓存自动失效
- 依赖升级改为与深度修复一致的预览页：每个依赖展示 pom 中被替换的行（红删绿增）与覆盖漏洞数，勾选后升级
  - 关闭页签或点「取消」不改动任何文件；BOM 管理、传递依赖等跳过原因在预览页底部列出
  - 升级后仍执行 `mvn compile` 门禁，失败回滚 pom
- 深度修复与依赖升级共用同一个预览窗口守卫，避免同时打开多个预览

## 0.13.0

- 深度修复改为打开独立的预览编辑器页：左侧文件列表，右侧逐行 diff（新增/删除/上下文着色）
- 预览页是普通编辑器页签，点击其他位置或切换文件不会关闭，可以慢慢比对；关闭页签或点「取消」才放弃
- 预览页内直接勾选要应用的文件，底部显示已选数量，点「应用选中文件」才真正执行，不再需要预先在弹窗里做选择
- 去掉原来的确认模态框与「查看修复预览」跳转；未开启预演时仍保留确认弹窗作为兜底
- 预览打开期间禁止重复发起深度修复，避免多个预览页互相覆盖

## 0.12.6

- 设置弹窗：快速模式 / 完整模式增加悬停、按下与选中态反馈，选中的模式高亮显示
- 设置按钮由「应用并扫描」改为「保存」，保存后不再自动触发扫描，下次扫描生效
- 问题列表的分组标题（如「密钥泄露 (14)」）可点击折叠 / 展开，折叠状态跨刷新保留
- 优化深度修复（扳手）与升级依赖（上传箭头）图标，语义更清晰
- 修复扫描过程中列表刷新导致滚动位置跳回顶部的问题

## 0.12.5

- 工具栏改为图标按钮（悬停有提示），窄侧边栏也能一行放下全部操作
- 新增扫描控制：开始 / 暂停 / 继续 / 终止
  - 暂停在扫描器边界生效：当前扫描器跑完后不再启动新的，继续时接着跑剩余扫描器
  - 终止会立即结束 Maven、Trivy、Gitleaks 进程树，已完成的扫描器结果保留
  - 暂停同时会暂停保存触发的自动扫描，点继续恢复
- Tab 改为紧凑四列栅格，窄面板下自动省略文字
- 工具栏、进度条、统计、Tab、搜索框固定在顶部，只有问题列表滚动

## 0.12.4

- 远程源默认改用国内可达镜像，避免联网阻塞：
  - Maven：用户没有 `~/.m2/settings.xml` 时自动使用阿里云公共仓库镜像；已有 settings.xml 时不覆盖，避免影响企业私服与代理
  - Trivy：漏洞库与 Java 索引库默认使用 daocloud 镜像
- 两类镜像都可在设置中改回官方源：`maven.useChinaMirror`、`trivy.dbRepository` / `trivy.javaDbRepository`

## 0.12.3

- 修复 Trivy 可能卡住数分钟的问题：本地漏洞库 12 小时内下载过时直接跳过更新检查
- 未显式配置仓库时默认走 daocloud 镜像，不再先等 ghcr.io 超时再回退；可用 `trivy.preferMirror` 关闭
- Trivy 内部超时从 15 分钟收紧到 4 分钟，外层进程超时 5 分钟，失败时给出网络类错误的明确提示
- 依赖漏洞结果缓存每天失效一次，确保漏洞库更新后能发现新 CVE
- 实测：库新鲜时 Trivy 约 3 秒；库过期时首次更新约 90 秒

## 0.12.2

- 扫描进度只保留在顶部猫咪进度条，去掉统计行与列表中的重复进度数字
- 工具栏新增「设置」：可勾选代码质量 / 密钥泄露 / 依赖漏洞 / 静态缺陷，切换快速模式与完整模式，控制保存时自动扫描
- 设置应用后立即重新扫描；若当前正在扫描则提示「结束后生效」
- 面板内设置写入工作区 `.vscode/settings.json`，与扩展设置项保持一致

## 0.12.1

- 扫描中显示实时进度：当前运行的扫描器、已完成 x/4、已用 N 秒，每秒刷新
- 猫咪进度条由无限滚动改为按扫描器完成比例填充
- 扫描器逐个完成时立即更新进度，Maven 扫描较慢时能明确看到是在跑 SpotBugs 还是 Checkstyle
- SpotBugs 超时由 10 分钟收紧到 4 分钟，异常时不会长期停留在「扫描中」

## 0.12.0

- 扫描提速：SpotBugs / Checkstyle / Trivy 按文件指纹复用结果，源码或字节码未变化时不再启动 Maven 或 trivy
  - 只改 Java 时保存后约 14 秒（原先约 35 秒）
  - 只改配置时约 1~2 秒
- 上次扫描结果与扫描器缓存持久化，重开 IDE 后打开面板立即显示旧结果，后台再刷新
- 保存文件触发扫描时只响应 java/xml/properties/yml/toml/json 等可能影响结果的文件，并忽略 target、node_modules 等目录

## 0.11.1

- 修复 Tab 栏在窄侧边栏下最右侧被裁剪：改为自动换行，全部页签始终可见
- 修复「进行中」状态挤压严重等级筛选行：进度只保留在顶部猫咪进度条，等级行只显示统计
- 深度修复期间禁用扫描/修复/升级按钮，隐藏可修复条与构建提示，避免误操作与信息堆叠
- 精简深度修复确认弹窗：标题单行展示，文件清单、项目画像、配方说明收进详情区

## 0.11.0

- 深度修复支持按文件选择性应用：dry-run 预演后勾选要应用的文件，未勾选的文件会在修复后自动恢复原样
- 恢复时区分已跟踪文件与配方新建文件：前者从修复前快照 checkout，后者直接删除，不影响未提交改动
- 选择性应用后重新统计实际改动文件，再执行编译门禁
- 新增开关：`dependencyUpgrade.enabled` 控制是否显示「升级依赖」，`openRewrite.fileSelection` 控制是否弹出文件勾选

## 0.10.0

- 新增「升级依赖」：把 CVE 的修复版本直接写入 pom，一键消除依赖漏洞
- 只处理 pom 中显式声明版本的直接依赖；BOM 管理的依赖、传递依赖会列出跳过原因，不做猜测性修改
- 支持版本写成 `${xxx}` 的情况：属性只被该依赖引用时修改属性值，被多处引用时跳过并提示
- 升级前可多选依赖，升级后自动执行 `mvn -DskipTests compile` 门禁；编译失败自动还原 pom.xml
- CVE 详情新增「升级此依赖」，可直接针对单个组件升级

## 0.9.0

- 新增 SpotBugs + FindSecBugs 字节码级静态缺陷扫描：检测空指针、资源泄漏、可变对象暴露，以及 SQL 注入、命令注入、XSS、路径穿越、响应头注入等安全 sink
- 新增「静态缺陷」Tab，按严重度排序；安全类问题自动升级严重等级，并展示缺陷类别与 CWE
- 内置常见缺陷类型的中文说明与修复建议，未收录类型按类别回退，保证不出现空白
- 未构建（缺少 `target/classes`）时自动跳过，并复用「构建并扫描」入口；面板与 AI 导出同步新增该类问题

## 0.8.0

- 深度修复新增 dry-run 预演：先展示将改动的文件列表，可打开补丁查看，再决定是否执行；可在设置中关闭
- 新增问题级深度修复：Checkstyle 规则映射到 OpenRewrite 配方，单条问题即可运行对应配方
- 新增本地基线/忽略：面板增加「已忽略」Tab，支持忽略与恢复；忽略项不计入统计、建议与 AI 导出
- 忽略记录保存在 `.quality-center/baseline.json`，按稳定指纹匹配，代码移动不会失效

## 0.7.1

- 深度修复自动解析项目根 `pom.xml`，识别 Java 与 Spring Boot 版本
- 确认弹窗展示项目画像与推荐配方（静态分析、Spring Boot 升级评估），标注风险等级
- 推荐内容仅展示、不自动启用，并同步写入「质量中心」输出日志

## 0.7.0

- 深度修复改为「临时备份 + 原地改写」：不再 `git stash`，从根本上消除先一键修复再深度修复时的 stash 恢复冲突
- 回滚时先恢复代码到 HEAD，再应用备份补丁，未提交改动与未跟踪文件都能完整还原
- 默认配方扩展到 3 个：清理无用导入、`Objects.isNull` 改写、缩短全限定类名，确认弹窗展示每个配方的中文用途
- 修复改动统计改为与修复前快照对比，不再把用户已有的未提交改动算进去

## 0.6.2

- 猫咪改为 🐱 头像，去掉镜像翻转，各平台朝向一致
- 修复系统「减少动态效果」导致猫咪静止的问题：扫描与深度修复期间始终播放从左到右的波动动画
- 进度光带改为平滑渐变，速度与猫咪奔跑同步

## 0.6.1

- 深度修复复用猫咪进度条，实时显示当前阶段（备份改动 / 运行配方 / 校验编译 / 恢复改动）与已用秒数
- 深度修复期间暂停自动扫描，避免扫描到改写过程中的半成品代码
- stash 恢复冲突时列出具体冲突文件，可一键打开冲突文件或源代码管理
- 新增「放弃本次修复并恢复我的改动」，一键回到修复前并恢复未提交代码
- 深度修复全流程写入「质量中心」输出日志，失败时可点「查看日志」定位

## 0.6.0

- 扫描期间在面板顶部显示猫咪奔跑进度条：条纹流动 + 猫咪往返奔跑，扫描结束自动隐藏
- 适配系统「减少动态效果」偏好（prefers-reduced-motion）

## 0.5.2

- 深度修复不再要求工作区干净：检测到未提交改动时自动 `git stash --include-untracked` 备份，结束后恢复
- 回滚只撤销本次修复改动，不会丢失用户未提交的代码；恢复冲突时改动仍保留在 stash 中
- OpenRewrite 执行失败时自动撤销本次产生的改动并恢复备份

## 0.5.1

- 新增 `openRewrite.recipeArtifacts`：通过 `-Drewrite.recipeArtifactCoordinates` 加载额外配方包（如 `rewrite-static-analysis`），仍无需修改项目 pom
- 此前白名单只能使用 `rewrite-maven-plugin` 自带配方，现在可扩展到 OpenRewrite 静态分析配方库

## 0.5.0

- 新增「深度修复」：调用 OpenRewrite 社区配方做编译级重构，默认执行 `org.openrewrite.java.RemoveUnusedImports`
- 零 pom 侵入：以全限定坐标临时调用 `rewrite-maven-plugin`，不修改项目构建文件；默认只允许插件类路径自带的配方
- 安全护栏：要求工作区无未提交改动；修复后自动执行 `mvn compile` 门禁，失败可一键回滚
- 新增配置：`openRewrite.enabled`、`openRewrite.recipes`、`openRewrite.pluginVersion`、`openRewrite.compileGate`

## 0.4.5

- 一键修复支持布尔表达式简化：`false == x`、`x != true` 等改为等价写法（含 `!` 取反与双否定合并）
- 含字符串字面量或注释的行保守跳过，避免误改

## 0.4.4

- 严重度筛选改为多选，可同时勾选多个等级
- 增加「✕ 清除等级」快捷入口
- 空结果提示会列出当前已选等级

## 0.4.3

- 顶部严重度标签支持点击筛选（严重/高危/中危/低危），与标签页、搜索框可叠加使用
- 再次点击当前等级可取消筛选；统计显示为「共 X / N 项」
- 筛选后无结果时提示如何取消

## 0.4.2

- 修复展开详情抢占点击跳转的问题：点击条目恢复跳转到对应代码行，详情改由「详情」按钮展开
- CVE 条目没有代码位置，点击条目仍直接展开详情

## 0.4.1

- 代码质量问题补充中文说明与修复建议（覆盖 UnusedImports、ModifierOrder、SimplifyBooleanExpression 等常用规则，并对常见英文消息做中文替换）
- 密钥泄露问题补充中文类型与处置建议（API Key、私钥、云凭证、各类 Token、口令等）
- 三类问题的条目均可点击展开详情，展示中文说明、修复建议与原始信息
- report.md 中代码质量与密钥条目改用中文，并附修复建议

## 0.4.0

- CVE 列表改为展示中文摘要（组件、版本、CVSS、攻击向量、权限要求、影响面均由结构化字段生成，不依赖翻译服务）
- CVE 条目支持点击展开详情：影响组件、修复版本、CVSS/CWE、披露时间、修复建议、英文原文、参考链接
- 详情内可一键「打开漏洞库」「复制详情给 AI」（复制内容已含中文摘要与修复建议）
- issues.json 增加 zhSummary / advice / cvss / cwe 等字段

## 0.3.1

- 无可用构建产物时在面板给出提示，并提供「构建并扫描」按钮（执行 mvn package 后自动复扫）
- 后台扫描期间保留上一次结果继续展示，扫描完成后才覆盖，不再闪空白
- issues.json 增加 buildHint 字段

## 0.3.0

- 新增「修复建议」标签页：从扫描结果推导根因级行动方案（框架升级、依赖覆盖、密钥治理、人工处理）
  - 自动识别 pom.xml 中的 Spring Boot 版本，给出升级目标版本与影响范围
  - 按组件聚合 CVE，给出建议升级到的版本
  - 建议可单独复制给 AI
- Checkstyle 内置默认规则集：项目无自定义配置时自动使用，不再出现「未找到规则文件」而跳过
- Trivy 源码模式改用 `--offline-scan`，不再联网解析 pom，彻底避免 Maven 中央仓库 429 限流
- 429 限流错误改为可读的中文提示，且不再做无意义的重试
- issues.json / report.md 同步包含修复建议

## 0.2.1

- Checkstyle 等级按规则语义映射：无用导入/修饰符顺序等卫生问题降为低危，不再虚标高危
- CVE 扫描新增过滤：默认只显示有修复版本的漏洞，可配置最低等级阈值（trivy.minSeverity）
- CVE 按「漏洞编号 + 组件 + 版本」去重
- 支持项目根目录 `.trivyignore` 忽略清单（trivy 自动加载）

## 0.2.0

- 新增一键修复：删除无用导入、删除冗余导入、按 JLS 顺序重排修饰符
- 面板顶部展示可修复数量，支持整批修复或单条修复，修复后自动重扫
- 新增命令 `质量中心：自动修复可确定性问题`

## 0.1.3

- 「AI 可读取」提示移到统计栏右侧，改为紧凑的「AI 数据」按钮，点击直接打开 issues.json
- 列表上方只保留扫描异常与跳过原因，减少视觉噪音

## 0.1.2

- 面板顶部改为标签页切换：全部 / 代码质量 / 密钥泄露 / 依赖漏洞，标签上直接显示各类数量
- 替代原先的勾选框筛选，切换更直观

## 0.1.1

- 修复 IDE 进程 PATH 过期导致 Gitleaks / Trivy 被误判为未安装的问题，新增常见安装目录回退查找
- 每条问题新增「复制」按钮，支持只复制单条问题给 AI
- 新增 AI 可读结果文件：`.quality-center/issues.json` 与 `report.md`，每轮扫描后自动更新
- 跳过原因与扫描异常提示移动到列表上方，便于发现

## 0.1.0

首个版本：

- 聚合 Checkstyle（代码质量）、Gitleaks（密钥泄露）、Trivy（依赖漏洞 CVE）三类扫描
- 侧边栏统一面板，支持按来源筛选与关键字搜索
- 打开项目自动扫描、保存文件后自动增量扫描
- 一键复制为 Markdown，或导出报告文件
- 点击问题跳转到对应代码行
