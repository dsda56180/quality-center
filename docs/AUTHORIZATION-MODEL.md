# 一次到底授权模型（QCAuthorization v1，0.33.0 设计）

> 状态：设计定稿（2026-12-01），未进入实现。配套任务清单见 `docs/OPTIMIZATION-PLAN.md` 第 16 节（批次 6，T24–T33）。
> 背景证据：`docs/E2E-VERIFICATION-20261201.md`（0.32.13 在干净 sms 工作空间实测停在 5 个点）。

## 1. 结论

当前流程能自动跑通“计划 → 分组落盘 → 每组建构建 → 复扫 → 收尾账本”，但设计上不允许 AI 无人值守跑完：跨大版本、密钥轮换、间接依赖授权、静态规则族、人工判断项都要在运行中逐点问人。账本还把“未授权的 cross-line”算进 `eligible`，导致 AI 即使修完其余项也永远不能合法收尾。

本设计不改掉这些闸门，而是把它们**前置成一次授权**：人在开始前给出 `authorization.json`（可执行范围 + 例外白名单 + 终态策略），AI 在同一 run 内连续执行到终态；未授权项变成报告里的“待授权/人工”，不再变成对话回合。

一句话：**人授权一次，AI 跑到终态；默认拒绝，授权可审计、可失效。**

## 2. 现状盘点

| 决策点 | 现在存在哪 | 运行时的表现 | 一次到底的停点 |
| --- | --- | --- | --- |
| 修复范围 | `runState.scopes` + prompt `scope/scopes` | 未进阶段的范围只作条件项 | 范围外不修，影响“到底”的定义 |
| 构建/测试门禁 | `upgrade-policy.json`：`buildGate`、`runTests`、`mavenArgs` | 默认 `package` 且强制跑测试 | 干净 sms 在 `WxControllerTest` 的 ApplicationContext 上直接失败 |
| 跨大版本 | 计划里 `candidate.crossLine`；CLI `--allow-cross-line`；MCP `allowCrossLine` | `next` 返回 `needs-confirm`，prompt 明确禁止 AI 自行跨线 | 必停，等人 |
| 间接依赖版本覆盖 | `upgrade-policy.json` 的 `allowDependencyManagement` / `dependencyManagementAllowlist` | 未授权时在**建计划阶段**就被跳过 | 20 项 skipped，只能人工改策略后重新 plan |
| 静态规则族 | `rule-family-decisions.json`（accepted/rejected/manual） | prompt 要求“每族向用户确认一次” | 190 项、至少 7 族，等于 7+ 个回合 |
| 密钥 | gitleaks 结果 + `readiness.blockers` | 只报告，不自动改；未轮换不得 ready | 8 处，必停 |
| P0 风险 | `accepted-risks.json` 的 `acceptance` 四字段 | 未接受则 finalize 阻断 | 必停等人签 |
| 人工判断阈值 | `release-policy.json` `maxManualItems`（默认 0） | 超阈值最高 conditional | 431 项 manual，必然 conditional |
| AI 连续执行 | `agentPrompt` 的 `assist/drive/autopilot` | 只是提示词模式；autopilot 也只承诺“一次修到可修完”，且 cross-line/密钥/族仍要问 | 模式没有持久化，无法作为门禁依据 |

## 3. 问题分析

1. **授权没有载体**：决策散在 4 个文件 + CLI 参数 + prompt 文案里；重启会话后“用户已经同意过”无法被代码证明，AI 只能重新问。
2. **账本口径和闸门冲突**：`finalize.ts` 的 `planPending = planOpen - planBlocked`，cross-line 不在 `planBlocked` 里，于是算进 `eligible`；但 prompt 禁止 AI 写 cross-line。结果：有跨线候选的项目，`eligibleRemaining` 永远 ≥1，`finalize` 必拒。实测干净 sms 落盘 8/9 后仍剩 1。
3. **“一次问清”没有落点**：`autopilot` 让 AI 一次问 3 个问题，但回答只存在于对话里，后续 `quality_next` 不知道用户选了跨线还是跳线。
4. **人工项被当成“可执行”追问**：规则族用 `accepted/rejected/manual` 表达即可，但缺省状态下每族都要问；没有“整批预授权”的入口。
5. **环境类失败被当成代码失败**：`explain` 只说“先处理好”，没有区分“测试依赖外部 Kafka/Redis”与“改动把代码编译坏了”，AI 会原地打转或违规改测试。
6. **没有消费/失效语义**：即使把授权写进文件，也没有“一次授权只服务一个 run”“过期/策略漂移自动失效”，存在旧授权被新计划复用的问题。

## 4. 目标与非目标

**目标**

- 人只做一次授权（面板一键或 CLI 交互），AI 在同一 `runId` 内连续跑到 `finalize`，中途不再为“已授权/已放弃”的项目提问。
- 授权只放大“允许写什么”，**不降低门禁**：构建、测试、风险卡、密钥轮换仍然按原规则阻断 `ready`。
- 未授权项在终态报告里如实分类，不冒充已修复；`ready/conditional/blocked` 语义不变。
- 授权可审计、可撤销、可过期、可消费；默认拒绝。
- AI 不能给自己授权。

**非目标**

- 不追求“任何项目都能 ready”：外部环境、密钥轮换、P0 业务风险仍可能让结果停在 `conditional/blocked`。
- 不允许 AI 自行接受 P0 风险、自行确认密钥已轮换、自行改测试/降门禁。
- 不改业务语义、不扩大静态重构范围。

**“一次到底”的定义（本设计采用）**：一次人类授权 + 一次连续 run，AI 把授权内的项全部处理完，并给出终态结论（`ready/conditional/blocked` + 待授权/人工/阻断清单）；不是“没有任何人工前置”。

## 5. 方案比较

| 方案 | 做法 | 优点 | 问题 | 结论 |
| --- | --- | --- | --- | --- |
| A. 授权清单 + 写穿 | 新增 `authorization.json`，授权时写穿现有 policy/族决定/风险文件；门禁读清单例外 | 一次交互、可审计、与现有状态机兼容 | 需要新模块与账本改造 | **推荐** |
| B. 只做档位预设 | `conservative/standard/aggressive` 三档直接生效 | 交互最少 | 粒度粗，cross-line/DM 容易过度授权；无法逐包例外 | 作为 A 的 UI 预设，不单独做 |
| C. 逐项令牌 | 每个候选/每族单独发 token | 最细 | 190 项、20 依赖，授权成本高于修复 | 仅保留 per-family/per-package 覆盖能力 |
| D. 维持现状 | 逐点 `needs-confirm` | 最安全、零改动 | 无法一次到底；跨线还卡死收尾 | 保留为默认 `stop-at-gates` |
| E. AI 自授权 | AI 自己写授权文件 | 真正无人 | 安全边界失守，等于取消门禁 | **禁止** |

采用 **A + B 的 UI 预设 + C 的例外粒度**：清单是唯一事实，预设只是生成清单的快捷方式，任何一项仍可单独勾选/取消。

## 6. QCAuthorization v1

### 6.1 文件与写入者

- 路径：`.quality-center/authorization.json`；另有只读提案 `.quality-center/authorization-proposal.json`（AI/工具生成）。
- **写入者只有人**：
  - 面板「授权并开始」按钮（主路径，带勾选与摘要）；
  - `quality-center authorize` 交互式 CLI（必须 TTY 输入 `grantedBy` 与确认词；非交互调用直接失败）；
  - MCP 只提供只读（`quality_authorization` 或并入 `quality_agent_brief`），**不提供写授权工具**；
  - `agentPrompt` 明确：AI 可以生成/更新 proposal，不得创建、修改、删除 `authorization.json`，也不得用 shell 伪造。

### 6.2 Schema（v1）

```json
{
  "schemaVersion": "1",
  "authorizationId": "auth-20261201-0915",
  "status": "active",
  "grantedAt": "2026-12-01T09:15:00+08:00",
  "grantedBy": "daisd",
  "expiresAt": "2026-12-08T09:15:00+08:00",
  "runId": null,
  "terminalPolicy": "report-and-finish",
  "scopes": ["upgrade", "code", "static", "secrets"],
  "upgrade": {
    "runTests": false,
    "buildGate": "package",
    "crossLine": {
      "mode": "allow-list",
      "packages": [
        {
          "packageName": "org.apache.poi:poi-ooxml",
          "to": "5.4.0",
          "riskId": "R-POI-5X-01",
          "compatEvidence": "mvn -DskipTests package 通过；POI 3.x/5.x API 差异已核对"
        }
      ]
    },
    "dependencyManagement": {
      "mode": "allow-list",
      "packages": [
        { "packageName": "com.baomidou:mybatis-plus", "reason": "间接依赖 CVE，需在 dependencyManagement 锁定" }
      ]
    }
  },
  "static": {
    "families": {
      "accepted": ["expose-internal", "serial-version", "bean-property-injection"],
      "rejected": ["checkstyle-semantic"],
      "manual": ["qcsec-config", "astgrep-semantic"]
    },
    "maxBatch": 50,
    "sampleDiffRequired": true
  },
  "release": { "maxManualItems": 500, "requireTests": false },
  "secrets": { "mode": "report-only", "rotationConfirmedBy": null, "rotationConfirmedAt": null },
  "risks": { "accepted": [] },
  "binding": { "baseCommit": "9d4abfe", "policyFingerprint": "sha256:…" }
}
```

字段语义：

| 字段 | 语义 |
| --- | --- |
| `terminalPolicy` | `stop-at-gates`（默认，等同现状）或 `report-and-finish`（一次到底）；只影响“未授权项是否转终态”，不影响门禁 |
| `scopes` | 本次授权自动处理的类别；`all` 等价全选 |
| `upgrade.runTests/buildGate` | 授权时写穿 `upgrade-policy.json`；不允许命令行临时绕过 |
| `upgrade.crossLine.packages` | 精确匹配 `packageName + to` 才允许 apply；缺 `riskId`/`compatEvidence` 的条目在授权写入时即拒绝 |
| `upgrade.dependencyManagement` | 授权时按包追加 `dependencyManagementAllowlist`，**保持 `allowDependencyManagement=false`**（逐包放行，不打开全局开关）；已有计划若已跳过这些项，需重新 plan |
| `static.families` | 授权时批量写穿 `rule-family-decisions.json`（`decidedBy=grantedBy`）；未知族拒绝；`maxBatch` 限制单次批量写入条数 |
| `secrets` | 永远是 report-only；`rotationConfirmed*` 只能由人填，填充后才可能 `ready` |
| `risks.accepted` | 仅允许人随授权一起预接受；每条必须有 `riskId/acceptedBy/acceptedAt/mitigation/expiresAt`，且对应风险卡存在 |
| `binding` | 授权时快照 `baseCommit` 与策略文件指纹；运行中策略被外部改动 → 授权失效 |

### 6.3 生命周期

`proposal`（AI 生成建议） → `granted`（人确认，写文件） → `active`（首次使用时绑定 `runId`） → `consumed`（finalize 后） / `expired` / `revoked`。

- **一授权一 run**：首次被 `quality_next`/`apply` 读取时写入 `runId`；run 收尾（含 blocked/conditional）即 `consumed`。
- 续跑沿用同一 `runId`（T19 的 `needsContinue`）时授权仍有效；新 run 必须重新授权。
- 过期（默认 7 天，可配 1–30 天）、手动 `authorize --revoke`、`policyFingerprint` 变化、`baseCommit` 不符（可选开启）都会让授权立即失效，`next` 回到 `needs-confirm`。
- `authorization.json` 写入 event：`authorization.granted / revoked / expired / consumed`，供面板与审计读取。

### 6.4 优先级

`authorization.json` 的显式例外 > 参数默认 > policy 默认。授权写入时**写穿**到现有文件，运行期门禁仍读原文件；`authorization.json` 负责“例外（cross-line）、终态策略、审计、失效”。禁止出现“文件说不行、清单说行”却没有落点的双层真相：写穿后指纹必须一致，否则授权无效。

## 7. 账本与状态机改造

`finalize` 的 `completion` / `counts` 增加第四类：

| 状态 | 含义 | 影响 |
| --- | --- | --- |
| `eligible` | 已授权且可自动写 | `finalize` 必须为 0；否则拒绝收尾 |
| `awaiting-authorization` | 缺授权（未列 cross-line、DM 未授权、族未决定） | stop 模式：`next=needs-confirm`；report 模式：计入 carryover，允许收尾，最高 conditional |
| `manual` | 人工判断/收敛/静态残余 | 超过 `maxManualItems` → conditional |
| `blocked` | 密钥未轮换、P0 未接受、构建/环境硬失败 | 最高 blocked |

`next` 行为矩阵：

| authorized 剩余 | awaiting 剩余 | terminalPolicy | next |
| --- | --- | --- | --- |
| >0 | 任意 | 任意 | `apply/fix/phase`（继续修，不再问） |
| 0 | >0 | `stop-at-gates` | `needs-confirm`（现状） |
| 0 | >0 | `report-and-finish` | `finalize`（carryover 写明 awaiting 项） |
| 0 | 0 | 任意 | `finalize` |

关键修复：`eligibleRemaining` 只统计 authorized 剩余；cross-line 未列入清单时进入 `awaiting-authorization`，不再堵死收尾。AI 传入的 `eligibleRemaining` 仍只能更严格（取账本与声明的较大值），不能覆盖账本。

`finalize` 的返回语义：

- `report-and-finish`：authorized=0 即 `ok=true`（允许收尾），即使还有 awaiting/manual；`readiness` 按密钥/P0/manual 阈值落到 `conditional/blocked`。
- `stop-at-gates`：保持现状，authorized=0 但 awaiting>0 时返回“仍有 N 项待授权”，不收尾。

## 8. 各阶段接线

- **plan**：读取 `upgrade-policy`（授权写穿后的 DM allowlist）；`quality_next` 发现政策变化但计划仍旧 → `action=plan`（提示重新生成），避免“授权了但计划里没有”。
- **apply**：`allowCrossLine` 不再依赖临时 flag，改为校验授权清单的 `packageName + to` 精确匹配；授权失效/包不匹配 → 拒绝并说明缺哪一条。
- **static**：`quality_agent_brief` 输出已授权/待决定族；`quality_rule_family` 仍可单独改单族；批量授权只在授权写入时执行。首次批量写前必须给样本 diff（`sampleDiffRequired`），单次不超过 `maxBatch`。
- **finalize**：四态账本；`awaitingAuthorization` 进入 `completion.items` 与 Markdown 报告；`readiness` 将 awaiting 计为条件项，不当作 blocker。
- **status / panel**：显示授权摘要（谁、何时、到期、已消费/失效原因）、`awaiting` 数量、密钥/P0 状态；面板提供「授权并开始」「撤销授权」「查看提案」。
- **prompt**：`autopilot` 改为“先读授权清单；缺失才问一次；清单内不再确认；只有硬停止才问”。`drive` 保留 4 项确认，但把回答写入授权（仍由人点确认）。

### 8.1 现有扩权入口收口（必须先改）

当前 MCP 有三个“AI 可自行扩权”的入口，若不收口，授权清单形同虚设：

| 入口 | 现在能做什么 | 0.33.0 规则（有授权文件时） |
| --- | --- | --- |
| `quality_upgrade_apply.allowCrossLine` | AI 自己传 `true` 就能写跨线 | `allowCrossLine` 参数不再单独生效；必须命中清单 `packageName + to`，否则 `isError` 并指出缺哪条授权 |
| `quality_dependency_management` | AI 可把任意包追加进 `dependencyManagementAllowlist` 并重排计划 | 只允许追加清单 `upgrade.dependencyManagement.packages` 内的包；清单外的包返回“需人在面板授权”；永不把 `allowDependencyManagement` 翻成 `true` |
| `quality_rule_family` | AI 可把族写成 `accepted`，等于自批静态批量 | 有授权文件时：族必须在清单 `static.families` 的 accepted/rejected/manual 之一，写入必须与清单一致；清单未列 → `isError`，提示人用面板授权 |

无 `authorization.json` 时，这三个入口保持 0.32.13 的现有行为（逐点确认），保证旧项目不回归。收口点必须写进 `verify:authorization` 的反向用例。

## 9. 安全与审计

- 硬停止（不受 `report-and-finish` 影响）：授权失效/过期、P0 风险未在清单内、构建代码类失败同组 2 次、检测到密钥但未确认轮换（可继续报告，但不能 ready）、跨线包不在清单、用户撤销。
- 禁止 AI 写授权；禁止 AI 填 `rotationConfirmed*`；禁止 AI 把 `awaiting` 写成“已修复”。
- 授权内容进入 `final-report.json`（摘要 + hash），报告中必须能回答“哪些是授权后自动做的、哪些原本就未授权”。
- 写授权是本地文件操作，无法密码学防伪；通过 UI 交互、`grantedBy` 必填、事件审计与 prompt 约束降低误用，不使用“签名”假装强安全。

## 10. 兼容与迁移

- 无 `authorization.json` = 现状 `stop-at-gates`，行为与 0.32.13 完全一致；旧项目零迁移。
- 旧 `final-report.json` 没有 `awaitingAuthorization` 时，面板显示“未评估”，不默认 ready。
- 授权文件 schema 版本不符 → 不读、不猜，提示重新授权。

## 11. 验收标准

1. **一次授权跑通**（干净 sms）：授权 `runTests=false`、DM allowlist 19 项、cross-line `poi-ooxml→5.4.0`、`terminalPolicy=report-and-finish`；run 内不再出现 `needs-confirm`；final 报告为 `conditional`，列 8 处密钥、431 项人工、未授权族；授权状态 `consumed`。
2. **真 ready**（合成小项目）：无 cross-line、3 个族 accepted、测试通过、无密钥/P0 → `ready`，全程零提问。
3. **反向**：无授权时 cross-line 仍 `needs-confirm`；未授权 apply 被拒；AI 侧无写授权工具；过期/撤销后立即失效。
4. **账本**：cross-line 未授权时 `eligibleRemaining=0`、`awaitingAuthorization=1`；finalize 允许收尾且不误报 ready。
5. `npm run verify:all` 全绿，新增 `verify:authorization` 覆盖上述场景。

## 12. 任务清单（批次 5，0.33.0）

| ID | 任务 | 交付物 | 依赖 | 验收 |
| --- | --- | --- | --- | --- |
| T24 | 授权 schema 与只读 API | `src/authorization.ts`、`scripts/check-authorization.cjs` | — | 缺字段/过期/指纹不符/未知包/未知族一律拒绝；单测覆盖 |
| T25 | 人类授权入口、写穿与 proposal；收口 `quality_dependency_management` / `quality_rule_family` | `src/authorize.ts`（CLI 交互）、`panel` 按钮、`mcp.ts`（只读+门禁）、proposal 生成 | T24 | 非 TTY 调用失败；MCP 无写授权工具；清单外包/族被拒；授权后 policy/族/风险文件一致；有摘要 |
| T26 | 升级门禁接线 | `upgradePlanFile.ts`（DM/plan）、`cli.ts`/`mcp.ts`（crossLine 引用清单） | T24/T25 | 授权 cross-line 可落盘且精确匹配；未授权/过期/`allowCrossLine` 单传均拒绝；DM 项进入新计划 |
| T27 | 四态账本与 next/finalize | `finalize.ts`、`nextAction.ts`、`status.ts`、`agentPrompt.ts` | T24 | cross-line 未授权不再计入 eligible；report 模式可收尾；awaiting 字段进报告 |
| T28 | 终态策略、密钥与人工阈值 | `finalize.ts`、`releasePolicy.ts`、`panel/html.ts` | T27 | report 模式零中途提问；密钥/P0 最高 blocked；manual 超阈值 conditional |
| T29 | 静态规则族批量授权 | `ruleFamilyState.ts`（批量写）、`agentPrompt.ts`、`panel` | T25 | 7 族一次授予；未知族拒绝；首次批量前样本 diff；单批 ≤ maxBatch |
| T30 | 构建失败分类 | `agentOps.ts`/`explain`、`nextAction.ts` | — | 环境失败（如 ApplicationContext/Kafka）识别为 environment，不再要求改代码；代码失败仍走修复/回滚 |
| T31 | 审计、面板与提示词 | `upgradeEvents.ts`、`panel/*`、`agentPrompt.ts`、`README` | T26/T27 | 授权事件可追溯；面板与 brief 同源；autopilot 文案与门禁一致 |
| T32 | 端到端验收 | `scripts/verify-authorization.mjs`、干净 sms 工作空间、小 fixture | 全部 | 第 11 节 5 条全部通过；`verify:all` 绿 |
| T33 | 兼容优先候选策略（P1，可选） | `upgradePlanFile.ts` | T26 | 同线有修复版本时不提 cross-line；无修复才升级跨线，减少授权面 |

执行顺序：T24 → T25 →（T26 ∥ T29）→ T27 → T28 →（T30 ∥ T31）→ T32；T33 可后置。

## 13. 未决问题（实现前需拍板）

1. P0 风险预接受是否允许随授权批量签？建议允许但必须逐条列 `riskId` 与缓解、到期，且风险卡已存在；默认空。
2. `report-and-finish` 下 `manual` 阈值默认值：保持 0（只能 conditional）还是给项目级默认 500？建议保持 0，授权里显式填。
3. 环境类失败的判定边界：仅靠日志关键字（ApplicationContext/Kafka/Connection refused）是否足够，还是要项目声明 `testEnvRequired`？
4. 跨线兼容证据的最低要求：`mvn -DskipTests package` 是否够，还是必须附 API 差异清单与单测？
5. 授权有效期默认 7 天是否合适；是否支持“仅本 run 有效”（`expiresAt` 为空时以 consumed 为界）。
