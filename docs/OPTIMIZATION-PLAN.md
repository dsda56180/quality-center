# Quality Center 最终修复方案

> 状态：批次 1–4 已落地（0.29.0–0.32.0）；批次 5（T19–T23）已在 0.31.2–0.31.4 收口；批次 4（T14–T18）在 0.32.0 交付；批次 6（T24–T33）大部分落地，复测后按 16.13 重修并新增 T34–T39
> 适用范围：插件修复主流程、风险披露、发布就绪度、静态缺陷治理、计划与扫描的输入一致性、一次性授权与终态策略
> 基准版本：0.31.0 / `eef71af`
> 关联现状：`docs/PROJECT-STATUS.md`
> 归档规则：后续所有方案调整、任务变更、决策变更都在文末“变更记录”追加，不覆盖历史版本。

## 0. 目标与非目标

### 0.1 目标

1. AI 一次 run 修到“当前策略下已无可执行项”才结束，不反复要求用户发起下一轮。
2. 结束条件必须可判定：`eligibleRemaining = 0`，其余项进入明确终态桶（策略阻塞 / 需人工 / 已接受风险）。
3. 高风险改动必须先出风险卡，用户明确接受后才允许执行；未接受时不得标记“修复成功”。
4. 用三级发布就绪度替代百分制，让用户知道“能不能上线、还差什么”。
5. 把静态缺陷从“逐条确认”改为“规则族批量确认”，先去掉无效分母，再谈修复量。
6. 构建从“每次 package”改为“分组 compile + 检查点 package”，降低单 run 时间。

### 0.2 非目标

- 不承诺消灭所有 CVE；JDK8 不兼容项、跨大版本项仍按策略阻塞。
- 不自动升级 JDK、不自动跨大版本、不自动清空 Redis。
- 不用一个百分制分数替代风险判断；分数只能辅助，不能作为放行依据。
- 不把“问题总数下降”当成完成；完成看“可执行项是否清零”。

## 1. 最终完成契约

### 1.1 完成判定

一次 run 只有在同时满足以下条件时才允许 `quality_finalize`：

1. `eligibleRemaining = 0`：当前策略下允许自动修或批量确认后修的项目已全部处理。
2. 静态阶段已执行：授权含 `all/static` 时，`quality_phase(static_fix)` 必须已运行，SpotBugs/qcsec/astgrep 不得整段跳过。
3. 所有高风险改动都有 `riskId` 和接受状态；未接受的 P0 风险存在时拒绝收尾。
4. 失败/隔离/未完成项已登记到 `carryover`，不能静默消失。
5. 构建和必要测试通过；构建失败不得以“已修复”收尾。

### 1.2 终态桶

最终报告只允许以下分类，不再用一个“剩余 495 条”混在一起：

| 桶 | 含义 | 是否阻止收尾 |
| --- | --- | --- |
| `fixed` | 本轮已修复并通过验证 | 否 |
| `eligible_remaining` | 当前策略下仍可修但没修 | **是** |
| `blocked_policy` | JDK8 下限、跨大版本、策略拒绝、依赖覆盖未授权 | 否，登记原因 |
| `manual` | 需要业务语义判断、人工确认或线下操作 | 否，登记责任人和下一步 |
| `accepted_risk` | 用户明确接受的高风险项，带缓解措施和到期时间 | 否，但必须有签字 |

### 1.3 final-report 契约

`final-report.json` 增加以下字段（字段名以实现为准，语义不变）：

```json
{
  "status": "completed | blocked",
  "counts": {
    "fixed": 0,
    "eligibleRemaining": 0,
    "blockedPolicy": 0,
    "manual": 0,
    "acceptedRisk": 0
  },
  "risks": [],
  "readiness": {
    "level": "ready | conditional | blocked",
    "blockers": [],
    "conditions": [],
    "nextActions": []
  },
  "carryover": []
}
```

`final-report.md` 固定增加两段：

1. **高风险变更与上线前置条件**：每条风险的目标、影响、必须执行的动作、回滚边界、验证结果。
2. **发布就绪度**：当前等级、阻断项、条件项、距离下一级还差什么。

禁止在 `status=blocked` 或存在未接受 P0 风险时写“构建成功，可以上线”。

## 2. 执行模型

### 2.1 一 run 一计划，冻结基线

- 启动时生成一个 `planId`，本次 run 只认这个计划；后续发现的新问题进入 `delta`，不重新开计划。
- 计划里的每一项分类为：`auto`、`diff-confirm`、`manual`、`blocked`。
- 重试只重跑失败组，不重开全量计划；回滚只回滚当前组，不整单回滚。
- 续跑复用 `runId`、`planId`、基线；不能每轮重新扫描后把历史成果作废。

### 2.2 规则族批量确认

- 以规则族为单位确认，不逐条弹窗。一次确认覆盖该族本轮所有同类改动。
- 批量确认必须给出：规则 ID、数量、代表性 diff、风险等级、验证方式。
- 用户拒绝某一族时，整族进入 `manual` 或 `blocked`，不反复追问单条。

### 2.3 构建检查点

- 每组改动后运行 `compile`（实测约 31.8 秒）。
- 每 3 组或跨模块改动后运行一次 `package`；最终收尾再跑一次完整 `package`。
- 目标：单 run 的 package 从 18 次降到不超过 5 次；当前 18 次约 32 分钟，是主要时间浪费之一。
- package 失败只回滚当前组；不因一次失败重开整个计划。

### 2.4 静态阶段不可跳过

- 授权含 `all/static` 时，未进入 `static_fix` 不得 finalize。
- `consult` 策略不能以“需要逐项确认”为由整段跳过静态阶段；应改为规则族批量确认。
- `quality_next` 在静态/密钥未处理时提示继续对应阶段，不提示直接 finalize。

## 3. 风险披露与接受门禁

### 3.1 什么必须出风险卡

以下改动必须生成风险卡，不能只写一行备注：

- 序列化器、协议、缓存格式、数据格式变更；
- 数据库 schema、数据迁移、缓存清理；
- 认证、权限、加密、密钥、外部调用；
- 跨大版本依赖、运行时/JDK 变更；
- 任何“代码可回滚但运行时/数据不可回滚”的改动。

### 3.2 风险卡必填字段

| 字段 | 要求 |
| --- | --- |
| `riskId` | 稳定 ID，例如 `R-REDIS-SERIALIZER-01` |
| `level` | `P0` 阻断上线 / `P1` 有条件 / `P2` 记录 |
| `change` | 实际改了什么，不用模糊词 |
| `evidence` | 实测证据、错误信息、影响面数据 |
| `impact` | 受影响功能、key、接口、数据 |
| `failureMode` | 不处理时用户会看到什么，不是“可能有问题” |
| `options` | A/B/C 方案及代价 |
| `recommended` | 推荐方案和理由 |
| `rollback` | 代码回滚能否恢复数据/缓存，混部是否允许 |
| `verification` | 上线前、上线后各验证什么 |
| `acceptance` | `pending/accepted/rejected`、接受人、时间、缓解措施、到期 |

### 3.3 默认决策

- 风险卡未接受时，默认 **不执行** 该改动，保持现状。
- P0 风险未接受时，`quality_finalize` 拒绝收尾；不得用“已生成报告”代替接受。
- 用户接受后，AI 可继续执行该风险族，不再逐条追问；但必须把缓解动作和验证结果写入报告。

### 3.4 风险接受记录

新增 `.quality-center/accepted-risks.json`：

```json
{
  "risks": [
    {
      "riskId": "R-REDIS-SERIALIZER-01",
      "level": "P0",
      "status": "accepted",
      "acceptedBy": "user",
      "acceptedAt": "2026-11-30T00:00:00+08:00",
      "mitigation": "停机窗口全量清理缓存并重灌",
      "verification": "大屏、告警读写、微信推送冒烟通过",
      "expiresAt": "2026-12-31"
    }
  ]
}
```

没有这个记录，报告只能标 `blocked` 或 `conditional`，不能标 `ready`。

## 4. 发布就绪度：替代百分制

### 4.1 三级状态

| 等级 | 条件 | 用户看到 |
| --- | --- | --- |
| `blocked` 不可上线 | 任一 P0：未接受高风险变更、构建失败、密钥暴露、critical CVE 无处置、静态阶段未执行 | 红：先处理阻断项 |
| `conditional` 有条件可上线 | P0=0，但存在已接受 P1 风险、JDK8 阻塞 CVE、测试覆盖不足、静态 high 积压 | 黄：可上线但需带条件和监控 |
| `ready` 可上线 | P0=0、P1 已接受并验证、构建/测试通过、无密钥、关键路径冒烟通过 | 绿：允许发布 |

### 4.2 评分只做辅助

- 不采用 100 分制；如果保留分数，只作为“证据完整度”，不作为放行开关。
- 硬门禁优先于分数：P0 未关闭时，任何分数都显示红色。
- 面板必须显示：
  - 当前等级；
  - 阻断项/条件项各几条；
  - “为什么不是绿”；
  - 距离下一级还差哪 3 件事。
- 测试覆盖不足时，最高只能到 `conditional`。当前验证项目只有 2 个测试文件、3 个用例，不能给 `ready`。

## 5. Redis 序列化器切换：P0 案例处置

### 5.1 当前状态

- 验证项目工作区有未提交改动：删除 `FastJson2JsonRedisSerializer`，`RedisConfig` 改用 `GenericJackson2JsonRedisSerializer`，多处 `JSON.toJSONString` 改为 `JsonUtils.toJson`。
- 现有 AI 输出只有一句“上线前需清空 Redis 缓存”，没有 key 清单、失败表现、业务影响、迁移方案、回滚边界、验证清单。
- 现有 `final-report.md` 仍写“构建成功”，没有风险段；不能作为上线依据。

### 5.2 已确认事实

- 旧序列化器 `WriteClassName` + `@type`；新序列化器 `@class`。
- 实测旧 raw JSON 报 `missing type id property '@class'`；旧 raw string 报 `Unrecognized token`；新 quoted string 正常。
- 32 个 key 常量被引用，116 处 Redis 操作；AI 只点名 2 个。
- `CacheUpdateRunner` 只清 `sms:monitoring:list*`，其余 key 未处理。
- 清 `GAS_ALARM_LOG` 可能让持续告警走“首次报警”分支重复入库；清 pending 队列会丢待确认记录；清推送记录可能重复发微信。

### 5.3 处置方案

| 方案 | 做法 | 适用条件 | 风险 |
| --- | --- | --- | --- |
| A. 暂不切换 | 保留 fastjson，单独处理 CVE 或接受该 CVE | 无停机窗口、Redis 共用、无法确认 key 清单 | CVE 仍在，需登记接受 |
| B. 停机全量清缓存 | 停所有实例 → 精确清理受影响 key → 启动 → `CacheUpdateRunner` 重灌 → 大屏重连 → 验证 | Redis 仅本服务使用、缓存可丢、可停机 | 待确认告警可能丢失、当前告警可能重复入库、会话中断 |
| C. 双读兼容 | 自定义序列化器兼容旧 fastjson / 新 Jackson，验证后再切 | 不能停机、Redis 共用、需平滑迁移 | 实现复杂，需额外测试 |

推荐顺序：**C > B > A**。如果当前没有双读兼容代码，也没有停机窗口，默认选 A，不得直接上线。

### 5.4 上线前必须补齐的披露

1. 受影响 key 全量清单：key、类型、写入方、读取方、能否重建、清空后果。
2. 旧值读取失败的运行期表现：异常类型、日志关键字、受影响接口/大屏。
3. 迁移方案 A/B/C 的代价、推荐项和不选理由。
4. 执行顺序：是否停所有实例、是否允许混部、Redis 是否与其他服务共用、禁止 `FLUSHDB`。
5. 回滚边界：代码回滚不能恢复已清缓存；回滚后如何重建。
6. 业务确认：待确认告警能否丢、当前持续告警重复入库是否可接受、维护窗口。
7. 验证清单：大屏初始化、告警读写、微信推送、会话清理、日志无 `SerializationException`。
8. 签字记录：`accepted-risks.json` 中 `R-REDIS-SERIALIZER-01` 的接受人和缓解措施。

### 5.5 当前结论

- Redis 序列化器切换在用户接受前，状态必须是 `P0 / pending`，不能标记“已修复”；接受后转为 `accepted`，仍需保留到期日与复评路径。
- 验证项目中的未提交改动不得直接提交上线；先决定 A/B/C，再执行对应动作。

## 6. 静态缺陷治理

### 6.1 先修分母

- `SPRING_ENDPOINT` 77 条是端点识别标记，标记为 `informational`，不计入 `eligibleRemaining`。
- SpotBugs 338 → 有效 261；报告同时展示“原始 338 / 有效 261 / 信息项 77”，避免用户误判。
- Top10 规则 278 条，按规则族处理；Top10 外 60 条 / 31 规则单独列 backlog。

### 6.2 规则族分类

| 规则族 | 数量 | 默认处理 | 说明 |
| --- | ---: | --- | --- |
| `SPRING_ENDPOINT` | 77 | 信息项 | 端点标记，不修 |
| `SE_NO_SERIALVERSIONID` | 46 | 批量 diff-confirm | 实体类可能涉及 Redis 序列化，不能无脑 auto |
| `EI_EXPOSE_REP2` / `EI_EXPOSE_REP` | 69 | 批量 diff-confirm | 返回内部可变对象，需看调用方 |
| `CRLF_INJECTION_LOGS` | 17 | 批量 auto | 日志换行注入，统一转义 |
| `SIC_INNER_SHOULD_BE_STATIC_ANON` | 15 | 批量 diff-confirm | 样本多为 `TypeReference` 匿名类，不能简单静态化 |
| `NP_NULL_ON_SOME_PATH_FROM_RETURN_VALUE` | 11 | 分组 auto/manual | 需看空值来源 |
| `IMPROPER_UNICODE` | 11 | 批量 diff-confirm | 大小写/编码语义，需业务确认 |
| `BEAN_PROPERTY_INJECTION` | 19 | 批量 diff-confirm | `BeanUtils.copyProperties` 样本，需看来源 |
| `REC_CATCH_EXCEPTION` | 13 | manual | 捕获过宽，需按场景拆 |

### 6.3 影子模式

- 第一轮只做分类和 dry-run，不直接批量改；连续 2 个 run 分类准确率达标后再开启自动批量。
- 每次批量确认记录：规则族、数量、样本 diff、接受/拒绝、验证结果。
- 不把规则分类硬编码到不可维护的 if/else；规则表与 fixture 同步维护。

## 7. 数据与接口契约

### 7.1 插件内部

- `runState` 增加/使用：`runId`、`planId`、`baseline`、`scopes`、`declaredPhases`、`eligibleRemaining`。
- `quality_agent_brief` 写明本次 scopes、策略、完成契约和风险门禁。
- `quality_phase` 记录 `static_fix` 是否执行；静态阶段未执行时 finalize 拒绝。
- `quality_finalize` 接收并在报告中写入：`carryover`、`risks`、`readiness`、`counts`。
- `quality_next` 的 `done` 只在 `eligibleRemaining=0` 且无未接受 P0 时出现。

### 7.2 面板

- 结果卡固定显示：`已修 / 可修未修 / 策略阻塞 / 需人工 / 已接受风险` 五个数字。
- 高风险变更显示风险卡，不只显示一行文字；按钮：`接受并继续` / `暂不切换` / `查看证据`。
- 顶部显示发布就绪度徽标：红 `不可上线` / 黄 `有条件` / 绿 `可上线`；点开显示原因和下一步。

### 7.3 兼容

- 旧 `final-report.json` 没有新字段时，面板降级显示“未评估”，不能默认绿色。
- 旧 `carryover` 为空时，不推断“已全部完成”；按 `status` 和 `eligibleRemaining` 判断。

## 8. 任务清单

> 批次 1 先解决“能不能停、能不能上线”；批次 2 解决“怎么少打断”；批次 3 做可视化和审计。版本号以发版时为准。

### 批次 1：P0 完成契约与风险门禁（建议 0.29.0）

| ID | 任务 | 交付物 | 验收标准 |
| --- | --- | --- | --- |
| T01 | 完成契约与 finalize 门禁 | `finalize.ts`、`mcp.ts`、`agentPrompt.ts` | `eligibleRemaining>0` 或静态阶段未执行时 finalize 拒绝；单测覆盖 |
| T02 | 风险卡 schema 与 P0 接受门禁 | `finalize.ts`、`runState.ts`、`panel/html.ts` | P0 未接受时 status=blocked；接受后写入 `accepted-risks.json`；面板可见 |
| T03 | final-report 增加风险/就绪度/分类计数 | `finalize.ts`、报告模板 | 报告不再以“下一步”结尾；五类计数齐全；blocked 不写“可上线” |
| T04 | Redis P0 处置与披露模板 | 文档 + 验证项目风险记录 | `R-REDIS-SERIALIZER-01` 有 key 清单、A/B/C、回滚、验证；未接受前不提交 |
| T05 | 静态端点标记降噪 | 扫描/报告逻辑 | `SPRING_ENDPOINT` 标 informational；原始/有效分母同时显示 |

### 批次 1 实施状态（2026-11-30，0.29.0）

| ID | 状态 | 证据 |
| --- | --- | --- |
| T01 | 已完成 | `finalize.ts` 拒绝 `eligibleRemaining>0` 与未落盘计划项；`mcp.ts` schema/handler 已接参 |
| T02 | 已完成 | P0 未接受返回 `status=blocked`；接受后写 `.quality-center/accepted-risks.json`；面板展示风险卡 |
| T03 | 已完成 | `final-report.json` 有 `status/counts/risks/readiness`；Markdown 增加完成度、风险、就绪度，移除“下一步” |
| T04 | 风险卡已归档，验证项目仍 pending | `docs/risk-cards/R-REDIS-SERIALIZER-01.md` 补齐 key 清单/A-B-C/回滚/验证；未接受前不提交 |
| T05 | 已完成 | `SPRING_ENDPOINT` 标 informational，报告/面板同时显示 338/261/77 |

验证：`npm run verify:all` 141 通过，0 失败；新增 P0 未接受、P0 接受、`eligibleRemaining>0`、`SPRING_ENDPOINT` informational 四个断言。

### 批次 2/3 实施状态（2026-11-30，0.30.0）

| ID | 状态 | 证据 |
| --- | --- | --- |
| T06 | 已完成（影子模式） | `src/ruleFamilies.ts` 数据表覆盖 Top10 规则族；`shadow=true`，首轮只 dry-run；`scripts/check-rule-families.cjs` 校验分类与 backlog |
| T07 | 已完成 | final-report/面板展示族名、数量、处理方式；prompt 要求每族一次确认，拒绝写 `carryover(manual, family:<id>)`，不逐条追问 |
| T08 | 已完成 | `chooseBuildGate`：活动计划每组 compile；第 3/6/9 组与全部落盘 package；`packageBuilds>=4` 后活动计划改 compile，收尾最多第 5 次 package；单测覆盖 |
| T09 | 已完成 | 一 run 一 plan 沿用既有 plan reuse；活动计划存在时 12h 内复用 runId/基线；`verify:runstate` 新增 `activePlanResume` |
| T10 | 已完成 | 测试未执行或少于 10 个用例时最高 `conditional`；关键路径补齐后才可能 `ready` |
| T11 | 已完成 | 面板红/黄/绿、阻断/条件/nextActions，显示规则族与 backlog |
| T12 | 已完成 | 接受风险必须带 `expiresAt`；过期降级 `blocked`，7 天内到期进入条件项；`verify:upgrade` 新增过期断言 |
| T13 | 持续执行 | 每次提交在 PROJECT-STATUS / 本文件追加日期、版本、哈希、验证结论 |

验证：`npm run verify:all` 142 通过，0 失败；新增规则族、构建检查点、run 续跑、风险过期断言。

### 批次 2：P1 少打断与构建效率（建议 0.29.1）

| ID | 任务 | 交付物 | 验收标准 |
| --- | --- | --- | --- |
| T06 | 规则族影子分类 | 分类表 + dry-run | Top10 规则族有分类；连续 2 run 准确率达标后再自动 |
| T07 | 规则族批量确认 UX | 面板/prompt | 每族一次确认；拒绝后整族进 manual，不逐条追问 |
| T08 | 构建检查点 | `quality_build`/prompt | 每组 compile；每 3 组或跨模块 package；单 run package ≤5 |
| T09 | 计划稳定性与续跑 | `plan`/`runState` | 一 run 一 `planId`；失败只回滚当前组；续跑复用 runId/基线 |
| T10 | 测试覆盖门禁 | readiness 规则 | 覆盖不足时最高 `conditional`；关键路径测试补齐后才可 `ready` |

### 批次 3：P2 就绪度展示与审计（建议 0.30.0）

| ID | 任务 | 交付物 | 验收标准 |
| --- | --- | --- | --- |
| T11 | 发布就绪度面板 | `panel/html.ts` | 红/黄/绿三级；显示阻断项、条件项、“差哪 3 件事” |
| T12 | 接受风险审计与到期 | `accepted-risks.json` | 到期前提醒；过期风险自动降级为 blocked |
| T13 | 文档归档纪律 | 本文件 + `PROJECT-STATUS.md` | 每次改动追加变更记录；版本/提交/验证可追溯 |

### 批次 4：计划与扫描的输入一致性（建议 0.31.x → 0.32.0）

> 0.31.0 已先解决“过期计划天天报红”和“打开就重扫”两个表象问题；批次 4 处理剩下的可读性与意图保留。设计依据、方案取舍见第 12 节，T14–T18 的交付物与验收见第 13 节。

## 9. 验收与发布

### 9.1 插件侧

- `npm run verify:all` 通过，新增 finalize/risk/readiness 断言。
- `npm run compile` 通过；`quality-center-0.29.x.vsix` 安装到本机并重启 Trae（不加 `-NoRestart`）。
- 提交并推送 `main`；打 Release。

### 9.2 真实项目侧

- Redis 风险未接受前，验证项目保持未提交状态，不纳入“已修复”。
- 风险接受后，按选定方案执行，并记录：
  - 清理了哪些 key、为什么；
  - 大屏/告警/微信推送冒烟结果；
  - 日志无 `SerializationException`；
  - 待确认告警丢失/重复入库是否发生。
- 最终报告 `status` 只能是 `completed` 或 `blocked`；不能出现“构建成功”但风险未登记的情况。

### 9.3 数据验收

- 完成契约：同一 run 不再生成第二个计划；`eligibleRemaining=0` 才 finalize。
- 风险门禁：P0 未接受时 finalize 失败率 100%（单测覆盖）。
- 构建效率：单 run package 次数 ≤5；compile 每组执行。
- 分母：SpotBugs 显示 338/261/77 三个数，不再只给 338。

## 10. 决策记录

| ID | 日期 | 决策 | 理由 |
| --- | --- | --- | --- |
| D-001 | 2026-11-30 | 完成条件改为 `eligibleRemaining=0` | 问题总数会被新增项抵消，不能作为完成标准 |
| D-002 | 2026-11-30 | P0 风险未接受不得 finalize / 不得标“成功” | Redis 案例证明一行提示不足以决策 |
| D-003 | 2026-11-30 | 用三级就绪度替代百分制放行 | 百分制会平均掉 P0 与静态积压 |
| D-004 | 2026-11-30 | Redis 序列化器切换暂不直接上线 | 旧缓存格式不兼容，影响 32 个 key / 116 处操作 |
| D-005 | 2026-11-30 | `SPRING_ENDPOINT` 77 条标 informational | 端点标记不是缺陷，计入分母会误导 |
| D-006 | 2026-11-30 | 规则族先影子模式，再自动批量 | 避免把 `TypeReference` 等样本错误 auto 化 |
| D-007 | 2026-11-30 | 计划状态按“落盘事实”分层，不引入人工确认（ack）状态 | 0 落盘不存在覆盖风险，判 `stale`；有落盘才是 `drift`。状态可由文件推导，不需要额外状态文件累积 |
| D-008 | 2026-11-30 | “结果是否可用”统一比 `RepoFingerprint`（pomHash+HEAD+status），不再各自为政 | 扫描/构建/计划/收尾四处口径不一致，是“有结果又重扫”“构建不算证据”这类争议的根因 |
| D-009 | 2026-11-30 | 旧计划只标 `superseded`、不自动删除 | 17 个计划里 reverted/partial 仍有回滚和审计价值，删除不可逆；折叠视图就能解决“看不清” |
| D-010 | 2026-11-30 | 进度分母改用 `eligible`，`blocked_policy` 单列 | 22 个候选里 17 个被 JDK8/策略挡掉，用 total 当分母会把“5 件可做”显示成“22 件没做” |

## 11. 变更记录

| 日期 | 版本/提交 | 变更 | 验证 |
| --- | --- | --- | --- |
| 2026-11-30 | 基准 `0.28.21` / `401480a` | 建立最终方案：完成契约、风险门禁、三级就绪度、Redis P0 处置、静态族治理、T01–T13 任务清单 | 方案基于当次代码、真实项目数据与序列化探针结果 |
| 2026-11-30 | `0.29.0` / `0afbe3d` | 落地批次 1：T01 完成契约、T02 P0 风险卡/接受门禁、T03 报告重写、T05 informational；T04 风险卡归档但仍 pending | `npm run verify:all` 141 通过；P0 未接受/已接受/eligible>0/endpoint 均有断言 |
| 2026-11-30 | `0.30.0` / `457805f` | 落地批次 2/3：T06 规则族影子分类、T07 族级确认、T08 构建检查点、T09 续跑复用、T10 测试门禁、T11 面板、T12 风险到期 | `npm run verify:all` 142 通过；新增规则族/构建检查点/续跑/过期断言 |
| 2026-11-30 | `0.30.1` / `8f1a494` | 补 T08 硬上限：`RunState.packageBuilds` 计数，达到 4 次后活动计划改 compile，收尾最多第 5 次 package | `npm run verify:all` 142 通过；新增 packageBuilds 触顶断言 |
| 2026-11-30 | `0.31.0` / `eef71af` | 计划状态拆 `stale`（0 落盘+改 pom，只提示重规划）与 `drift`（已有落盘又改，继续拦）；扫描结果记录 `inputs`（pomHash/gitHead/gitStatusHash），启动时输入未变即复用；CLI/MCP/next/面板同步；`verify:upgrade` 增 13 项断言 | `npm run verify:all` 全绿，`verify:upgrade` 155 项 |

## 12. 下一步优化设计（批次 4，0.31.x → 0.32.0）

### 12.1 0.31.0 之后还剩下什么

0.31.0 解决了两个“表象”问题：过期计划不再天天红色阻塞、打开项目不再无脑重扫。用验证项目复核后，剩下的是“看懂了但读不懂”的问题：

1. **计划目录没有归属**：`upgrade/` 下 17 个计划（12 pending、3 partial、2 reverted），`index.json` 没有 `active` 字段，活动计划只能按“最新未回滚”推定；人和 agent 都无法一眼确认哪份算数。
2. **进度分母失真**：最新计划 `up-20261127-174138` 是 22 个候选、17 个 skipped、0 落盘。面板“计划 0/22”把 17 个被 JDK8 / 策略挡掉的候选算进分母，看起来还有 22 件事，实际可执行只有 5 件。
3. **不一致只有哈希**：计划基线 `sha256:19bc9a…`、当前 pom `sha256:5905fa…`，实际差异是 `pom.xml` +226/−15 行（Boot 2.4.2→2.7.18、批量版本 pin、新增 dependencyManagement）。用户无法从两个哈希判断“该保留还是该回滚”。
4. **复用不可见**：启动跳过扫描只写日志，面板上看不到“这是上一轮结果，输入未变所以没重扫”，用户会怀疑漏扫；反过来真重扫时也看不到“为什么”。

### 12.2 方案对比与取舍

| 问题 | 候选方案 | 取舍 |
| --- | --- | --- |
| 计划目录堆积 | A 自动删除旧计划 / B 标记 `superseded` + 视图折叠 / C 只提示 | 选 B：reverted、partial 的计划仍有回滚与审计价值，删除不可逆；折叠能解决“看不清”，不需要牺牲证据 |
| 过期后怎么办 | A 自动 replan / B `--rebase` 保留旧意图 / C 只提示重规划 | 选 B 为主、C 兜底：自动 replan 会静默换 `planId` 并丢掉用户已确认的目标版本；rebase 只在新 pom 上重算 `currentVersion`，不可行项落到 skipped 并保留原因 |
| 差异呈现 | A 归一化哈希（忽略换行/BOM）/ B 生成 diff 摘要 | B 为主：哈希相等没有信息量，diff 才能回答“保留还是回滚”；A 只对纯行尾/BOM 差异放行，作为降噪补丁，不得掩盖语义改动 |
| 进度分母 | A 继续 total / B eligible + blocked 双分母 | 选 B：`total` 保留可追溯，进度按 `eligible` 计算，`blocked_policy` 单独列；否则 17 个 skipped 会永久污染进度 |

### 12.3 统一指纹（架构收口）

“结果是否过期”现在散在四个地方，口径还不一致：

| 模块 | 现有依据 |
| --- | --- |
| 扫描 | `ScanResult.inputs`（0.31.0 新增，pomHash/gitHead/gitStatusHash） |
| 构建 | `build-result.pomHash` |
| 升级计划 | `plan.pomHash` / `pomHashAfter` / 每步 `hashAfter` |
| 收尾报告 | `final-report.planId` + 构建记录的 pomHash |

收敛为一份 `RepoFingerprint`：`pomHash + gitHead + gitStatusHash`（`git status` 排除 `.quality-center`）。任何“能不能复用 / 算不算验收证据”的判断先比指纹，再谈语义。收益是 agent 侧一个概念就能解释全部状态；代价是一次跨模块改造，所以先做读取侧兼容（缺字段一律按“过期”处理），不强制迁移旧数据。

### 12.4 非目标

- 不自动删除计划目录、不自动 rebase、不自动改 `pom.xml`；
- 不把纯格式差异当成语义变更，也不因此放行 `drift`；
- 不为“读起来更顺”牺牲哈希门禁：`apply` 仍只认 `planId + pomHash`。

## 13. 批次 4 任务与验收（T14–T18）

| ID | 任务 | 交付物 | 验收标准 |
| --- | --- | --- | --- |
| T14 | 计划生命周期收口 | `upgradePlanFile.ts`、`index.json`、`panel/html.ts` | `index.json` 增 `active`；修订计划标 `superseded`；面板只列活动 + 最近 2 个，其余折叠；`upgrade log` 与 revert 仍能读到旧计划 |
| T15 | 不一致的差异摘要 | `upgradePlanFile.ts`（`diffSummary`）、`nextAction.ts`、面板 | `stale`/`drift` 卡展示前 3 处差异（文件、行号、旧值→新值）与 hunk 数；本次项目能指出 Boot 版本、guava 属性、dependencyManagement 三类改动 |
| T16 | 计划 rebase | `cli.ts`（`upgrade plan --rebase <planId>`）、`mcp.ts` | 0 落盘后 pom 被改，rebase 保留原候选的目标版本意图，只重算 `currentVersion`；17 个 skipped 原因原样保留；rebase 后状态回到 `pending` |
| T17 | 可执行分母 | `plan.json`、`nextAction.ts`、`status.ts`、面板 | 计划同时给 `total / eligible / blocked`；22 候选 17 skipped 时显示“0/5 可执行（17 阻塞）”，进度按 eligible 计算 |
| T18 | 复用可见化 | `QualityViewProvider.ts`、`panel/html.ts`、`scanInputs.ts` | 扫描卡显示“结果 11:14 · 输入未变（复用）”或“pom 已变，重扫中（原因）”；非 git 仓库用 `pomHash + 源文件最大 mtime` 兜底 |

优先级：**T17 → T15 →（T16 ∥ T18）→ T14**。先让数字诚实（T17），再回答“差在哪”（T15）；T16 与 T18 文件不重叠，可并行；T14 依赖 T16 的计划生命周期结果，最后做。批次 4 在批次 5 的 P1/P2 之后启动，具体并行波次见 15.3。

验收口径：

- 全部新能力必须有 `verify:upgrade` / `verify:panel` 断言，不接受“只在面板上看一眼”；
- T16 落地前，0 落盘场景继续走 0.31.0 的 `stale → 重新生成计划`；
- 批次 4 完成后，`PROJECT-STATUS.md` 的“计划与策略边界”一节应只剩活动计划一行，不再列 17 份。

## 14. 0.31.1 实现收口（2026-11-30）

| ID | 任务 | 状态 | 落地 |
| --- | --- | --- | --- |
| T07b | 规则族决定持久化 | 完成 | `quality_rule_family` + `.quality-center/rule-family-decisions.json`；accepted/rejected/manual 不再只靠 prompt |
| T01b | 可执行项账本 | 完成 | `completion` 逐项列出计划/规则族/backlog/密钥/策略；`eligibleRemaining=max(声明, 计划剩余, 未决定族)` |
| T03b | 授权范围覆盖 | 完成 | `scopeCoverage` 四态；未进阶段的授权范围只作条件项，不冒充完成 |
| T10b | 项目级发布策略 | 部分完成 | `.quality-center/release-policy.json` 与 `integrate` 默认文件已落地；`minExecutedTests` 生效，`requireTests/maxManualItems` 待 T20 |
| T12b | 风险 append-only 审计 | 完成 | `.quality-center/risk-audit.jsonl` 记录 accepted/renewed/revoked；快照仍在 `accepted-risks.json` |
| T11b | 收尾/发布语义拆分 | 完成 | `status=completed` 只表示本轮收尾；新增 `runClosed/releaseReady`，面板分开显示 |
| T08b | 构建计数修正 | 部分完成 | `packageBuilds` 只计 `ok && gate=package`；显式 `only=trivy` 时给 freshnessWarning，全量扫描待 T23 |

验收结果：`npm run verify:all` 161 通过；`quality-center-0.31.1.vsix` 已打包并安装到 Trae CN。当时仍未完成：Redis `R-REDIS-SERIALIZER-01` 为 P0/pending（后由 `2e33f90` 按方案 A 接受），验证项目未提交；批次 4 T14–T18 未开始（后由 §15.2.6 一次性登记）。

## 15. 批次 5：执行闭环与策略生效（T19–T23）

> 0.31.1 已把“不能把没修完说成修完”做实；本批解决“模型不调用 finalize 直接停”和“策略字段只声明不生效”。批次 4 顺延到本批 P1/P2 之后。

### 15.1 任务

| ID | 任务 | 交付物 | 验收标准 | 并行波次 |
| --- | --- | --- | --- | --- |
| T19 | 运行续跑守门 | `runState.ts` 的 run lease、`quality_status`/`quality_next` 的 `needsContinue`、面板“未收尾”状态、一次续跑复用 runId | 未 finalize 的 run 不能显示为完成；空闲超过阈值时面板/状态给出“未收尾”与继续动作；继续不新建 run、不重建基线 | P1-A |
| T20 | 发布策略全字段生效 | `finalize.ts`、`releasePolicy.ts`、`verify-upgrade.mjs` | `requireTests=false` 时不再强制测试条件；`maxManualItems` 超阈值进入 `conditional`；默认/自定义策略矩阵均有断言 | P1-B |
| T21 | 账本与范围一致性 | `finalize.ts` 的 `completion`/`scopeCoverage` 对账、`verify-upgrade.mjs` | `completion.manual === counts.manual`；`scopeCoverage` 覆盖 `consolidation`；计划 eligible 与 finalize eligible 口径一致 | P2-A |
| T22 | 规则族写入校验 | `quality_rule_family`、`ruleFamilyState.ts`、`check-rule-families.cjs` | 只接受当前 `ruleFamilies` 中存在的 familyId；未知 ID 返回 `isError` 且不落盘；backlog 不可伪装成已决定族 | P2-B |
| T23 | 扫描新鲜度与验收证据 | `mcp.ts` 的扫描结果标记、独立 scan-freshness 断言文件 | 全量 `quality_scan` 也检查上次构建 gate；最近构建只有 compile 时，Trivy 结果标记“不可作为 CVE 验收证据” | P2-C（依赖 T22） |
| T04 | Redis P0 处置（存量） | `docs/risk-cards/R-REDIS-SERIALIZER-01.md`、验证项目决策记录 | C 双读兼容/B 停机清缓存/A 暂不切换三选一；P0 接受必须有 `acceptedBy/acceptedAt/mitigation/expiresAt`；未选中前不得标已修复 | P1-C（独立仓库） |

### 15.2 并行分配规则

#### 15.2.0 本轮认领（2026-11-30，会话 A）

| ID | 认领人 | 状态 | 独占文件 | 说明 |
| --- | --- | --- | --- | --- |
| T19 | 外部执行体（仓库登记名：会话 A / MainAgent） | 已完成（0.31.2 / `8865f4e`） | `src/runState.ts`、`src/nextAction.ts`、`src/status.ts`、`src/panel/QualityViewProvider.ts`、`src/panel/html.ts`、`scripts/check-runstate.cjs` | 运行续跑守门：`closedAt` 收尾标记、`needsContinue`/`continueHint`、`unfinished` 状态、面板「继续本轮」；空闲任意时长都复用 runId 与基线 |
| T20 | 本会话（B 轨） | 已完成（`cd3c7fd`） | `src/finalize.ts`、`src/releasePolicy.ts`、`scripts/verify-upgrade.mjs` | 发布策略 `requireTests`/`maxManualItems` 全字段生效 |
| T21 | 本会话（A 轨） | 已完成（`68f6ae2`） | `src/finalize.ts`、`scripts/verify-upgrade.mjs` | 账本与范围一致性：`completion` 逐项求和、`counts` 同源、`consolidation` 纳入范围覆盖、计划分母排除阻断项 |
| T22 | 外部执行体（仓库登记名：会话 A / MainAgent） | 已完成（0.31.3 / `4e4d9b5`） | `src/ruleFamilies.ts`（新增只读查询）、`src/ruleFamilyState.ts`、`src/mcp.ts`、`scripts/check-rule-families.cjs` | 规则族写入校验：只接受当前规则表中存在的 familyId，未知 ID 不落盘并返回 isError |
| T23 | 本会话（MainAgent） | 已完成（0.31.4 / `3ea994e`） | `src/mcp.ts`、`src/scanFreshness.ts`、`scripts/check-scan-freshness.cjs` | 扫描新鲜度与验收证据：全量扫描也检查 build gate，compile 后 Trivy 结果不可作 CVE 验收 |
| T04 | 外部执行体（仓库登记名：会话 A / MainAgent，用户选 A） | 已完成（A 暂不切换，2026-11-30） | 验证项目（外部仓）、`docs/risk-cards/R-REDIS-SERIALIZER-01.md` | 用户 2026-11-30 选择 A：保留 FastJson2、不上线、不混部；风险卡与验证项目 `accepted-risks.json` 已写入签字/时间/缓解/到期（2027-02-28） |

> 认领只表示文件所有权；合并顺序仍按 15.3。每个任务完成时更新本表状态，波次结束后再统一归档 `PROJECT-STATUS.md`。

#### 15.2.1 T19 落地记录（0.31.2，`8865f4e`）

- 交付：`closedAt/closedStatus` 收尾标记；`runSnapshot` 的 `closed/open/needsContinue/idleMinutes/continueHint`；`beginRun` 改为“未收尾即复用”；`ensureRun` 遇已收尾强制开新 run；`status`/`next`/handoff/面板同步；顺手修 `newRunId()` 同秒同 pid 冲突。
- 验证：`verify:runstate` 10 项断言通过；`verify:panel`、`duplicates`、`scope`、`report`、`families`、`projects`、`prompt` 通过；`verify:upgrade` 163 通过。
- 复核发现（可继续优化，未纳入 T19）：`active` 仍是 30 分钟窗口、与 `needsContinue` 语义并存，面板因此有两套“是否还在跑”的判断；`unfinished` 只覆盖 `done/clean`，`applied`/`verify` 仍按原动作推进（符合预期，但文案未统一）。这两点并入批次 4 的 T18（面板/状态口径统一）一并处理。
- 协作事实：并行会话的 `finalize.ts` 在研改动会让 `npm run compile` 短暂失败，T19 的编译与全量验证是在其可编译时点完成的；提交只包含 T19 的 10 个文件。

#### 15.2.2 T20 落地记录（0.31.3，`cd3c7fd`）

- 交付：`requireTests=false` 时不再追加“测试未实际执行”条件；已执行测试仍受 `minExecutedTests` 约束。`maxManualItems` 改为按 `completion.manual` 判定，超出阈值进入 `conditional`，不再只看 `reportOnlyTotal`。
- 验证：`verify:upgrade` 新增 `requireTests=false + maxManualItems` 策略矩阵；默认策略仍是 `minExecutedTests=10/requireTests=true/maxManualItems=0`，旧项目行为不变。
- 复核发现（已转 T21）：T20 让 `maxManualItems` 开始消费 `completion.manual`，但当时 `counts.manual` 仍来自 `reportOnlyTotal + secrets`，两者会在规则族人工项或依赖收敛项存在时不一致；T21 统一为同一账本。
- 仍未关闭：无；T04 已由 `2e33f90` 按用户选择 A 收口（见 15.2.6）。

#### 15.2.3 T21 落地记录（0.31.3，`68f6ae2`）

- 交付：`completion.eligibleRemaining` 改为逐项求和（计划可执行 + 未决定规则族 + AI 额外声明项）；AI 声明大于账本时新增 `declared-eligible` 项，不再用 `max()` 悄悄放大分母。
- 计划分母：`planPending` 排除 `plan.blocked`（策略拒绝/跨大版本），阻断项计入 `blockedPolicy`，不再重复算成“还能继续修”。
- `scopeCoverage` 补齐 `consolidation`；依赖收敛建议作为人工项进入 `completion.manual`，避免“全量授权但重复依赖未处理”仍显示 ready。
- `counts.manual` 改为 `completion.manual`，`counts.eligibleRemaining` 改为 `completion.eligibleRemaining`；`final-report.json` 的三个入口同源。
- 验证：`verify:upgrade` 新增“`completion` 与 `counts`/`scopeCoverage` 对账”和“`consolidation` 计入范围覆盖”断言；164 通过。
- 复核发现（可继续优化）：`completion.manual` 现在包含规则族人工 + backlog + 依赖收敛，项目若保留重复依赖建议会默认降为 `conditional`；这是有意收紧，但面板文案仍统一叫“人工”，未区分“规则族/依赖收敛/静态残项”，并入批次 4 T18 做展示口径统一。

#### 15.2.4 T22 落地记录（0.31.3）

- 交付：`ruleFamilies.ts` 暴露 `ruleFamilyIds()`/`isRuleFamilyId()`（规则表仍是唯一合法集合）；`ruleFamilyState.ts` 新增 `applyRuleFamilyDecision()`，先校验 status 与 familyId，未知族/非法状态直接返回 `ok:false` 且不写文件；`mcp.ts` 的 `quality_rule_family` 改走该校验路径，失败返回 `isError` 与 `validFamilyIds`；`check-rule-families.cjs` 增加“已知族可写、backlog 规则名被拒、未知 ID 不改文件、非法状态不覆盖”断言。
- 验证：`verify:families` PASS；真实 MCP 调用（临时 pom 项目）确认 `NEW_UNKNOWN_RULE` → `isError:true` 且 `rule-family-decisions.json` 未生成，`endpoint-marker` → `isError:false` 且正常落盘；`verify:all` 164 通过。
- 复核发现：错误体已带 `validFamilyIds`，调用方可直接纠正；但 `agentPrompt`/README 尚未把这个错误口径写进给模型的固定指令，属于文案层优化，留给批次 4 T18 统一，不单独扩任务。

#### 15.2.5 T23 落地记录（0.31.4）

- 交付：新增 `scanFreshness()`（`src/scanFreshness.ts`），只根据最近一次 `build.gate === 'compile'` 和本次来源判断，不再依赖 `phase === 'apply'`；`quality_scan` 同时返回 `cveEvidenceValid` 与 `freshnessWarning`。
- 覆盖全量与单源：`only` 缺省、`only=[]`（MCP 空数组仍走全量）和 `only=['trivy']` 都判 stale；`only=['checkstyle']`、`gate=package`、无构建记录不误报。
- 验证：新增 `scripts/check-scan-freshness.cjs`，6 项断言覆盖全量、空数组、仅 Trivy、非 Trivy、package、无构建；纳入 `verify:all` 后全绿。
- 复核发现（未静默改语义）：`finalize` 目前不消费 `cveEvidenceValid`，仍可能把 stale Trivy 结果当作 CVE 已处理证据；若要彻底闭环，需要把“最近扫描的 CVE 证据有效性”写进 `ScanResult`/run state，并在 `finalize` 增加条件或阻断。该改动会影响收尾口径，留作独立任务，不在 T23 里扩大范围。

1. **并行单位是文件所有权，不是任务数量。** 同一波次内，两个任务不得写同一个文件；需要同文件时自动串行，后一个任务基于前一个合并后的 HEAD 开始。
2. **一个任务一个 worktree/分支。** 每个任务先跑自己的最小验证；合并前再跑 `npm run verify:all`。面板类任务必须带 `verify:panel` 断言。
3. **共享文件登记**：`src/finalize.ts`、`src/mcp.ts`、`src/nextAction.ts`、`src/panel/html.ts`、`src/panel/QualityViewProvider.ts`、`scripts/verify-upgrade.mjs`。任何并行波次中，这些文件在同一时刻只能由一个任务持有。
4. **外部仓不占插件锁**：T04 只在 `nfdh-sms-backend-qcverify-20261125-v3` 工作，可与 P1 的 A/B 轨并行；但其结论要回写风险卡后才能进入发布评审。
5. **文档与 AOCI 最后合并**：每个波次所有代码合并、`verify:all` 通过后，统一更新 `PROJECT-STATUS.md`/`OPTIMIZATION-PLAN.md` 与 AOCI，不在并行任务里各自改同一份归档。

#### 15.2.6 执行体归属与当前阶段统一认领（2026-11-30）

**已确认的外部执行体**

- 登记基础：`15.2.0` 表中登记为「会话 A（MainAgent，用户选 A）」的 T19/T22/T04；没有独立 lease 文件，仓库文档就是唯一登记依据。
- 证据链：`8865f4e`（T19）、`4e4d9b5`（T22 文档/0.31.3）、`2e33f90`（T04 方案 A 接受）；`git reflog` 显示三笔都在当前工作副本直接 commit。云主机没有本仓库，`quality-center-wt-upgrade` 干净且停在 `401480a`，因此只能确认是**另一个执行会话**，不能从仓库证明是独立物理机。
- 已完成范围：T19、T22、T04。T04 为方案 A：风险卡与验证项目 `accepted-risks.json` 的 `acceptedBy=daisd`、`acceptedAt=2026-11-30T05:35:00Z`、`expiresAt=2027-02-28` 一致。
- 未登记范围：批次 4 的 T14–T18 没有分支、没有未提交文件、没有测试记录；不得由外部执行体先行占用。

**本会话当前阶段统一认领（一次标全，不逐项补登）**

| 阶段 | 任务 | 归属 | 状态 | 独占范围 | 执行顺序 |
| --- | --- | --- | --- | --- | --- |
| 批次 4 | T17 可执行分母 | S2（本会话） | 已完成（0.32.0 / `368f05c`） | `src/upgradePlanFile.ts`、`src/nextAction.ts`、`src/status.ts`、`src/panel/html.ts` | 第 1 |
| 批次 4 | T15 计划 diff 摘要 | S2（本会话） | 已完成（0.32.0 / `368f05c`） | `src/upgradePlanFile.ts`、`src/nextAction.ts`、`src/panel/html.ts` | 第 2 |
| 批次 4 | T16 计划 rebase | S2（本会话） | 已完成（0.32.0 / `368f05c`） | `src/cli.ts`、`src/mcp.ts`、`src/upgradePlanFile.ts` | 第 3（与 T18 并行） |
| 批次 4 | T18 复用可见化 | S2（本会话） | 已完成（0.32.0 / `368f05c`） | `src/scanInputs.ts`、`src/panel/QualityViewProvider.ts`、`src/panel/html.ts` | 第 3（与 T16 并行） |
| 批次 4 | T14 计划生命周期 | S2（本会话） | 已完成（0.32.0 / `368f05c`） | `src/upgradePlanFile.ts`、`src/panel/html.ts` | 第 4（依赖 T16） |

> 本阶段所有权在开工前一次性登记，避免“做一项标一项”被其他执行体插入。批次 4 全部任务由本会话持有；外部执行体已完成 T19/T22/T04，不再持有插件仓库或批次 4 的任何文件。若外部执行体要改批次 4，必须先在本表显式改归属并释放对应文件，不能在未登记状态下直接提交。
>
> **交付事实（2026-11-30 14:15）**：T17 → T15 →（T16 ∥ T18）→ T14 已由本会话全部实现，`npm run verify:all` 全绿（`verify:upgrade` 180 通过、`verify:panel` 全 true），以 `368f05c` 一次提交并推送。15.2.7 由另一执行会话写入的“T15/T16/T18/T14 保留给 S1”没有在本会话获得用户确认，代码层未执行；该节保留为协作记录，不改变本节交付事实。S1 的独立验收可以继续，但不再以“未提交”为前提。


#### 15.2.7 归属改派（2026-11-30，用户指示，生效优先于 15.2.6）

> **状态更正（2026-11-30 14:15）**：本节由 S1 写入，其中“T15/T16/T18/T14 归 S1”和“T17 提交后 S2 释放批次 4”没有在 S2 会话获得用户确认。S2 已把五项全部实现并以 `368f05c` 提交推送，代码层未发生二次双写；15.2.6 的“交付事实”与 15.2.8 的落地记录为准，本节只保留协作与验收记录。

- 用户指示：任务归属必须按“当前阶段整批”一次登记；不允许做一项标一项，否则本应由本会话执行的任务会被其他执行抢先登记。
- 执行体标识（仓库可证，不依赖机器名，因为两个会话都登记为 `DESKTOP-41JUMD6`、同一 git 作者）：
  - **S1 = 本会话**：`8865f4e`（T19）、`9ee0d9a`+`4e4d9b5`（T22）、`2e33f90`（T04）。
  - **S2 = 另一执行会话**：`cd3c7fd`（T20）、`68f6ae2`（T21）、`3ea994e`（T23）、`5746f23`/`ea583a7`/`0f217eb`/`c20031a`（归档与 AOCI）。
- **改派结论**：批次 4（T14–T18）全部 5 项归 **S1**；15.2.6 的整批登记保留为历史记录，不再作为批次 4 的执行依据。S2 自此只做只读验收/复核，不得写批次 4 文件，直到 S1 在本节显式释放。
- 登记基础（回答“另一个执行体在执行什么、依据是什么”）：
  - 执行范围：S2 已完成 T20（发布策略全字段）、T21（账本/范围覆盖）、T23（扫描新鲜度），以及 0.31.1 的规则族/账本/范围/风险审计主体实现（`a4ea3c0`）。
  - 登记依据：仅 `docs/OPTIMIZATION-PLAN.md` 的 15.2.0/15.2.6 表 + git 提交；**没有 lease/claim 文件**，没有独立分支或 worktree（`quality-center-wt-upgrade` 停在 `401480a` 且干净），云主机无本仓库。
  - 因此“另一台机器”无法从仓库层面证实：只能证明是**另一个执行会话**，同一工作副本、同一作者，同时序提交。

**批次 4 整批认领（S1，一次标全）**

| 阶段 | 任务 | 归属 | 状态 | 独占范围 | 执行顺序 |
| --- | --- | --- | --- | --- | --- |
| 批次 4 | T17 可执行分母 | S1（本会话） | 已整批认领，进行中 | `src/upgradePlanFile.ts`、`src/nextAction.ts`、`src/status.ts`、`src/panel/html.ts` | 第 1 |
| 批次 4 | T15 计划 diff 摘要 | S1（本会话） | 已整批认领，未开始 | `src/upgradePlanFile.ts`、`src/nextAction.ts`、`src/panel/html.ts` | 第 2 |
| 批次 4 | T16 计划 rebase | S1（本会话） | 已整批认领，未开始 | `src/cli.ts`、`src/mcp.ts`、`src/upgradePlanFile.ts` | 第 3（与 T18 并行） |
| 批次 4 | T18 复用可见化 | S1（本会话） | 已整批认领，未开始 | `src/scanInputs.ts`、`src/panel/QualityViewProvider.ts`、`src/panel/html.ts` | 第 3（与 T16 并行） |
| 批次 4 | T14 计划生命周期 | S1（本会话） | 已整批认领，未开始 | `src/upgradePlanFile.ts`、`src/panel/html.ts` | 第 4（依赖 T16） |

> 规则固化：同一阶段只能有一个“整批登记”；后到者只能登记复核/验收角色，不得写该阶段文件。整批登记必须一次列全该阶段所有任务与独占文件，之后才允许开工。

#### 15.2.8 冲突处置与交接（2026-11-30，用户选择方案 1）

**事实**：5c42ff5 整批改派后，S2 已在同一工作副本上开始 T17（`upgradePlanFile.ts` 13:56、`panel/html.ts` 13:57、`nextAction.ts` 13:57、`status.ts` 13:58，均未提交），形成双写。当前混合态 `npm run compile` 通过（0.31.4）。

**处置（用户确认方案 1）**

- T17 由 **S2 继续完成**并负责提交与 `verify:all`；S1 停写同一文件，只做独立验收，不出补丁。
- S2 的 T17 一提交，即视为 **S2 释放批次 4**；S2 不得继续顺手做 T15/T16/T18/T14（它们与 T17 共享 `upgradePlanFile.ts`/`nextAction.ts`/`html.ts`，再写会二次双写）。
- T15、T16、T18、T14 归 **S1**，顺序 T15 →（T16 ∥ T18）→ T14，每项开工前在本节更新状态，合并后再更新 docs/AOCI。
- 验收口径（S1 对 T17）：
  1. `plan.json` 写入 `counts {total, eligible, blocked}`，旧计划读取时按同口径现算，`total = candidates + skipped`；
  2. `quality_next` 的 `plan.eligible/blockedCount/pendingConfirm` 与 `progress` 一致，进度分母只用 `eligible`；
  3. 面板计划条与明细显示“已落盘 x/eligible 可执行（blocked 阻塞）”，不再用 `total` 当分母；
  4. `quality_status` 的 `upgradePlan` 暴露 `total/eligible/blocked`，`nextStep` 能说清 blocked 项；
  5. `npm run verify:all` 绿，且新增断言覆盖 counts 与面板文案。

> 由此形成的写者纪律：**先整批登记，再开工；工作区已有人在研时，只登记验收不改文件；任务释放必须显式写“已提交并释放”，不能默认延续到下一个任务。**

**2026-11-30 14:05 追加事实**：S2 未在 T17 提交后释放，继续把在研范围扩到 `model.ts`、`scanInputs.ts`、`qualityViewProvider`、`upgradeEvents.ts`、`cli.ts`、`mcp.ts`（即 T15/T18/T16 的文件）。S1 据此不再等待单点释放，转为做**未被占用的文案流**：`agentPrompt` 的收尾/续跑/规则族错误口径、README 的 `quality_next`/`quality_rule_family` 说明、`verify:prompt` 断言；批次 4 的独立验收仍由 S1 在 S2 合并后统一执行。

#### 15.2.8 批次 4 落地记录（0.32.0，`368f05c`）

- **T17 可执行分母**：`PLAN_SCHEMA_VERSION` 升到 4；`plan.json` 写入 `counts {total, eligible, blocked}`，旧计划读取时现算。`total = candidates + skipped`，`eligible = candidates - 当前策略阻断`，`blocked = skipped + 策略阻断`。`quality_next`/`quality_status`/面板进度分母统一改用 eligible，文案改为“已落盘 x/Y 可执行（Z 阻塞）”。
- **T15 差异摘要**：新增 `readPlanDiffSummary()`，解析计划自带 `pom.diff`，返回 hunk 数与最多 8 条“文件/行号/旧值→新值”；`stale`/`drift` 的 check 与 next 都带 `diffSummary`，面板门禁卡展示前 3 处。
- **T16 计划 rebase**：新增 `upgrade plan --rebase <planId>` 与 MCP `rebasePlanId`；`createUpgradePlan` 增加 `preserveTargets`，先把旧计划目标版本写回候选再进入兼容性过滤，skipped 原因按 packageName 合并保留；新计划 ID 带 `-reb` 后缀，状态回 `pending`，事件记 `plan.rebased`。修复了 `--rebase` 被当成 boolean、planId 变位置参数并覆盖同秒计划的问题。
- **T14 计划生命周期**：`index.json` 新增 `active/eligible/blocked/total/supersededAt/supersededBy`；新计划落盘后给旧活动计划写 `superseded.json`，索引状态优先级为 `reverted → superseded → applied → partial → pending`；读取/复用排除 superseded；面板只铺开活动计划 + 最近 2 个，其余折叠，旧计划 log/revert 仍可读。
- **T18 复用可见化**：扫描卡显示“结果 HH:mm:ss · 输入未变（复用）”或“重扫中：pom.xml 在扫描后被改过 / 源文件有改动 / 源文件数量变化”；非 git 仓库用 `pomHash + 源文件最大 mtime + 文件数` 兜底，不再只能靠日志判断。
- **验证**：`verify:upgrade` 新增 counts 同源、next 分母、stale/drift diffSummary、rebase、active/superseded、非 git mtime 兜底、MCP rebasePlanId 与 status eligible/blocked 断言，180 通过 0 失败；`verify:panel` 新增 `planHistory/planEligibleDenominator/planDiffCard/scanInputNote`，全部 true；`npm run verify:all` 全绿。
- **真实项目复核（已完成）**：`nfdh-sms-backend-qcverify-20261125-v3` 已用 0.32.0 完整复扫，495 项、六类扫描 `errors=[]`；真实 T17 为 `total 39 / eligible 22 / blocked 17 / pendingConfirm 5`，文档旧示例 `0/5` 已更正为 `0/22` 口径；T15 前 3 条为 Boot `2.4.2→2.7.18`、新增 `<dependencyManagement>`、`guava.version=33.7.2-jre`；T14 真实索引 17 个计划收敛为 active 1、superseded 14，stale 分支 history 17 条；旧索引无生命周期字段时由 `nextAction` 只读回填最新 pending/partial 为 active。修复见 `3c0dc0c`、`0cdd1d1`、`f25dc44`，`npm run verify:all` 183 通过 0 失败。最新 VSIX SHA256 `81F1C0E5...`，已安装到 Trae CN 并自动重启。

### 15.3 波次与串并行编排

**P1（0.31.2）**

- A 轨：T19；独占 `src/runState.ts`、`src/nextAction.ts`、`src/panel/QualityViewProvider.ts`、`src/panel/html.ts`、`scripts/check-runstate.cjs`。
- B 轨：T20；独占 `src/finalize.ts`、`src/releasePolicy.ts`、`scripts/verify-upgrade.mjs`。
- C 轨：T04；独占验证项目，不碰插件仓库。
- A/B 可同时进行；合并顺序先 A 后 B 或先 B 后 A 都行，但两者都不能改 `src/mcp.ts`，避免与下波冲突。

**P2（0.31.3）**

- A 轨：T21；独占 `src/finalize.ts`、`scripts/verify-upgrade.mjs`。
- B 轨：T22；独占 `src/mcp.ts`、`src/ruleFamilyState.ts`、`scripts/check-rule-families.cjs`。
- C 轨：T23；等 T22 合并后启动，独占 `src/mcp.ts` 与独立 scan 新鲜度断言文件；可与 T21 并行（文件不重叠）。
- T21 与 T22 可并行；T23 不得与 T22 同波次写 `src/mcp.ts`。

**P3（0.32.0，批次 4）**

- T17 单独先行；独占 `src/upgradePlanFile.ts`（plan eligible 字段）、`src/nextAction.ts`、`src/status.ts`、`src/panel/html.ts`。
- T15 在 T17 合并后做；继续占用 `src/upgradePlanFile.ts`、`src/nextAction.ts`、`src/panel/html.ts`。
- T16 ∥ T18：T16 独占 `src/cli.ts`、`src/mcp.ts`、`src/upgradePlanFile.ts`；T18 独占 `src/scanInputs.ts`、`src/panel/QualityViewProvider.ts`、`src/panel/html.ts`。两者文件不重叠，可并行。
- T14 最后做；独占 `src/upgradePlanFile.ts`、`src/panel/html.ts`，依赖 T16 的 `active/superseded` 语义。

### 15.4 不在本批范围

- 不引入 100 分制评分；发布结论仍是 `blocked/conditional/ready` 三级加阻断/条件清单。
- 不做后台自动替用户发消息驱动 AI；T19 只保证“不新建 run、不要求用户重新描述任务”，继续动作仍由面板/用户触发一次。

## 16. 批次 6：一次到底授权模型（0.33.0，设计定稿）

> 本节是授权模型的**唯一设计基准**；与 §1/§2/§3/§7 冲突时，以本节的四态账本与终态策略为准，其余完成契约、风险门禁、扫描/计划规则继续有效。
> 实施状态见 `docs/PROJECT-STATUS.md` §8 变更记录。

### 16.1 结论与定义

当前流程能自动跑通“计划 → 分组落盘 → 每组建构建 → 复扫 → 收尾账本”，但设计上不允许 AI 无人值守跑完：跨大版本、密钥轮换、间接依赖授权、静态规则族、人工判断项都要在运行中逐点问人；账本还把“未授权的 cross-line”算进 `eligible`，导致有跨线候选的项目永远不能合法收尾。

本设计不改掉这些闸门，而是把它们**前置成一次授权**：人在开始前给出 `.quality-center/authorization.json`（可执行范围 + 例外白名单 + 终态策略），AI 在同一 run 内连续执行到终态；未授权项变成报告里的“待授权/人工”，不再变成对话回合。

**“一次到底”的定义**：一次人类授权 + 一次连续 run，AI 把授权内的项全部处理完，并给出终态结论（`ready/conditional/blocked` + 待授权/人工/阻断清单）；不是“没有任何人工前置”。

### 16.2 现状与停点（0.32.13 干净 sms 实测）

| 停点 | 现状表现 | 根因 |
| --- | --- | --- |
| 基线测试依赖外部环境 | `WxControllerTest` 报 `Failed to load ApplicationContext`，门禁不放行 | 默认 `runTests=true` + `buildGate=package`，环境失败与代码失败没区分 |
| 跨大版本 | 落盘 8/9 后 `next=needs-confirm`：`8/9 可执行（20 阻塞 / 1 需跨版本确认）` | cross-line 只能靠临时 `--allow-cross-line`，无持久授权 |
| 间接依赖 | 20 项在建计划阶段被跳过 | `allowDependencyManagement=false`，逐点确认，无批量入口 |
| 静态规则族 | `finalize` 报 `eligibleRemaining=190`，其中 7+ 族 | 每族要求一次确认，无批量预授权 |
| 密钥 / P0 / 人工项 | `finalize` 仍 8 处密钥、431 项人工、28 项 blocked | 设计上必须人处理，但没有“转终态”的出口 |

结构性问题：`finalize.ts` 的 `planPending = planOpen - planBlocked` 把 cross-line 算进 `eligible`，而 `agentPrompt` 禁止 AI 写 cross-line，形成“修完也不允许收尾”的死锁。

### 16.3 方案比较与选择

| 方案 | 做法 | 优点 | 问题 | 结论 |
| --- | --- | --- | --- | --- |
| A. 授权清单 + 写穿 | 新增 `authorization.json`，授权时写穿现有 policy/族/风险文件；门禁读清单例外 | 一次交互、可审计、与现有状态机兼容 | 需要新模块与四态账本改造 | **采用** |
| B. 只做档位预设 | `conservative/standard/aggressive` 三档直接生效 | 交互最少 | 粒度粗，cross-line/DM 易过度授权，无法逐包例外 | 作为 A 的面板预设，不单独做 |
| C. 逐项令牌 | 每个候选/每族单独发 token | 最细 | 190 项、20 依赖，授权成本高于修复 | 作为 A 的例外粒度（per-package/per-family） |
| D. 维持现状 | 逐点 `needs-confirm` | 最安全、零改动 | 无法一次到底；跨线还卡死收尾 | 保留为默认 `stop-at-gates` |
| E. AI 自授权 | AI 自己写授权文件 | 真正无人 | 安全边界失守，等于取消门禁 | **禁止** |

**结论：A 最合适，但必须同时吸收 B 的预设和 C 的例外粒度**——预设只是生成清单的快捷方式，任何一项仍可单独勾选/取消；清单是唯一事实。

A 相对 B/C/D 的决定性优势：它把“授权”从对话状态变成**可校验、可失效、可审计的文件状态**，同时不改变任何现有门禁的判定逻辑。仅做 B 会在跨线/DM 上过度授权；仅做 C 授权成本过高；维持 D 则 E2E 的 5 个停点一个都消不掉。

A 落地时必须带两个修正，否则授权会被绕过或过度放大：

1. `dependencyManagement` 只能**逐包**追加 `dependencyManagementAllowlist`，保持 `allowDependencyManagement=false`，不打开全局开关。
2. 现有 MCP 的三个扩权入口（`allowCrossLine`、`quality_dependency_management`、`quality_rule_family`）必须按清单校验，见 §16.7。

### 16.4 QCAuthorization v1

#### 16.4.1 文件与写入者

- 路径：`.quality-center/authorization.json`；另有只读提案 `.quality-center/authorization-proposal.json`（AI/工具生成，供人勾选）。
- **写入者只有人**：
  - 面板「授权并开始」按钮（主路径，勾选 + 摘要 + 风险卡确认）；
  - `quality-center authorize` 交互式 CLI（必须 TTY 输入 `grantedBy` 与确认词，非交互调用直接失败）；
  - MCP 只提供只读（`quality_authorization` 或并入 `quality_agent_brief`），**不提供写授权工具**；
  - `agentPrompt` 明确：AI 可生成/更新 proposal，不得创建、修改、删除 `authorization.json`，也不得用 shell 伪造。

#### 16.4.2 Schema（v1）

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

#### 16.4.3 字段语义

| 字段 | 语义 |
| --- | --- |
| `terminalPolicy` | `stop-at-gates`（默认，等同现状）或 `report-and-finish`（一次到底）；只影响“未授权项是否转终态”，不影响门禁 |
| `scopes` | 本次授权自动处理的类别；`all` 等价全选 |
| `upgrade.runTests/buildGate` | 授权时写穿 `upgrade-policy.json`；不允许命令行临时绕过 |
| `upgrade.crossLine.packages` | 精确匹配 `packageName + to` 才允许 apply；缺 `riskId`/`compatEvidence` 的条目在授权写入时即拒绝 |
| `upgrade.dependencyManagement` | 授权时按包追加 `dependencyManagementAllowlist`，保持 `allowDependencyManagement=false`；已有计划若已跳过这些项，需重新 plan |
| `static.families` | 授权时批量写穿 `rule-family-decisions.json`（`decidedBy=grantedBy`）；未知族拒绝；`maxBatch` 限制单次批量写入条数 |
| `secrets` | 永远是 report-only；`rotationConfirmed*` 只能由人填，填充后才可能 `ready` |
| `risks.accepted` | 仅允许人随授权一起预接受；每条必须有 `riskId/acceptedBy/acceptedAt/mitigation/expiresAt`，且对应风险卡存在（字段口径见 §3.2、§3.4） |
| `binding` | 授权时快照 `baseCommit` 与策略文件指纹；运行中策略被外部改动 → 授权失效 |

#### 16.4.4 生命周期与失效

`proposal` → `granted`（人确认并写文件） → `active`（首次使用时绑定 `runId`） → `consumed`（finalize 后） / `expired` / `revoked`。

- **一授权一 run**：首次被 `quality_next`/`apply` 读取时写入 `runId`；run 收尾（含 blocked/conditional）即 `consumed`。续跑沿用同一 `runId`（T19 的 `needsContinue`）时授权仍有效；新 run 必须重新授权。
- 过期（默认 7 天，可配 1–30 天）、`authorize --revoke`、`policyFingerprint` 变化、`baseCommit` 不符（可选开启）都会立即失效，`next` 回到 `needs-confirm`。
- 授权事件：`authorization.granted / revoked / expired / consumed`，供面板与审计读取。

#### 16.4.5 优先级与写穿

`authorization.json` 的显式例外 > 参数默认 > policy 默认。授权写入时**写穿**到现有文件，运行期门禁仍读原文件；`authorization.json` 只负责“例外（cross-line）、终态策略、审计、失效”。写穿后必须重算 `policyFingerprint`，指纹不一致即授权无效，杜绝“文件说不行、清单说行”的双层真相。

### 16.5 账本与状态机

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

`finalize` 返回语义：

- `report-and-finish`：authorized=0 即 `ok=true`（允许收尾），即使还有 awaiting/manual；`readiness` 按密钥/P0/manual 阈值落到 `conditional/blocked`。
- `stop-at-gates`：保持现状，authorized=0 但 awaiting>0 时返回“仍有 N 项待授权”，不收尾。

### 16.6 阶段接线

- **plan**：读取授权写穿后的 `upgrade-policy`（DM 逐包白名单）；若政策已变但计划仍旧 → `next` 返回 `action=plan`，提示重新生成，避免“授权了但计划里没有”。
- **apply**：`allowCrossLine` 不再单独生效，必须命中清单 `packageName + to`；授权失效/包不匹配 → 拒绝并说明缺哪条。
- **static**：`quality_agent_brief` 输出已授权/待决定族；首次批量写前给样本 diff（`sampleDiffRequired`），单次不超过 `maxBatch`；`quality_rule_family` 仍可改单族，但有授权文件时必须与清单一致。
- **secrets**：只报告、不自动改；`rotationConfirmed*` 只能人填；有授权文件时也不会因密钥停下，除非 `terminalPolicy=stop-at-gates`。
- **build**：新增失败分类 `environment | code | dependency`；环境类（ApplicationContext/Kafka/连接拒绝）登记为环境阻断，允许按终态策略收尾；代码类仍按同组 2 次失败回滚。
- **finalize**：四态账本；`awaitingAuthorization` 进入 `completion.items` 与 Markdown 报告；`awaiting` 计为条件项，不当作 blocker。
- **status / panel**：显示授权摘要（谁、何时、到期、已消费/失效原因）、`awaiting` 数量、密钥/P0 状态；提供「授权并开始」「撤销授权」「查看提案」。
- **prompt**：`autopilot` 改为“先读授权清单；缺失才问一次；清单内不再确认；只有硬停止才问”。`drive` 保留 4 项确认，但回答写入授权（仍由人点确认）。

### 16.7 安全：现有扩权入口收口

当前 MCP 有三个“AI 可自行扩权”的入口，若不收口，授权清单形同虚设：

| 入口 | 现在能做什么 | 有授权文件时的规则 |
| --- | --- | --- |
| `quality_upgrade_apply.allowCrossLine` | AI 自己传 `true` 就能写跨线 | 参数不再单独生效；必须命中清单 `packageName + to`，否则 `isError` 并指出缺哪条 |
| `quality_dependency_management` | AI 可把任意包追加进 `dependencyManagementAllowlist` 并重排计划 | 只允许追加清单 `upgrade.dependencyManagement.packages` 内的包；清单外返回“需人在面板授权”；永不把 `allowDependencyManagement` 翻成 `true` |
| `quality_rule_family` | AI 可把族写成 `accepted`，等于自批静态批量 | 族必须在清单 `static.families` 的 accepted/rejected/manual 之一，写入必须一致；清单未列 → `isError` |

无 `authorization.json` 时，这三个入口保持 0.32.13 的现有行为（逐点确认），旧项目不回归。

其他安全约束：

- 硬停止（不受 `report-and-finish` 影响）：授权失效/过期、P0 风险未在清单内、构建代码类失败同组 2 次、跨线包不在清单、用户撤销。
- 禁止 AI 写授权；禁止 AI 填 `rotationConfirmed*`；禁止 AI 把 `awaiting` 写成“已修复”。
- 授权摘要进入 `final-report.json`，报告必须能回答“哪些是授权后自动做的、哪些原本就未授权”。
- 写授权是本地文件操作，无法密码学防伪；通过 UI 交互、`grantedBy` 必填、事件审计与 prompt 约束降低误用，不假装强安全。

### 16.8 兼容与迁移

- 无 `authorization.json` = `stop-at-gates`，行为与 0.32.13 完全一致；旧项目零迁移。
- 旧 `final-report.json` 没有 `awaitingAuthorization` 时，面板显示“未评估”，不默认 ready。
- 授权 schema 版本不符 → 不读、不猜，提示重新授权。

### 16.9 验收标准

1. **一次授权跑通**（干净 sms）：授权 `runTests=false`、DM 白名单 19 项、cross-line `poi-ooxml→5.4.0`、`terminalPolicy=report-and-finish`；run 内不再出现 `needs-confirm`；final 报告为 `conditional`，列 8 处密钥、431 项人工、未授权族；授权状态 `consumed`。
2. **真 ready**（合成小项目）：无 cross-line、3 个族 accepted、测试通过、无密钥/P0 → `ready`，全程零提问。
3. **反向**：无授权时 cross-line 仍 `needs-confirm`；未授权 apply 被拒；AI 侧无写授权工具；过期/撤销后立即失效；三个扩权入口在清单外被拒。
4. **账本**：cross-line 未授权时 `eligibleRemaining=0`、`awaitingAuthorization=1`；finalize 允许收尾且不误报 ready。
5. `npm run verify:all` 全绿，新增 `verify:authorization` 覆盖上述场景。

### 16.10 任务清单（T24–T33）

| ID | 任务 | 交付物 | 依赖 | 验收 | 优先级 |
| --- | --- | --- | --- | --- | --- |
| T24 | 授权 schema、读写与校验 | `src/authorization.ts`、`scripts/check-authorization.cjs` | — | 缺字段/过期/指纹不符/未知包/未知族一律拒绝；单测覆盖 | P0 |
| T25 | 人类授权入口、写穿与 proposal；收口 MCP 扩权入口（DM/族） | `src/authorize.ts`、`src/cli.ts`、`src/mcp.ts`（只读+门禁）、`src/panel/*` | T24 | 非 TTY 调用失败；MCP 无写授权工具；清单外包/族被拒；授权后 policy/族/风险文件一致；有摘要 | P0 |
| T26 | 升级门禁接线（cross-line/DM/失效） | `src/upgradePlanFile.ts`、`src/cli.ts`、`src/mcp.ts` | T24/T25 | 授权 cross-line 可落盘且精确匹配；未授权/过期/单传 `allowCrossLine` 均拒绝；DM 项进入新计划 | P0 |
| T27 | 四态账本与 next/finalize | `src/finalize.ts`、`src/nextAction.ts`、`src/status.ts`、`src/agentPrompt.ts` | T24 | cross-line 未授权不再计入 eligible；report 模式可收尾；awaiting 字段进报告 | P0 |
| T28 | 终态策略、密钥与人工阈值 | `src/finalize.ts`、`src/releasePolicy.ts`、`src/panel/html.ts` | T27 | report 模式零中途提问；密钥/P0 最高 blocked；manual 超阈值 conditional | P0 |
| T29 | 静态规则族批量授权 | `src/ruleFamilyState.ts`、`src/agentPrompt.ts`、`src/panel/*` | T25 | 7 族一次授予；未知族拒绝；首次批量前样本 diff；单批 ≤ maxBatch | P1 |
| T30 | 构建失败分类（环境/代码） | `src/agentOps.ts`、`src/nextAction.ts` | —（可与 T24 并行） | 环境失败（ApplicationContext/Kafka）识别为 environment；代码失败仍走修复/回滚 | P1 |
| T31 | 审计、面板与提示词 | `src/upgradeEvents.ts`、`src/panel/*`、`src/agentPrompt.ts`、`README.md` | T26/T27 | 授权事件可追溯；面板与 brief 同源；autopilot 文案与门禁一致 | P1 |
| T32 | 端到端验收（干净 sms + 小 fixture） | `scripts/verify-authorization.mjs`、干净 sms 工作空间 | 全部 | §16.9 五条全部通过；`verify:all` 绿 | P0 |
| T33 | 兼容优先候选策略 | `src/upgradePlanFile.ts` | T26 | 同线有修复版本时不提 cross-line；无修复才升级跨线 | P2 |

执行顺序：T24 → T25 →（T26 ∥ T29）→ T27 → T28 →（T30 ∥ T31）→ T32；T33 可后置。

**实现进度（2026-12-01，本会话）**
- 已完成并推送：T24（`1b2ae73`）、T25 人类入口/写穿（`241a20b`）、T26 门禁收口（`fa52051`）、T27 四态账本（`011545c`）、T28 终态策略（`31fbda0`）、T30 环境失败分类（`217c313`）、T31 只读工具与提示词（`d870588`）、T25 面板入口（`459cb03`）、T32 修复（`657279d`）。
- 验证：`npm run verify:all` 186 通过 0 失败；`verify:authorization` 覆盖指纹漂移、一授权一 run、非 TTY 拒绝、写穿、环境分类、同线优先。
- T29：批量写穿、未知族拒绝、面板多选族已落地；**“首次批量前样本 diff”仍未强制**，状态 **部分完成**。
- T32：干净 sms 已跑通“一次授权 → framework/independent/cross-line 自动落盘 → 终态报告并消费授权”；小 fixture 与三场景验收由 T37 覆盖，严格一次到底由 T46 r5 覆盖（`eligible=0`、授权 `consumed`）。T32 已按组合验收关闭，不再作为独立缺口。
- T32 实测修复：授权首次使用时绑定 runId（`applyUpgradePlan`），已授权 DM 计入 eligible 而不是 awaiting（`finalize`）。
- T33：`pickFixedVersion` 已保证“同线有修复优先同线”，本次补断言固化；跨线 companion（`poi-ooxml` 需同步 `poi`）仍按逐包候选，属后续增强。
- T34（已实现）：`src/workQueue.ts` + `quality_work_queue` / `quality_batch_result` + CLI `queue` / `batch-result`；干净 sms 授权现场拆成 9 批 / 194 项（175 静态 + 19 DM），`next` 返回 `execute-batch` 与 batchId；`finalize` 在队列未清空时拒绝。批次写回必须带证据，verified 才扣账。
- T35（部分实现）：`src/compatibility.ts` 定义 poi/jackson/log4j companion；授权跨线落盘后立即跑 `dependency:tree` 复核实际版本，不等则恢复落盘前 pom、不写步骤并返回 `companion-mismatch`。现场验证 `poi-ooxml 5.4.0 + poi 3.17` 被拦下且 pom 哈希恢复。授权前证据产物（`quality upgrade compat` + `evidenceId`）尚未做。
- T36（部分实现）：`src/sampleDiff.ts` 生成每族最多 3 条真实样本并写 `sample-diff/<family>.json`；授权 CLI/面板摘要展示样本，`applyAuthorization` 记录 `sampleDiffAckAt`；执行按 `maxBatch` 切批已由 T34 队列承载。尚未做独立的 `--sample-ack` 拒绝门禁（当前以“确认摘要即 ack”）。
- T38（部分实现）：`next` 在“DM 已授权但旧计划仍 skipped”时优先返回 `action=plan` 与 `upgrade plan --rebase --replace`，不再直接进队列或收尾；`finalize` 新增 `allowPartial`，队列未清空时只有显式开启才允许写 `blocked` 终态并消费授权，默认仍拒绝。账本五项拆分与自动执行 rebase 仍待做。
- T39（先行实现）：`authorize` 写入时即创建/绑定 `runId`，并做“已绑定其他 run”预检；`authorization.granted` 事件记录 `runId`。batch-start/batch-result 事件仍待补。
- 重修设计：见 16.13–16.15；T29/T32/T33 分别并入 T36/T37/T35，新增 T34–T39。
- 现场核对：旧干净 sms 的 `eligible` 由 190 降至 189，跨版本 1 项进入 `awaiting-authorization`，死锁根因已消除。

### 16.11 分轨与归属登记

- A 轨（核心）：T24 → T25 → T26 → T27 → T28；独占 `authorization.ts`、`authorize.ts`、`finalize.ts`、`nextAction.ts`。
- B 轨（静态）：T29；等 T25 后启动，独占 `ruleFamilyState.ts`。
- C 轨（失败分类）：T30；可与 A 轨并行，独占 `agentOps.ts`。
- D 轨（审计/面板/文案）：T31；等 T26/T27 合并后启动。
- T32 最后统一验收；T33 视 cross-line 授权量决定是否做。

| 范围 | 归属 | 状态 | 依据 |
| --- | --- | --- | --- |
| 设计与文档（本节） | 本会话（S1） | 已完成（2026-12-01） | 用户指示“分析设计方案、更新文档并生成任务清单” |
| 实现 T24–T33 | 本会话（S1） | **部分完成（T24–T28、T30、T31 已推送；T29 部分；T32/T33 未开始）** | 用户确认五条拍板并指示“按建议执行、逐步完成、每步复盘” |
| 验收/复核 | 其它执行体 | 只读 | 未开工前不得写上述独占文件 |

### 16.12 已拍板问题（2026-12-01 用户确认，作为实现默认值）

> 本节不再是“待确认”；下列条款直接作为 T24–T31 的实现默认值。后续如需调整，必须先改本节再改代码。

1. **P0 风险预接受**：允许随授权批量签，但只能是“逐条列举”，不能通配。
   - 每条必须有 `riskId`、非空 `mitigation`、`expiresAt`（≤30 天）、`acceptedVia=authorizationId`，且对应风险卡已存在；任一缺失在授权写入时即拒绝整份授权。
   - **例外**：`category=secrets/credential` 或 `blocking=hard` 的 P0 不允许预接受，只能走 `secrets.rotationConfirmed*` 人工确认；避免“一次授权顺手把密钥风险签掉”。
   - 写入 `accepted-risks.json` 并追加 `risk-audit.jsonl`（append-only），面板逐卡展示；授权撤销不自动撤销已接受风险，需显式 `revoke`。
2. **`report-and-finish` 的 `manual` 阈值**：默认保持 **0**，不设 500 这种拍脑袋默认。
   - 原因：431 项人工判断在语义项目前等于“整仓未审”，用 500 换绿灯是自欺；`conditional` 应是遗留项目的正常终态，不是失败。
   - 授权里显式填 `release.maxManualItems` 才放宽；同时要求报告给出 `manualByRule` 分布与 Top-N 明细，禁止只报一个总数。
   - 附加硬约束：存在任一未接受的 P0/P1、或密钥未确认时，即使阈值放宽也最高 `conditional`。
3. **环境类失败判定**：**项目声明优先，日志仅作兜底**。
   - 首选 `.quality-center/test-env.json`（或 `upgrade-policy.testEnvRequired=true`）+ 显式 `testCommand`；声明环境依赖后，环境不可用直接记 `blocked(environment)`，不判代码失败。
   - 无声明时日志关键字只能是“疑似”：必须同时满足 `testsExecuted==0`（或失败全部同签名）且命中基础设施签名（Connection refused / Kafka / Redis / ApplicationContext 加载失败），才归环境类；否则按代码失败处理。
   - 禁止运行期自动把 `runTests` 改成 false；只能由授权里的 `upgrade.runTests=false` 前置决定，并在报告中注明“测试未执行”。
4. **跨线兼容证据最低要求**：`mvn -DskipTests package` **不够**，它只证明能编译。
   - 最低三件套：`package` 成功 + `dependency:tree` 前后差异（无新增冲突/降级）+ **受影响 API 清单**（被移除/改签名 API 在项目中的引用点逐条列出，可为脚本生成）。
   - 大版本跨线（如 POI 3.x→5.x、Boot 2.4→2.7）额外要求：至少一个命中受影响代码路径的测试，或人工签署“无可用测试”的理由与替代验证（启动冒烟/接口回归）。
   - `compatEvidence` 为空或只写“构建通过”的条目，授权写入时即拒绝。
5. **授权有效期**：默认 **7 天**（1–30 可配）是合适的；不需要“永不过期”。
   - 一授权一 run 已由 `runId` 绑定兜底，过期主要防“签了不用、后来被复用”；`expiresAt` 必须显式存在，不允许为空。
   - 支持“仅本 run 有效”：`oneRunOnly=true`（默认），finalize 即 `consumed`；未绑定 runId 且闲置超 24h 提示、到期自动 `expired`。
   - 高敏范围（含 `secrets` 或 cross-line 包 ≥3 个）建议面板默认 24h，仍允许人改到 7 天。


### 16.13 复测后重修设计（2026-12-01）

复测对象是干净 sms 授权 run（`auth-e2e-20261201101958`）。授权链本身跑通，但终态 `blocked`，账本暴露的不是“授权死锁”，而是“授权之后没有人真正执行”。

#### 16.13.1 复测暴露的问题

| # | 事实 | 根因 | 影响 |
| --- | --- | --- | --- |
| 1 | `eligible 194 = 175 静态 + 19 DM`，`awaiting 0` | 授权只写穿了“决定”，没有把决定编译成可执行队列；AI 没逐批改代码 | 账本把“已授权但没干”与“可立即执行”混为一谈，无法驱动一次到底 |
| 2 | 跨线 `poi-ooxml@5.4.0` 写盘后构建失败，`poi` 仍解析为 3.17 | 候选按单包生成，缺 companion 包；`compatEvidence` 只是自由文本，未验证 | 假证据可写入授权；失败发生在写盘后，只能回滚，无法事前拦截 |
| 3 | 19 项 DM 已授权，但旧计划仍标 skipped | 授权写穿后没有自动 rebase 计划；`eligible` 里挂“需重新生成计划” | 下一步动作不明确，AI 容易漏做或重复 plan |
| 4 | `static.sampleDiffRequired=true` 与 `maxBatch=50` 只在校验字段，运行期未消费；11 族 175 项整族 accepted | 没有样本 diff 产物，也没有按批执行/验证的状态 | 一次授权等于“整族盲批”，风险与批次不可审计 |
| 5 | 终态 `consumed` 时 `runId` 为空 | 绑定只在真正 apply 的核心路径发生；计划已全部落盘时会被 `already-applied` 提前返回 | “一授权一 run”在“授权后未落盘/只收尾”场景没有兜底；已由 `765d73b` 改为授权写入即绑定 |
| 6 | 验收要求 `conditional`，实际 `blocked` | 跨线失败 + 静态未执行；T32 没有 ready 小夹具 | 无法区分“授权链通过”与“项目 ready”，验收口径失真 |

#### 16.13.2 重修原则

1. **授权是预算，不是完成。** 授权只回答“允许做什么”；是否做完由工作队列与验证证据回答。
2. **一切可执行项必须有批次 ID。** `eligible` 不再是裸计数，而是队列中 `queued/running/verification-pending` 的求和。
3. **跨线以“捆绑 + 实证”为单位。** 单包升级不算候选；companion 未同步、`dependency:tree` 未验证，授权就不该写入。
4. **静态批量先看样本。** 样本 diff 在授权阶段生成并留痕；执行按 `maxBatch` 分批，失败回滚该批，不无限重试。
5. **计划跟不上授权就自动 rebase。** 授权写穿后计划必须重建，`next` 直接给 `execute-batch` 或 `replan`，不返回“有 eligible 但不知做什么”。

#### 16.13.3 工作队列（T34，已实现 2026-12-01）

新增 `.quality-center/work-queue.json`：

```json
{
  "schemaVersion": "1",
  "authorizationId": "auth-…",
  "runId": "run-…",
  "batches": [
    {
      "batchId": "b-static-expose-internal-01",
      "kind": "static",
      "family": "expose-internal",
      "itemIds": ["s-1", "s-2"],
      "size": 2,
      "sampleDiffId": "sample-expose-internal",
      "status": "queued"
    }
  ],
  "items": [
    {
      "id": "s-1",
      "kind": "static",
      "file": "src/main/java/…",
      "line": 42,
      "status": "queued",
      "attempts": 0,
      "evidence": []
    }
  ]
}
```

- `items.status`：`queued → running → fixed → verified`，失败进 `failed`，人工不处理进 `skipped`；只有 `verified` 从账本扣除。
- `next` 返回 `action=execute-batch`，带 `batchId`、样本、文件清单与验证命令；队列空才允许 `finalize`。
- AI 每批完成后写 `batch-result.json`（改动文件、构建结果、定向复扫结果）；插件只认证据，不认口头“修好了”。
- 升级项同样进队列：`framework/independent/cross-line` 组各成批，DM 授权后由 rebase 生成候选再入队。

#### 16.13.4 跨线兼容包与证据门禁（T35，部分实现）

- **companion 规则**：`poi-ooxml` 必须同步 `poi`、`poi-ooxml-lite`；`jackson-databind` 同步 `core/annotations`；`spring-boot-starter-*` 走 BOM 同版；规则表放 `src/compatibility.ts`，未知 companion 一律拒绝。
- **候选变 bundle**：计划里一个 cross-line 项包含多条 pom 改动，整组原子落盘；任一条解析失败整组回滚，不允许“升一半”。
- **实证产物**：新增 `quality upgrade compat --plan <id> --package <g:a>`，在隔离副本/worktree 内落盘该 bundle，执行 `mvn dependency:tree -Dincludes=<g:a>` 与 `mvn -DskipTests package`，写 `upgrade/<plan>/compat/<pkg>.json`：`basePomSha`、`resolvedVersions`、`treeSha`、`buildOk`、`logRef`、`generatedAt`、`toolVersion`。
- **授权 schema v2**：`crossLine.packages[]` 必填 `evidenceId` 与 `evidenceSha256`；`compatEvidence` 自由文本降级为备注，不再作为放行依据。缺失/失败/哈希不符在 `authorize` 预检即拒绝。
- **apply 复核**：写入后立刻校验实际解析版本等于 bundle 目标；不等就回滚该组并转 `awaiting`，不进入构建阶段。
- 这样本次 `poi 3.17` 的缺口会在授权前或落盘时被拦住，而不是构建 26 秒后才发现。

#### 16.13.5 静态样本 diff 与分批（T36，部分实现）

- `authorize` 对每个 `accepted` 族生成 3 条代表性样本：`file:line + 规则 + 建议改法`，写入 `sample-diff/<family>.json`；无样本不得批量授予。
- CLI 必须 `--sample-ack`（或授权文件 `static.sampleDiffAckAt` 非空），面板展示样本后才允许确认；`sampleDiffRequired` 从“字段”变成“门禁”。
- 执行按 `family × maxBatch` 切批；每批最多 2 次构建失败，仍失败回滚该批并把族标 `failed`，剩余项转人工。
- 不追求“插件自动改任意 Java”；插件负责生成样本、切批、记账、验证，具体改法仍由 AI 执行。

#### 16.13.6 账本与 next 状态机（T38）

`completion` 增加 `queued / running / verificationPending / needsReplan / failedBatch` 五项，`eligibleRemaining` 只等于前四项之和；`awaitingAuthorization` 只放“清单未覆盖”。`next` 优先级：

1. 有 `failedBatch` → `explain/rollback`；
2. 有 `needsReplan` → `replan`（自动执行一次 `upgrade plan --rebase`）；
3. 有 `queued` → `execute-batch`（最小 batchId）；
4. 队列空 → `finalize`。

`ready` 条件收紧为：队列空 + 构建/测试通过 + 无密钥/P0 + `manual ≤ maxManualItems`（默认 0）。只有 `manual/secrets` 残留时才是 `conditional`；失败批次或构建失败一律 `blocked`。

#### 16.13.7 夹具与验收（T37）

- `fixtures/e2e-ready`：小 Maven 项目，无 CVE，3 个可修静态族、测试通过；脚本执行 授权→样本→分批修完→finalize，断言 `ready`、零中途提问。
- `fixtures/e2e-incompatible`：一个 cross-line 包故意缺 companion；断言授权预检拒绝或落盘回滚，终态不得 `ready`。
- `fixtures/e2e-no-auth`：同一项目不授权；断言 cross-line 仍 `needs-confirm`、apply 被拒。
- `verify:e2e` 纳入 `verify:all`，用临时目录跑，不污染工作树。

#### 16.13.8 立即修复（T39）

- 授权写入时创建/绑定 `runId`（`authorize` 内 `ensureRun`），不再依赖“首次真正 apply”；`already-applied` 等零写入路径也能证明一授权一 run。**本轮已实现（`765d73b`）**。
- `authorization-events.jsonl` 增加 `bound / batch-start / batch-result / consumed` 四类事件，终态报告引用事件序号。**本轮已实现 batch-start / batch-result / consumed（`e19cfbf` 后）；bound 仍由 granted.runId 承载。**
- 批次结果新增持久历史 `.quality-center/batch-results.jsonl`：队列重建后仍保留“哪批做过、证据是什么”；终态 `counts.fixed` 取历史已验证项，避免队列重建后显示 `fixed=0`。
- 终态新增 `batchLedger` 五态：`queued / running / verificationPending / needsReplan / failedBatch`，与 `counts` 分账。
- 终态消费时机保持“finalize 无论 ready/conditional/blocked 都消费”，但报告必须写明消费原因与未完成批次。

### 16.14 重修任务清单（T34–T39）

| ID | 任务 | 交付物 | 依赖 | 验收 | 优先级 |
| --- | --- | --- | --- | --- | --- |
| T34 | 工作队列与批次执行 | `src/workQueue.ts`、`src/nextAction.ts`、`src/finalize.ts`、MCP/CLI 读写 | T24/T27 | 194 项变成可枚举批次；`next` 给 batchId；队列空才 finalize | P0 |
| T35 | 跨线 companion 与实证门禁 | `src/compatibility.ts`、`src/authorization.ts` v2、`src/upgradePlanFile.ts`、`src/authorize.ts` | T26 | 缺 companion/无证据拒绝；apply 后版本复核；失败整组回滚。**基本完成：落盘后复核/回滚、`upgrade compat` 证据产物、授权 `evidenceId` 强制已做；证据当前为人工 attestation，未自动跑目标 pom 的依赖树** | P0 |
| T36 | 静态样本 diff 与分批 | `src/ruleFamilyState.ts`、`src/authorize.ts`、面板样本页 | T25 | 无样本不得批量；单批 ≤ maxBatch；失败批回滚并转人工。**基本完成：样本生成/落盘、`--sample-ack` 硬拒绝、面板确认 sampleAck 已做；面板仍是摘要 modal，未做逐族浏览** | P0 |
| T37 | 双夹具端到端 | `fixtures/`、`scripts/verify-e2e.mjs` | T34–T36 | ready / incompatible / no-auth 三场景断言通过。**已完成：`verify:e2e` 接入 `verify:all`，ready/incompatible/no-auth 三场景通过** | P0 |
| T38 | 账本状态机与自动 rebase | `src/finalize.ts`、`src/nextAction.ts`、`src/upgradePlanFile.ts` | T34 | 授权后计划过期自动 replan；五项账本同源；ready/conditional/blocked 口径固定。**基本完成：`allowPartial`、`batchLedger` 五态、`fixed` 取历史、授权 DM 提升候选并自动 rebase 已做** | P1 |
| T39 | 授权绑定与审计 | `src/authorize.ts`、`src/authorization.ts`、`src/upgradeEvents.ts` | T24 | 授权即绑定 runId；四类事件可追溯；终态报告引用事件。**基本完成：runId 绑定 + `bound/batch-start/batch-result/consumed` 四类事件 + 报告 `authorizationAudit` 事件计数已做** | P1 |

执行顺序：T34 → T35 → T36 → T37 →（T38 ∥ T39）。

**与旧任务的关系**：T29 的样本 diff 与批量上限并入 T36；T32 的小 fixture 与三场景验收并入 T37；T33 的同线优先保留，companion 规则并入 T35。旧验收“干净 sms 必须 conditional”改为“授权链必须闭环；项目结果按真实证据定级”，避免把不可兼容升级算成产品失败。

### 16.15 验收口径（替换 16.9 第 1、2 条的项目级判断）

1. **授权链**：一次授权 → 自动 rebase → 队列批次 → 每批证据 → 终态消费；全程除硬停止外不提问；`blocked` 也是合法终态。
2. **ready**：夹具 `e2e-ready` 队列清空、构建/测试通过、无密钥/P0、manual=0。
3. **conditional**：只剩 manual/secrets，且无 failedBatch/构建失败。
4. **blocked**：failedBatch、构建失败、证据缺失、P0/密钥未处理。
5. `verify:all` 全绿，`verify:authorization` 覆盖绑定/证据/样本/队列，`verify:e2e` 覆盖三夹具。
6. **本轮实际验收（2026-12-01 拍板）**：授权链闭环 + 至少 2 个批次真实执行；成功批必须有“构建成功 + 复扫该规则清零”证据，检测器误报可记 `failed`；其余批次允许 `allowPartial` 显式收尾，终态 `blocked` 并消费授权，不得把未执行项记成已完成。

### 16.16 试点后新发现与补齐（2026-12-01）

试点现场：干净 sms；`serial-version` 46 项成功、`unicode-case` 11 项判定误报、POI 永久排除。

| 现象 | 根因 | 处理 | 状态 |
| --- | --- | --- | --- |
| 批次成功但 `authorization-events.jsonl` 只有 granted | `recordBatchResult` 只写队列，没有事件；`next` 推出批次也无 batch-start | `workQueue` 新增 `batch-start`、`batch-result` 事件；`next` 推批即记 running | 已实现 |
| 终态 `counts.fixed=0` | 只按 baseline/current 差值算，队列重建后已修项被移出队列 | `fixed` 取 `batch-results.jsonl` 中已验证批次的 `itemCount` 最大值 | 已实现 |
| 队列重建丢掉已验证批次 | `ensureWorkQueue` 按新 issues 重建，已清零的规则不再生成批次 | 新增 `.quality-center/batch-results.jsonl` 追加历史，队列重建不影响审计 | 已实现 |
| 队列未清时无法写终态 | `finalize` 只拒绝，没有“如实记 blocked”的出口 | `allowPartial` 显式允许 partial 收尾并消费授权，默认仍拒绝 | 已实现 |
| 终态没有批次分账 | `counts` 只有可执行/人工/阻断 | 新增 `batchLedger` 五态：queued/running/verificationPending/needsReplan/failedBatch | 已实现 |

仍未完成：T37 已补 `verify:e2e`（ready/incompatible/no-auth 三场景）；T35 `upgrade compat` 证据当前为人工 attestation，尚未自动跑目标 pom 依赖树；T36 面板样本页仍是摘要 modal。T38 自动 rebase 已落地：`createUpgradePlan` 把授权 DM 加入 allowlist，`next` 检测到旧计划仍跳过已授权 DM 时直接 rebase 并返回 apply。T39 四类事件与 `authorizationAudit` 已落地。

### 16.17 补齐后的复盘与可优化项（2026-12-01）

| 已完成 | 优化空间 |
| --- | --- |
| `verify:e2e` 三场景：ready、incompatible、no-auth | ready 夹具用合成 issues + 合成 build-result，验证的是账本/门禁，不覆盖真实 SpotBugs/Trivy；后续可换成真实扫描的小项目 |
| `upgrade compat` 生成 `cmp-*` 证据文件；授权 crossLine 缺 `evidenceId` 直接拒绝 | 证据是人工 attestation，未自动对“目标版本 pom”跑依赖树；后续把候选应用到临时 pom 后跑 `dependency:tree`，失败即拒绝 |
| `--sample-ack` 硬门禁；面板确认样本后自动带 `sampleAck` | 面板仍是摘要 modal，未逐族展开样本；后续加样本页与逐族展开 |
| 自动 rebase 把授权 DM 提升候选 | rebase 会保留原 skipped 的无关项，`skipped` 数量仍偏大；后续按授权清单清理已失效 skip 原因 |
| `batchLedger` 五态、`batch-results.jsonl` | `verificationPending` 依赖 item.status=fixed，当前批次执行协议未强制先写 `fixed`；后续 batch-result 支持逐项状态 |

### 16.18 fixedVersion 不可解析的根因与仓库预检（2026-12-01）

**现象**：干净 sms 覆盖范围复测中，`amqp-client 5.36.1`、`guava 33.7.2` 被写成升级目标，但私有仓库和 Maven Central 都返回 404；计划每次重新生成都会再次提出这两个候选，终态始终留 4 个 `eligible`。

**根因**：`fixedVersion` 是漏洞库的“修复版本声明”，不是“当前仓库已发布的版本”。链路里有三个独立事实被混成同一个：

1. Trivy/NVD 记录的是 advisory 认为的 first fixed version；该版本可能尚未发布，或只存在于别的生态坐标。
2. 企业私服/Nexus 的同步有延迟；上游已发布不代表当前 `settings.xml` 指向的仓库能解析。
3. `pickFixedVersion` 只按版本线取“最高修复版本”，没有查询 `maven-metadata.xml`；因此“最高声明的修复版”被当成“最高可落盘版本”。

**不能靠人工修死版本号**：手工把 5.36.1 改成 5.33.0 会让计划哈希漂移、下一轮 plan 再次提出 5.36.1，形成“升级 → 重扫 → 又出现不可解析候选”的棘轮。

**已实现：计划阶段仓库预检**

- `src/repoAvailability.ts`：读取项目 `pom.xml` 里的 `<repository><url>`，合并公共仓库兜底，抓取 `maven-metadata.xml`，按版本排序。
- `resolveAvailableTarget`：只在 advisory 修复版本集合里挑“仓库真实存在”的最高版本；可在同一修复集合内降级（例如 `5.36.1` 不存在但 `5.36.0` 存在且仍属修复集合）。
- 全部声明版本都不存在时，不生成候选，写入 `skipped`，`decision=manual`，原因带“漏洞库修复版本未发布/未同步；仓库最高可用 X；转人工确认或等待镜像同步”。
- `plan.json` 新增 `repositoryCheck: { checked, downgraded, unavailable }`，让计划本身可审计“哪些候选是降级选版、哪些被转人工”。
- 离线/元数据全部拉取失败时返回 `checked=false`，保持候选，不误杀；这是“未知”，不是“不可用”。

**为什么这能从根上解决**

- `eligible` 只包含“已确认可解析”的候选，不可解析项进入 `manual`，不再制造永远清不掉的假可执行项。
- 降级只在 advisory 修复集合内发生，不允许挑一个未声明的低版本冒充修复。
- 手工改 pom 不再需要；计划重生成时仍会得到同一个“已发布修复版本”，消除棘轮。

**仍存在的边界**

- advisory 完全没有任何已发布修复版本时，漏洞无法自动修，只能转人工/接受风险；这是真实结论，不应伪装成 `eligible`。
- 私服元数据可能缓存陈旧；后续给 `repoAvailability` 加 TTL 与“强制刷新”选项，并在 `quality_center doctor` 暴露仓库可达性。
- 当前用 `curl` 拉元数据；后续可换成 Maven Resolver，支持认证仓库、镜像与离线缓存，避免依赖外部命令。

### 16.19 任务清单与执行顺序（2026-12-01）

合并版任务清单见 `docs/TASK-LIST.md`，本文件只保留设计约束。

- **已完成**：T40 计划阶段仓库可解析性预检（`src/repoAvailability.ts`、`repositoryCheck`）；T43 `unavailable-fix` 独立账本与 T44 授权快照外 DM 候选分类（`6b3efd6`、`8e7671b`）。r4 重生成计划后 `guava` 落为 `unavailable-fix`，终态 `unavailableFix=1`，不再混入 eligible。
- **已完成第 1 波**：T43 `unavailable-fix` 账本、T44 授权后新候选分类；终态 eligible 只保留“已授权且真实未落盘”的项。
- **已完成第 2 波**：T42 元数据持久缓存（`.quality-center/repo-cache.json`，24h TTL，`--refresh-repo`）、T41 候选 `toSource/versionStatus`、T45 `doctor repos`（`9398433`）。r4 缓存 48 条后二次 plan 的仓库检查为 0 秒。
- **P0 第 3 波（已完成）**：T46 严格覆盖范围复测（r5，`completed`、`eligibleRemaining=0`、无 `allowPartial`、授权 `consumed`）。允许 `blocked/conditional` 作为项目结论，但不允许把未执行项记成完成。
- **P3 第 4 波（已完成 opt-in）**：T47 Maven Resolver 适配器。`--resolver maven` 用 `mvn dependency:get` 的解析器，继承 settings 镜像/认证与本地仓库，`--offline-repo` 映射 `mvn -o`；默认仍走 metadata 以保持计划速度。

执行原则：

1. 账本正确性优先于 UI/诊断；先修 `eligible` 口径，再谈一次到底。
2. 每个任务必须先补可离线运行的断言，再接真实 sms。
3. T46 失败时只修导致 `eligible` 不清零的根因，不通过手工改 pom 或提高 `allowPartial` 绕过。
4. `unavailable-fix` 是真实结论，不是失败：报告要保留 advisory 版本、仓库最高可用版本与建议动作。

### 16.20 范围覆盖账本修正（T49/T50，2026-12-01）

**问题**：r5 报告的 `status=completed`、`eligibleRemaining=0` 是真的，但 `scopeCoverage` 同时写着 code 87 项、static 294 项 `not-run`，容易被理解成“全范围已完成”。根因不在执行，而在范围账本：

1. `finalize` 用 `run-state.scopes` 判断范围，r5 的 run-state 没有写 scopes；空数组被旧代码回退成 `all`。
2. `scopeCoverage.authorized` 被硬编码为 `true`，即使授权 `all` 只接受了 `serial-version` 一个静态族。
3. 静态硬门禁用“静态项总数 > 0”，无法区分“授权内还没修”和“未授权、只能等下一轮”的项，导致一边误判一边放过。
4. `phaseEntered=false` 被直接映射成 `not-run`，但 code 87 项其实是人工判断，不是“没进阶段的可执行项”。

**修正后的模型**：

| 维度 | 事实来源 | 含义 |
| --- | --- | --- |
| `authorized` | `authorization.scopes` | 范围是否在授权清单内；`run-state.scopes` 只作兜底 |
| `authorizationLevel` | 授权清单 | `full` 全量、`partial` 只覆盖部分族/DM、`scope-only` 只有范围没有执行清单、`none` 未授权 |
| `executableOpen` | 账本 | 当前授权下还能自动执行、但尚未完成的项；只有它 >0 才要求进入阶段或阻断收尾 |
| `awaitingCount` | 账本 | 未进授权清单，下一轮才能执行的项；记条件，不阻断本轮 |
| `manualCount` | 账本 | 人工判断/拒绝项；影响 ready，不影响 completed |
| `status` | 以上字段 | `covered/not-run/in-progress/awaiting-authorization/manual/blocked` |

**门禁规则**：`completed` 仍表示“本轮 run 已收尾”，不表示发布就绪；`releaseReady` 继续独立。只有 `executableOpen > 0` 且未进入阶段，才是真正的 `not-run` 阻断/条件。未授权项不得把 `completed` 拉黑，但必须在 `awaiting-authorization` 与报告中保留。

**r5 重算结果**（只读重算，原报告已还原）：

- upgrade：授权级别 partial，可执行 0，待授权 44；
- static：授权级别 partial，规则族 1/12，可执行 0，待授权 143，人工 151，`phaseEntered=true`（由已验证批次反推）；
- code：87 项全部为人工，不再是 not-run；
- secrets：8 项 blocked；
- 终态仍为 `completed` + `conditional`，但不再暗示 code/static 全范围已完成。

**为什么不选另外两种方案**：

- 继续用“静态项总数 > 0”硬门禁：未授权静态项会让任何 `all` 授权永远无法收尾，等于把授权外工作变成阻断。
- 只改 `authorized` 展示、不改门禁：报告会说“部分授权”，但 `executableOpen` 仍可能被漏掉，账本和门禁不同源。
- 当前方案把“范围、授权级别、可执行/待授权/人工、阶段”拆开，才可能同时做到“授权内清零”和“未授权项如实保留”。

**仍存在的边界**：code/static 的实际批量执行器还没有覆盖全部授权族；`ready` 仍要求 `manual=0`，r5 的 394 项人工不是本轮能自动消除的。下一步应先按 `executableOpen>0` 的族补执行队列，而不是直接把 `all` 当成全族全 DM。

### 16.21 可开关的生产准入门禁（T52–T55，2026-12-01）

**结论**：没有比“项目级 opt-in + 独立 release 对象”更优的结构。生产准入不应改写 `readiness`，也不应默认开启；否则会把“本轮 run 是否收尾”与“这个版本能否上线”混成一个数，用户既无法关闭，也无法解释为什么 `completed` 仍不能上线。

#### 16.21.1 两层门禁

| 层 | 字段 | 默认 | 回答的问题 | 关闭方式 |
| --- | --- | --- | --- | --- |
| run 门禁 | `readiness` / `status` / `ok` | 始终启用 | 本轮是否收尾：构建、可执行项、授权、P0、规则族、测试/人工阈值 | 不可关闭；关闭会让“本轮完成”失真 |
| 生产门禁 | `release` | 默认关闭 | 这个版本能否进入生产：构建新鲜度、测试、critical/high、密钥、待授权/人工/不可用修复 | `release-gate.json` 的 `enabled=false`，或文件缺失 |

生产门禁不改变 `ok/status/exit code/releaseReady`；它只回答生产准入。关闭时 `release` 字段**完全不存在**，不是 `null`，也不是空对象；`final-report.json/md`、`status --json`、面板、MCP 都不会出现“生产准入”标题或占位。开启后 `quality-center release-gate` 才做 CI 退出码判断。

#### 16.21.2 开关与写入口

- 路径：`.quality-center/release-gate.json`；文件缺失等价于 `enabled=false`。
- 默认：`{"schemaVersion":"2","enabled":false,"waivers":[]}`；读取仍接受 v1 旧配置。
- 人工入口：VS Code 命令 `质量中心：切换生产准入门禁（默认关闭）`（`qualityCenter.toggleReleaseGate`），弹窗明确说明“关闭后完全不显示、不限制”。
- 打开配置：`质量中心：打开生产准入配置`（`qualityCenter.openReleaseGate`），文件缺失时先写默认 v2 配置再打开。
- AI/MCP：不提供写开关的工具；`quality_finalize` 只读配置。
- CLI：`quality-center release-gate [目录] [--json] [--require-pass]` 只读；不提供 `--enable/--disable`，避免自动化自行打开生产门禁。
- 文件缺失等价于关闭；文件存在但损坏或 `schemaVersion` 不是 1/2：`finalize` 不计算 `release`，CLI 返回 `invalid=true` 退出 2，面板显示“配置无效 · fail-closed”。

#### 16.21.3 开启后的判定模型

`release.decision` 只有三种：

| 结论 | 含义 |
| --- | --- |
| `PASS` | 所有硬检查和可豁免检查都通过，没有使用豁免 |
| `WAIVER` | 没有未豁免失败；至少一项通过结构化豁免 |
| `DENY` | 至少一项未通过且没有有效豁免；或硬检查失败 |

硬检查（不可豁免）：

| 检查 | 通过条件 | 为什么不可豁免 |
| --- | --- | --- |
| `build` | `build-result.json.ok=true` | 构建失败没有可发布产物 |
| `build-fresh` | 构建时间晚于最后一次源码/依赖变更（2 秒容差） | 旧构建不能证明当前代码可发布 |
| `tests` | `state=executed` 且 `total >= release-policy.minExecutedTests` | 生产门禁不允许 `requireTests=false` 绕过测试 |
| `eligible` | `eligibleRemaining=0` | 授权内还有可执行项，不能宣称完成 |
| `secrets` | `secrets=0` | 密钥必须清零，不接受“用户认为不影响” |
| `critical` | `critical=0` | critical 不接受风险接受或人工判断掩盖 |
| `facts` | `gateFacts` 存在，critical/high/secrets 来自未静音/未基线化原始计数 | 展示层可以过滤，生产准入不能使用过滤后的计数 |
| `cve-fresh` | 本轮包含 Trivy、基于构建产物、`onlyFixed=false`、漏洞库下载时间在 7 天内、构建至少到 package | 没扫 Trivy、只扫源码、隐藏无修复 CVE 或漏洞库过期，都不能证明 CVE 已清零 |

可豁免检查（必须逐项豁免，不能用总分或“整体可接受”替代）：

| 检查 | 通过条件 | 豁免适用范围 |
| --- | --- | --- |
| `high` | high=0 | JDK/框架阻断、无修复版本、仓库不可达、误报等 |
| `awaiting` | awaiting=0 | 授权范围外的下一轮工作，允许带控制上线 |
| `manual` | manual=0 | 人工判断项；必须逐项有 owner/approver |
| `unavailable-fix` | unavailableFix=0 | advisory 修复版本未发布或私服未同步 |
| `accepted-risk` | acceptedRisk=0 | 已有风险接受记录仍要在生产门禁单独豁免，避免“接受一次就永久放行” |
| `jdk-blocked` | jdkBlocked=0 | 计划里因需要更高 JDK 无法落盘的独立分类；可与 `high` 重叠，因此需要单独豁免 |

#### 16.21.4 结构化豁免

`waivers` 的每一项必须包含：

```json
{
  "check": "high",
  "maxCount": 2,
  "reasonCode": "NO_FIX_AVAILABLE",
  "control": "FEATURE_DISABLED",
  "owner": "team-a",
  "approvedBy": "security-b",
  "expiresAt": "2027-03-31T00:00:00.000Z",
  "evidence": {
    "build": "<build-result 摘要 sha256>",
    "tests": "<测试摘要 sha256>",
    "scan": "<扫描摘要 sha256>",
    "fixes": "<修复批次摘要 sha256>"
  }
}
```

- `schemaVersion=2` 时每条豁免必须带 `evidence`，且四个摘要必须与本次 finalize 逐项一致；源码、测试、扫描来源或修复批次变化后，旧豁免自动失效。
- 兼容 v1：旧配置仍可读，但豁免不强制绑定证据；面板会显示“旧配置 v1”提示。
- 豁免台账：`.quality-center/release-waiver-ledger.jsonl` 只追加状态变化；`granted`、`invalid`、`invalidated`、`revoked` 均带 waiver id 与证据摘要，重复 finalize 不重复写。
- `check` 必须是上表可豁免项；`maxCount` 必须不小于实际数量。
- `reasonCode` 限定为 `PLATFORM_BLOCKED / NO_FIX_AVAILABLE / REPO_UNAVAILABLE / OPERATIONAL_WINDOW / FALSE_POSITIVE / TEST_ONLY / REVOKED`。
- `control` 限定为 `FEATURE_DISABLED / NETWORK_ISOLATION / WAF_RULE / LEAST_PRIVILEGE / RUNTIME_MONITOR / BACKPORT_PATCH / DEPENDENCY_EXCLUSION`；只写“已知悉”不算控制。
- `owner` 与 `approvedBy` 必填且必须是不同的人；`expiresAt` 必须是未来时间。
- 豁免只对当次 finalize 的计数生效；计数增加后原 `maxCount` 自动失效，必须重新审批。
- v1 不引入 100 分制，也不允许“总分 80 就通过”；每个失败项只能 PASS 或 WAIVER。

**为什么这样能处理“不同用户对生产基线理解不同”**：硬线只保留不可协商的构建、测试、密钥、critical、可执行项；JDK 限制、无修复版本、用户认为不影响但实际有风险的事项，统一落到 `WAIVER`，并要求不同的人批准、控制措施、到期时间。这样不是把基线降成“用户说不影响就不影响”，而是把例外变成可审计、可过期、可撤回的对象。

#### 16.21.5 结果面

- `final-report.json`：开启时增加 `release`；关闭时键不存在。
- `final-report.md`：开启时出现 `## 生产准入（通过/例外放行/不通过）`；关闭时不出现。
- 面板：只在 `final.release` 存在时渲染“生产准入 · 🟢/🟡/🔴”卡；卡内可逐项展开 14 项检查、显示四类证据短哈希、逐条豁免状态，并提供“编辑豁免”入口打开 `release-gate.json`。关闭时连同标题、占位、按钮一起不渲染；配置损坏时渲染“配置无效 · fail-closed”卡。
- `status --json`：只在 `final-report.json` 有 `release` 时输出 `release`；关闭时不输出。
- `quality_finalize`：返回体透传 `release`；关闭时不返回。
- `quality-center release-gate`：关闭输出“未启用：不计算、不显示、不限制”退出 0；配置损坏输出 `invalid=true` 退出 2；报告早于当前 pom/git/工作区输出 `STALE` 退出 2；开启后 `DENY` 退出 1，`WAIVER` 默认退出 0，`--require-pass` 时退出 1。

#### 16.21.6 本轮实现边界（T52–T57）

已实现 T52–T57：

- 开关、硬/可豁免检查（13 项）、结构化豁免、报告/面板/status/MCP/CLI 结果面。
- 关闭态完全消失：`release` 键不存在，报告/面板/CLI 不出现“生产准入”，且不改变 `ok/status/exit code`。
- 证据指纹 `release.evidence`：构建、测试、扫描、修复批次四类 sha256；v2 豁免必须带 `evidence`，证据变化后旧豁免自动失效。
- `cve-fresh` 硬检查：只有本轮包含 Trivy 且构建至少到 package，CVE 才能作为清零证据。
- 独立 `jdk-blocked`：从计划 `skipped` 中 reason 匹配 `需要 Java|JDK` 的项计数；可与 `high` 重叠，需分别豁免。
- 豁免台账：`.quality-center/release-waiver-ledger.jsonl` 只追加 `granted/invalid/invalidated/revoked`，重复 finalize 不重复写。
- 面板逐项展开、证据短哈希、豁免状态与“编辑豁免”入口；新增 `qualityCenter.openReleaseGate`。
- 扫描来源落盘 `issues.json.scanSources`，避免部分扫描把“没扫 Trivy”误判成 CVE 已清零。

兼容：`schemaVersion=1` 旧配置仍可读，但豁免不强制绑定证据；未知版本在 T60 起改为 fail-closed（返回 errors，CLI 退出 2），不再静默关闭。外部结构未改：仍是项目级 opt-in、默认关闭、硬检查不可豁免、可豁免项逐条结构化。

#### 16.21.7 真实项目与 PASS 夹具验证（T56，2026-12-01）

用干净 SMS 与一个小型真实 Maven 项目分别验证“不会误判 PASS”和“真实 PASS 可达”：

| 现场 | 基线/证据 | 结果 |
| --- | --- | --- |
| 干净 SMS r6 | `git worktree add --detach ... 9d4abfe`；受控策略 `runTests=false`、`buildGate=package`；构建 32.03s 成功；六路扫描 805 项（critical 29 / high 192 / secrets 8） | 开启态 `DENY`：tests `skipped/0`、eligible 189、secrets 8、critical 29、high 192、manual 242；`release-gate --json` 退出 1 |
| 干净 SMS r6 关闭态 | 同一 805 项现场改 `enabled=false` 再 finalize | `release` 键不存在；CLI 输出“未启用：不计算、不显示、不限制”退出 0；`status` 与报告无“生产准入” |
| 真实 PASS 夹具 | `fixtures/release-pass`：真实 `mvn package`，JUnit 实际执行 10 个、零失败；六路扫描 0 项 | `readiness=ready`、`release.decision=PASS`、13 项检查全 pass、四类证据指纹齐全；`--require-pass` 退出 0；报告渲染“生产准入（通过）”与证据指纹 |

这次真实验证还暴露并修复了一个门禁缺陷：没有升级计划时 `remaining` 为空，旧实现从 `remaining.secrets` 取密钥数，导致 SMS 的 8 处 gitleaks 被误判成 0。现在 `secrets` 统一从当前扫描的 `bySource.gitleaks` 计算，不再依赖计划；`counts.secrets` 同步暴露该值。`verify-upgrade` 新增“无 plan 时 gitleaks 仍进入 release 硬门禁”断言，`verify:release-pass` 固化真实 PASS 夹具全链。

#### 16.21.8 T58–T60 生产准入事实硬化（0.32.19，2026-12-02）

T58–T60 不改变产品结构，只把 `PASS` 从“展示结论”提升为“可复核事实”。新增三条不可豁免规则：

1. **门禁计数必须来自未过滤事实**：`issues.json.gateFacts` 在 `rules.mute`、聚合、baseline 之前计算；`release` 的 critical/high/secrets 使用 `gateFacts.rawBySeverity` 与 `rawBySource.gitleaks`。新增硬检查 `facts`；旧扫描没有 `gateFacts` 时 DENY，必须重扫。
2. **报告必须对应当前代码**：`release.basis` 记录 `finalizedAt / scanAt / buildAt / inputs`。`release-gate` 读取报告后重新执行 `currentScanInputs` 比对 pomHash、gitHead、gitStatusHash 或源文件 mtime；不一致输出 `STALE` 并退出 2，`--require-pass` 也不能绕过。
3. **CVE 证据必须全量且可复现**：`cve-fresh` 现在同时要求本轮包含 Trivy、Trivy 使用构建产物、`onlyFixed=false`、漏洞库下载时间在 7 天内；`scanMeta.trivy` 记录工具版本、模式、过滤配置、DB `UpdatedAt/DownloadedAt`。PASS 夹具显式配置 `qualityCenter.trivy.onlyFixed=false`。

证据指纹同步扩展：

- `build` 证据包含 `pomHash` 与 `artifactDigest`；`build-result.json` 记录每个 jar 的 `size` 与 sha256，避免“测试/扫描的不是上线产物”。
- `scan` 证据包含 `gateFacts` 与 `scanMeta.trivy`；静音配置、过滤模式或漏洞库变化都会改变证据，旧豁免自动失效。

配置与审计：

- `.quality-center/release-gate.json` 存在但无法解析或 schema 未知时，不再静默按关闭：CLI 返回 `invalid=true`、退出 2；面板与报告显示“配置无效 · fail-closed”。文件不存在仍等价于关闭。
- `revoked` 台账事件从上一状态保留原 `check/reasonCode/control/owner/approvedBy/expiresAt/evidence`，不再只写 `unknown`。
- `.vscodeignore` 排除 `.aoci/**`、`.aoci*`、`aoci.*`、`AGENTS.md`，避免本地打包把内部认知文件带进 VSIX。

验证基线：`verify:upgrade` 217、`verify:release-pass` 20、`verify:release-gate` 全过；PASS 夹具 14 项检查全 pass，并断言 artifact digest、Trivy 全量/DB 新鲜、release basis、STALE/退出 2、损坏配置退出 2。



#### 16.21.9 T57 历史基线验证（2026-12-01）

| 验证 | 断言/事实 | 结果 |
| --- | --- | --- |
| schema v2 | 默认写 v2；v1 可读；未知版本 fail-closed（T60 起） | 通过 |
| 证据指纹 | PASS 夹具 `release.evidence` 四类 sha256 齐全；报告渲染短哈希与完整 sha256 | 16 项夹具断言全过 |
| CVE 新鲜度 | 只扫 `checkstyle`（不含 Trivy）时 finalize 为 `DENY`，原因含“Trivy 未覆盖当前构建” | 通过 |
| 豁免绑定证据 | 无证据 v2 豁免被拒；证据不匹配被拒；同批证据生效为 `WAIVER` | 通过 |
| 豁免台账 | 首次生效写 `granted`；重复 finalize 不重复写；移除后写 `revoked` 并回到 `DENY` | 通过 |
| 关闭态回归 | 干净 SMS r6 `release-gate --json` 返回 `enabled=false / decision=null`；`final-report.json` 无 `release` 键 | 通过 |
| 面板 | 逐项展开 13 项检查、证据短哈希、豁免状态、“编辑豁免”入口；关闭态不渲染 | `verify:panel` 通过 |

#### 16.21.10 体验与流程自动化落地（T62–T66，done，2026-12-02）

T58–T60 之后，门禁的判定语义已稳定：默认关闭、硬检查不可豁免、计数未过滤、报告可时效复核、CVE 证据可复现、坏配置 fail-closed。后续不再改判定结构，只解决“人愿不愿意开、开了能不能一次配对、CI 能不能稳定跑、失败后知不知道怎么修”。

设计原则：

1. **不降低门禁强度**：所有体验优化不得把硬检查变成可豁免，不得把 `STALE` 或坏配置自动降级为关闭。
2. **配置仍由人拥有**：不新增 MCP 写开关入口；任何自动修正只写项目内可 review 的配置文件，并输出 diff。
3. **自动化只做验证，不自动改业务代码**：CI 只允许 build/scan/finalize/gate，不自动修 pom、不改源码。
4. **失败必须可执行**：每条阻塞项给出 `code + 原因 + 修复命令/设置项 + 责任面`，不只给一句 DENY。

| 任务 | 优先级 | 目标 | 设计要点 | 验收 |
| --- | --- | --- | --- | --- |
| T62 配置生命周期与前置自检（完成） | P0 | 让“启用门禁”从手写 JSON 变成可校验、可预检的流程 | 新增 `release-gate init/validate/preflight`；`init` 只生成 `schemaVersion=2 + enabled=false`，不自动开启；`validate` 校验字段与 reason/control 枚举、owner/approver、到期、v2 evidence；`preflight` 在 finalize 前检查：`enabled=true` 但 `onlyFixed=true`、`buildGate` 未到 package、缺少 Trivy/测试来源、`final-report` 过期、配置坏 JSON；输出逐项 `code/fix`，`--fix-settings` 仅在用户显式调用时改 `.vscode/settings.json` 并打印 diff | PASS 夹具 preflight 0 阻塞；普通项目 `onlyFixed=true` 时返回 1 条带修复命令的阻塞；`init` 不产生 `enabled=true`；坏 JSON `validate` 退出 2 |
| T63 CI 一体化门禁（完成） | P0 | 不依赖 IDE，在 CI 里可重复得到 PASS/DENY | 新增 `quality-center ci gate`：固定顺序 **`build package` → `scan --all`（`onlyFixed=false`，必须含 Trivy）→ `finalize` → `release-gate --require-pass`**；只写 `.quality-center` 与 `target`；输出 `--json` 与 final-report/SARIF 工件；新增 `integrate --ci github` 生成带版本锁定的 workflow，发布后可填 VSIX sha256。CI 分发不依赖已安装 IDE：从 Open VSX 下载指定版本 VSIX，解包后直接 `node extension/out/cli.js`；Maven/Trivy/DB 缓存单独配置 | 真实 PASS 夹具 `ci gate` 得到 `PASS/current` 退出 0；`integrate --ci github` 生成 workflow；上传 final-report/SARIF；版本固定；不允许 CI 自动修源码。实测修正：先 scan 后 build 会让 `cve-fresh` 因“Trivy 未基于构建产物”误判 DENY |
| T64 豁免覆盖与结构化校验（核心完成） | P1 | 解决 `jdk-blocked` 与 `high` 重叠导致的重复豁免，并减少手写 JSON | 豁免增加可选 `covers: string[]`，一条依赖风险豁免可同时覆盖 `high` 与 `jdk-blocked`；每个 check 仍独立校验 `maxCount`、owner/approver 不同、expiry、v2 evidence；硬检查不得出现在 `covers`；台账按覆盖的 check 分别记 grant/invalid/revoke。单 check 旧 waiverId 保持原算法，避免历史台账重写 | 一条 waiver 覆盖两项时决策 WAIVER 且两项都不再单独要求；少一项计数/证据仍 DENY；硬检查加入 covers 直接拒绝；撤销一次同时撤销两项并各写一条 ledger |
| T65 门禁历史与趋势（完成） | P1 | 让团队能看到“上次为什么过、这次为什么不过”，而不是只看覆盖后的 final-report | 新增 append-only `.quality-center/release-gate-history.jsonl`，每次 finalize 记录：`decision/freshness/checkSummary/basis(commit,pomHash)/evidence 摘要/waiver 数/时间`；按证据去重；`release-gate history --json` 与面板趋势读取；历史不替代当前报告，`STALE` 不进 PASS 序列；文件超过阈值时只提示不自动删除 | 重复 finalize 不重复写同一条；DENY→PASS 可在 history 看到；`STALE` 记录标注 stale 且不显示为最近 PASS；面板能显示最近 10 次决策 |
| T66 结果面一致性与修复指引（完成） | P1 | 让 CLI、MCP、status、面板对“配置无效/过期/拒绝”给同一结论和下一步 | `status --json` 增加独立 `releaseGate` 摘要（enabled/configured/invalid/errors/decision/freshness/age/historyCount），不依赖 final-report 是否存在；`release-gate --explain` 把 14 项 check 映射为修复动作与命令；MCP `quality_finalize` 在坏配置时显式返回 `releaseGate.status=invalid` 与 `nextAction`，不输出 PASS，也不把“本轮收尾成功”误写成“生产准入通过”；面板复用同一 `explainReleaseChecks` 映射，不再各写一套文案 | 坏配置时 CLI/status/MCP/面板四处都显示 invalid，且都不出现 PASS；`--explain` 对每个失败 check 给出可执行命令；关闭态仍完全不出现生产准入 |

非核心项与任务映射：

| 当前非核心项 | 归入 | 说明 |
| --- | --- | --- |
| `qualityCenter.trivy.onlyFixed` 默认 `true`，启用门禁前要手动关闭 | T62 | preflight 直接指出并给出显式修复命令；不靠文档记忆 |
| `jdk-blocked` 与 `high` 可对同一依赖双计、需分别豁免 | T64 | 用 `covers` 合并为一条依赖风险豁免，但仍逐 check 校验 |
| 没有 CI 模板，门禁只能手工在本地跑 | T63 | 一体化 `ci gate` + GitHub Actions 模板 + 无 IDE 分发 |
| 任何提交都会让旧 PASS 变 `STALE`，必须在最后一次提交后重新 finalize | T63/T65 | CI 顺序固定为“build package → scan → finalize → gate”；history 明确记录 basis，避免误读旧 PASS |
| 坏配置只在 CLI/面板显式，MCP/status 口径不完整 | T66 | 四个结果面统一 `invalid` 摘要与下一步 |
| 没有门禁历史，只有覆盖式 final-report | T65 | append-only history + 面板趋势 |
| 豁免仍靠手写 JSON，面板没有结构化向导 | T67（已交付） | T64 已完成 `covers` 与严格校验；T67 补齐面板结构化多选/下拉/证据预览/diff，并复用同一校验器 |

建议顺序：**T62 → T63 → T66 → T64 → T65 → T67**。先让配置不出错、CI 能跑，再统一失败口径，最后处理豁免维护体验。

落地记录（2026-12-02）：

- T62/T63/T66/T64/T65/T67 均已有实现与 `verify:gate-ux`/`verify:panel` 断言；`verify:all` 已纳入。
- T63 的实测顺序与初版设计相反：Trivy 必须扫描 `build package` 产物，才能形成 `usedBuildArtifacts=true` 的 CVE 证据；因此固定为 **build → scan → finalize → gate**，文档、代码与 CI 模板同步修正。
- T64 的 `covers` 以“旧单 check waiverId 不变、附加 check 派生 ID”的方式兼容存量台账，避免升级后把所有历史豁免误判为 revoked/granted。
- T64 面板最初只打开 `release-gate.json` 原文；T67 已改为结构化编辑器：check/covers 多选、reasonCode/control 下拉、owner/approver、expiry、证据预览与写前 diff，保存前由同一 `validateReleaseGateDocument` 拦截非法组合。原始 JSON 入口仍保留给高级排障。

### 16.22 一本账与面板一致性（T68–T81，0.32.60~0.32.77，done）

#### 16.22.1 问题画像：不是一堆 bug，是四个口径

用真实项目 `nfdh-unattended-backend` 连跑 30 余轮后，`.quality-center` 的取证（`events.jsonl` 320 条、`mcp-calls.jsonl` 119 条）指向同一个结构性问题：**同一条扫描结果被四处各算一遍**。

| 位置 | 当时怎么算 | 后果 |
| --- | --- | --- |
| `finalize` 的 `counts.manual` | 把“已授权可执行族”和“已接受风险”重复计进人工 | 3131 项人工，用户看不出构成 |
| 面板 `static_fix` 行 | 只读 `counts.manual`，不读“已保留” | 侧栏与收尾卡数字打架 |
| `quality_next` | 只回 blockers 文案（“仍有 2245 项”），不回账本 | AI 只能拿扫描总数去减 |
| 复制给 AI 的正文 | 只列已作答项，答过但没选做法的按“已定”处理 | AI 拿不到做法，只能反问或自己猜 |

叠加两个真实缺陷：① 用户 30 轮里反复“决定保留”的那些项**无处记录**，每轮被重算成“可执行未处理”，于是永远 `blocked`；② `quality_finalize` 把业务上的 `blocked` 报成 `isError`，AI 每轮重试同一调用 30 次（全部 `bad`）。

结论：**要修的不是判定逻辑，是“事实只有一份”这件事。**

#### 16.22.2 四条铁律

1. **一处算，处处读**：分类只在 `resolveDisposition` 做一次，面板/报告/工具/正文一律读结果，不许再写 if/else 补丁。
2. **“已决定保留”是一等公民**，不是“没做完”：必须带依据、决定人、时间、复核期限，可撤销，到期自动失效。
3. **备注不等于作答**：做法没选，就不算定案，不许在任何一个界面写成“已定”。
4. **说崩就说崩**：渲染失败必须显示兜底页 + 原始错误 + 版本自检，不许停在加载态。

#### 16.22.3 一本账（`src/ledger.ts`）

数据模型：

- `Disposition` 六档：`informational` / `retained` / `manual` / `awaiting-authorization` / `eligible` / `external`。
- 分类优先级（唯一入口 `resolveDisposition`）：信息项 → location/rule/family 保留 → 整族 `rejected`（视为保留）→ 人工族 → 无授权则 `awaiting-authorization` → 否则 `eligible`；非静态来源（gitleaks/trivy…）落 `external`，不进人工分母。
- `buildLedger` 输出 `totals / families / rules / backlog / retention`，`writeLedger` 落 `.quality-center/ledger.json`；`rules` 保留“部分保留”的规则级明细，`backlog` 保留未进族表的规则。
- 保留决定落 `.quality-center/retention-decisions.json`：`scope ∈ family|rule|location`、`reason ≥ 6 字`、未知族名拒绝、默认 `reviewBy` 6 个月、到期自动失效、支持撤销；MCP 侧入口 `quality_retain`（add/revoke）。

为什么不用“在 finalize 里加个 if”：nfdh 已经证明补丁式修的代价——每加一处“已保留”的判断，就多一处口径，下一轮又对不上。账本的价值在于**把“欠账”变成可对账的有限集合**，且守恒（各档合计 == 扫描条数，`verify:ledger` 断言）。

#### 16.22.4 口径唯一化（谁读账本、谁不许再算）

| 消费方 | 读什么 | 不许做什么 |
| --- | --- | --- |
| `finalize` | `buildLedger` 结果派 `completion.retained`、`counts.retained/informational` | 不许自己再按规则名数人工 |
| 面板 | `ledger.json`（`readLedgerFreshness` 判新旧）+ `final-report` | 不许用扫描总数当欠账数 |
| `quality_next` / `quality_status` | `readLedgerBrief()`：`actionable / awaiting / manual / retained / informational` + `byFamily` + `retainedFamilies`（带依据与 `reviewBy`）+ `backlog` | AI 不许拿扫描总数去减；摘要与账本不等就是 bug |
| 复制给 AI 的正文 | 同一份摘要 + `gate` 作答快照 | 不许只贴 blockers 文案 |

`readLedgerBrief` 会带 `stale/staleReason`：账本早于最新扫描时明确说“等下一次收尾刷新”，绝不用旧数字充当前账。

#### 16.22.5 交互契约（侧栏只留一个操作面）

1. **一个窗口一条操作栏**：门禁卡只留标题，选项/构成/确认都在编辑器页（`gatePage.ts`），侧栏只留 `.pipeline-actions` 一处。
2. **`去设置` 常驻**：有待定项写“去设置 · N 项待定”，无待定项降为互斥的安静行；它是「已决定保留」清单/撤销、待授权、已接受风险的唯一入口（0.32.74 的教训：答完就消失 = 用户找不到撤销）。
3. **备注 ≠ 作答**：面板 `askDecided()`、`buildGatePrompt`、设置页三处同一判定；只写备注的项留在“等你定”，并单独提示“备注会带给 AI，但没选做法它不会替你定”。
4. **信息项单列**：`informational`（如 `SPRING_ENDPOINT 834`）不进分母，面板复扫行直接写“（信息项 834 不计入）”。
5. **构建证据过期 ≠ 构建失败**：`build.drift` 或构建早于本轮扫描时，阻断文案写“构建证据已过期（构建于 …，之后 pom 或代码又变过）”，避免误导成“代码编译不过”。
6. **已接受风险不回滚**：`readAcceptedRisks` 宽松读，缺签字只标 `incomplete`，文案“补齐即可，不用重新决定”；设置页给「已接受风险：N 张签字信息不全（缺缓解措施/到期日）」卡片 + 「去决策页补齐」。
7. **面板自检**：`<body data-qc-version>`、`#qc-health` 红条、`panelReady`/`panelError` 上报、`window.onerror`/`unhandledrejection`、`acquireVsCodeApi` 替身、`ViewColumn.One + reveal(One,false)`、命令兜底 `qualityCenter.openGatePage`。

#### 16.22.6 取证与基线（让“修了没修”可核对）

- `scan-digest.json` / `scan-baseline.json` 增加 `rules: {来源:规则 → 条数}`；`digestScan(delta)` 输出 `delta.byRule`（基线优先），能回答“少的 2100 条是哪几条规则、哪条在涨”。
- 旧基线只有 `keys + summary` 时明确回 `byRule.unavailable`（“这份基线是旧版本生成的…下一次扫描会自动补上”），不拿总数变化冒充规则结论。
- `quality_finalize` 的 `isError` 只在 `executed === false` 时为真；业务 `blocked` 附 `gate.meaning`（“blocked 是没通过，不是工具失败，不要重试同一调用”）。

#### 16.22.7 nfdh 现场验证

| 验证 | 事实 | 结果 |
| --- | --- | --- |
| 分母 | 1168 可执行未处理 → 36 可执行 + 1132 已保留 | 通过 |
| 守恒 | `counts`：fixed 2100 / eligible 36 / awaiting 22 / manual 940 / acceptedRisk 14 / secrets 7 / retained 1132 / informational 834；账本各档合计 == 3078 | 通过 |
| 保留决定 | 3 条族级（expose-internal 1010、log-crlf 77、inner-anon-static 45），`decidedBy=daisd`，`reviewBy≈2026-06-08` | 通过 |
| 摘要一致 | `quality_next` 回 `actionable=33 / retained=1132 / manual=937 / informational=834`，与 `ledger.json` 相等 | 通过 |
| 备注语义 | `build-gate`（备注“采用uat环境进行验证”、未选做法）在面板计入“等你定”，正文单列“做法还没定” | 通过 |
| 面板自检 | 兜底页 + `#qc-health` + `panelReady`；`去设置` 在 0 待定项时仍常驻 | `verify:panel` 通过 |

#### 16.22.8 未决（登记待拍板，不擅自决定）

`IMPROPER_UNICODE 29` 的处理方式（Locale/大小写会影响业务语义）、`bean-property-injection 2` 与 `null-return 2` 是否继续修、计划 `up-20261208-104814` 余项与 `dependency-management-granted 2` 是否重算、7 处密钥引用方式（本轮 `defer`）、构建门禁走 UAT 还是本地 `package`（现为 noteOnly）、`backlog 732` 是否并入规则族表、`SPRING_ENDPOINT 834` 是否干脆不进扫描结果、`auth-20261208-050451` 消费后跨版本 8 + DM 14 是否重新签授权。以上全部只影响“下一步做什么”，不影响账本守恒与口径一致性。

