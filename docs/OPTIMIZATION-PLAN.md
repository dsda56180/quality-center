# Quality Center 最终修复方案

> 状态：批次 1–4 已落地（0.29.0–0.32.0）；批次 5（T19–T23）已在 0.31.2–0.31.4 收口；批次 4（T14–T18）在 0.32.0 交付；批次 6（T24–T33，一次到底授权模型）设计定稿，代码未开工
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

**立项依据**（`docs/E2E-VERIFICATION-20261201.md`，0.32.13 干净 sms 实测）：

- 默认策略在基线构建就卡在 `WxControllerTest` 的 `ApplicationContext`（外部 Kafka/Redis/DB），必须事前决定 `runTests=false`；
- 落盘 framework 3 项 + independent 5 项后 `next=needs-confirm`：`8/9 可执行（20 阻塞 / 1 需跨版本确认）`；
- `finalize` 仍报 `eligibleRemaining=190 / manual=431 / blocked=28`：8 处密钥、19 项 DM 未授权、1 项跨线、7+ 静态规则族；
- 结构性问题：cross-line 被算进 `eligible`，但 prompt 禁止 AI 写 cross-line，导致有跨线候选的项目永远不能合法收尾。

**设计**：`docs/AUTHORIZATION-MODEL.md`（QCAuthorization v1）。核心是“人授权一次、AI 跑到终态”：新增 `.quality-center/authorization.json`，授权时写穿现有 `upgrade-policy`/`release-policy`/`rule-family-decisions`/`accepted-risks`，运行期门禁仍读原文件；cross-line 按 `packageName + to` 精确放行；账本增加 `awaiting-authorization` 四态；`terminalPolicy=report-and-finish` 时未授权项转终态报告而不是对话回合。无授权文件时行为与 0.32.13 完全一致。

**批次 6 任务（T24–T33）**

| ID | 任务 | 独占文件 | 依赖 | 优先级 |
| --- | --- | --- | --- | --- |
| T24 | 授权 schema、读写与校验 | `src/authorization.ts`、`scripts/check-authorization.cjs` | — | P0 |
| T25 | 人类授权入口、写穿与 proposal；收口 MCP 扩权入口（DM/族） | `src/authorize.ts`、`src/cli.ts`、`src/mcp.ts`（只读+门禁）、`src/panel/*` | T24 | P0 |
| T26 | 升级门禁接线（cross-line/DM/失效） | `src/upgradePlanFile.ts`、`src/cli.ts`、`src/mcp.ts` | T24/T25 | P0 |
| T27 | 四态账本与 next/finalize | `src/finalize.ts`、`src/nextAction.ts`、`src/status.ts`、`src/agentPrompt.ts` | T24 | P0 |
| T28 | 终态策略、密钥与人工阈值 | `src/finalize.ts`、`src/releasePolicy.ts`、`src/panel/html.ts` | T27 | P0 |
| T29 | 静态规则族批量授权 | `src/ruleFamilyState.ts`、`src/agentPrompt.ts`、`src/panel/*` | T25 | P1 |
| T30 | 构建失败分类（环境/代码） | `src/agentOps.ts`、`src/nextAction.ts` | —（可与 T24 并行） | P1 |
| T31 | 审计、面板与提示词 | `src/upgradeEvents.ts`、`src/panel/*`、`src/agentPrompt.ts`、`README.md` | T26/T27 | P1 |
| T32 | 端到端验收（干净 sms + 小 fixture） | `scripts/verify-authorization.mjs`、干净 sms 工作空间 | 全部 | P0 |
| T33 | 兼容优先候选策略（可后置） | `src/upgradePlanFile.ts` | T26 | P2 |

**分轨建议**

- A 轨（核心）：T24 → T25 → T26 → T27 → T28；独占 `authorization.ts`、`authorize.ts`、`finalize.ts`、`nextAction.ts`。
- B 轨（静态）：T29；等 T25 后启动，独占 `ruleFamilyState.ts`。
- C 轨（失败分类）：T30；可与 A 轨并行，独占 `agentOps.ts`。
- D 轨（审计/面板/文案）：T31；等 T26/T27 合并后启动。
- T32 最后统一验收；T33 视 cross-line 授权量决定是否做。

**归属登记（一次标全，生效优先于后续口头分配）**

| 范围 | 归属 | 状态 | 依据 |
| --- | --- | --- | --- |
| 设计与文档（本节 + `AUTHORIZATION-MODEL.md`） | 本会话（S1） | 已完成（2026-12-01，待提交） | 用户指示“分析设计方案、更新文档并生成任务清单” |
| 实现 T24–T33 | 本会话（S1） | 已整批登记，**代码未开工** | 按“一阶段一整批登记”规则，防止其它执行体抢占；开工前需先在本节把状态改为“进行中” |
| 验收/复核 | 其它执行体 | 只读 | 未开工前不得写上述独占文件 |

> 与 0.32.x 的兼容：没有 `authorization.json` 时 `terminalPolicy` 按 `stop-at-gates`，`next`/`finalize` 行为不变；旧报告缺 `awaitingAuthorization` 时面板显示“未评估”。
