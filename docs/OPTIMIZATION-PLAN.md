# Quality Center 最终修复方案

> 状态：已纳入，待实施
> 适用范围：插件修复主流程、风险披露、发布就绪度、静态缺陷治理
> 基准版本：0.28.21 / `401480a`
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

- Redis 序列化器切换在完成 5.4 前，状态必须是 `P0 / pending`，不能标记“已修复”。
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

## 11. 变更记录

| 日期 | 版本/提交 | 变更 | 验证 |
| --- | --- | --- | --- |
| 2026-11-30 | 基准 `0.28.21` / `401480a` | 建立最终方案：完成契约、风险门禁、三级就绪度、Redis P0 处置、静态族治理、T01–T13 任务清单 | 方案基于当次代码、真实项目数据与序列化探针结果 |
| 2026-11-30 | `0.29.0` / `0afbe3d` | 落地批次 1：T01 完成契约、T02 P0 风险卡/接受门禁、T03 报告重写、T05 informational；T04 风险卡归档但仍 pending | `npm run verify:all` 141 通过；P0 未接受/已接受/eligible>0/endpoint 均有断言 |
| 2026-11-30 | `0.30.0` / `457805f` | 落地批次 2/3：T06 规则族影子分类、T07 族级确认、T08 构建检查点、T09 续跑复用、T10 测试门禁、T11 面板、T12 风险到期 | `npm run verify:all` 142 通过；新增规则族/构建检查点/续跑/过期断言 |
| 2026-11-30 | `0.30.1` / `8f1a494` | 补 T08 硬上限：`RunState.packageBuilds` 计数，达到 4 次后活动计划改 compile，收尾最多第 5 次 package | `npm run verify:all` 142 通过；新增 packageBuilds 触顶断言 |
