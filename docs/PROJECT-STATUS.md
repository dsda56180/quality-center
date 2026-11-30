# Quality Center 项目现状归档

> 快照日期：2026-11-30
> 插件版本：0.28.21
> 主分支提交：`401480a`（`main` 已推送 GitHub）
> 用途：本文件是“系统当前状况”的唯一归档入口。后续每次优化、发版、验证结论变化，都在文末“变更记录”追加条目，不覆盖历史快照。

## 1. 结论摘要

- 插件已经具备“计划 → 执行 → 构建 → 收尾 → 报告”的主流程，并在 0.28.14–0.28.21 补上了策略选择、上一轮复盘、carryover、静态阶段硬门禁。
- 但仍有三个结构性缺口：**没有完成契约**（AI 不知道何时可以真正停）、**没有风险披露门禁**（高风险改动只给一句备注）、**没有发布就绪度**（用户只看到“还剩多少条”，不知道能不能上线）。
- 真实项目验证结果：三轮扫描 543 → 506 → 495，净减少仅 48；单 run 约 2 小时 52 分，生成 6 个计划、3 次回滚、62 次工具调用（10 次失败）、18 次构建。
- 当前真实项目存在一个未提交的 Redis 序列化器切换，属于 P0 高风险改动；现有报告仍标“构建成功”，没有风险登记，不能作为上线依据。

## 2. 插件侧现状

| 项目 | 当前值 | 证据 |
| --- | --- | --- |
| 版本 | `0.28.21` | `package.json` |
| 主分支 | `main` | `git branch --show-current` |
| 最新提交 | `401480a fix(finalize): 授权含静态缺陷时必须进入 static_fix 才允许收尾` | `git log -1` |
| 远端 | `https://github.com/dsda56180/quality-center.git` | `git remote -v` |
| 验证 | `npm run verify:all` 通过，136 项 | 0.28.21 收尾记录 |
| 本机安装 | `dsda56180.quality-center-0.28.21` | Trae 扩展目录 |
| 发版产物 | `quality-center-0.28.21.vsix` | 仓库根目录 |

### 2.1 已完成的流程能力

| 版本 | 能力 |
| --- | --- |
| 0.28.14 | 收尾后自动打开 final-report；结果卡固定 AI 主操作 |
| 0.28.15 | 上一轮 stale 结果不再渲染待授权/跨版本 |
| 0.28.16 | AI 范围增加策略选择：仅可逆 / 语义确认 / 跨版本 |
| 0.28.17 | AI 范围操作压成一行；历史摘要改为「查看报告」 |
| 0.28.18 | 下一轮先复盘上一轮遗留；去掉末尾多余复验命令 |
| 0.28.19 | `quality_finalize` 支持 `carryover`，登记失败/隔离/未完成/人工项 |
| 0.28.20 | 复盘问题未回答时只读不落盘，等用户明确选择后再执行 |
| 0.28.21 | 静态阶段硬门禁：授权含静态缺陷且未进入 `quality_phase(static_fix)` 时拒绝收尾 |

## 3. 真实验证项目快照

验证项目：`D:\Idea_workspace\nfdh-sms-backend-qcverify-20261125-v3`  
数据来源：`.quality-center/issues.json`、`mcp-calls.jsonl`、`events.jsonl`、`plan.json`、`src/test`、Maven 实测。

### 3.1 问题总量

| 来源 | 当前数量 | 说明 |
| --- | ---: | --- |
| Trivy | 110 | 6 critical / 31 high |
| SpotBugs | 338 | 2 critical / 37 high / 211 medium / 88 low |
| qcsec | 20 | 配置安全 |
| astgrep | 19 | 源码语义 |
| gitleaks | 8 | 集中在 5 个文件 |
| **合计** | **495** | 与 `final-report.md` 一致 |

SpotBugs 结构：

- Top10 规则共 278 条，占 338 的 82%。
- `SPRING_ENDPOINT` 77 条，分布在 16 个 Controller，是端点识别标记，不是具体缺陷；排除后有效静态积压 261 条。
- Top10 之外还有 60 条、31 条规则。

### 3.2 修复效率

| 指标 | 数据 |
| --- | --- |
| 三轮扫描 | 543 → 506 → 495 |
| 净减少 | 48 |
| 同期新增 | 46 |
| 单 run 时间 | 06:52–09:44，约 2h52m |
| 单 run 计划 | 6 个 |
| 回滚 | 3 次 |
| 工具调用 | 62 次，其中 10 次失败 |
| 构建 | 18 次 package |
| 单次 package | 约 108 秒，18 次约 32 分钟 |
| 单次 compile | 31.8 秒，约为 package 的 1/3.4 |

### 3.3 计划与策略边界

- 当前计划：`up-20261127-174138`，22 个候选，17 个 skipped，计划落盘 0/22。
- skipped 构成：16 个 JDK8 不兼容、1 个 fastjson 策略拒绝。
- 旧计划：`up-20261127-153359`，37 个候选、21 个 cross-line、2 个 skipped（`lz4-java 1.8.1→1.10.1`、`fastjson 1.2.60→1.2.83` 均为 policy-denied）。
- 结论：22 个计划项不等于 22 个可修项；真正可执行的只剩 5 个。继续用 22 当分母，会让用户误以为还有很多事可做。

### 3.4 构建与测试

- 当前工作区 `mvn -B -q -DskipTests compile` 通过，耗时约 31.8 秒。
- `final-report.md` 记录：构建成功，测试执行 3 个用例，失败 0，错误 0，跳过 0，package 108.29 秒。
- 测试规模：`src/test` 仅 2 个文件（`RedissionTest.java`、`StandardApplicationTest.java`）。
- 主代码规模：234 个 `.java` 文件、约 18092 行。
- 结论：3 个用例无法覆盖 Redis 序列化、告警读写、大屏推送等关键路径；测试覆盖不足必须限制“可上线”等级。

## 4. 当前核心缺口

### 4.1 完成契约缺失

- 收尾报告仍以“下一步”结束，用户必须再发起一轮。
- `final-report` 没有区分“可修但没修”“策略阻塞”“需人工”“已接受风险”，只给总量。
- AI 没有明确终止条件：可执行项为 0 时仍可能继续生成计划或等待用户指令。

### 4.2 风险披露缺失（以 Redis 序列化器为例）

实际变更不是 Jedis 切换 Jackson，而是：

- 删除 `FastJson2JsonRedisSerializer`；
- `RedisConfig` 改为 `GenericJackson2JsonRedisSerializer`；
- 多处 `JSON.toJSONString` 改为 `JsonUtils.toJson`；
- 旧序列化器使用 `WriteClassName` + `@type`，新序列化器使用 `@class`。

用项目实际依赖（Spring Data Redis 2.7.18）实测：

| 输入 | 实测结果 |
| --- | --- |
| 旧 raw JSON `{"dsn":"x","id":1}` | `SerializationException: missing type id property '@class'` |
| 旧 raw string `sess-123` | `JsonParseException: Unrecognized token 'sess'` |
| 新 quoted JSON `"{\"dsn\":\"x\"}"` | 正常反序列化为 `String` |

影响面：

- `AlarmRedisConstant` 被引用 32 个 key 常量；
- `redisTemplate.opsFor...` 调用 116 处；
- AI 输出只点名 2 个 key：`LIST_MONITORING_REDIS`、`ALARM_SCEEN_SESSION_HASH`；
- `CacheUpdateRunner` 启动时只清 `sms:monitoring:list*` 并重灌，AI 让用户清的正是这个会自愈的 key；
- 其余约 30 个 key 未处理。

高风险读路径：

- `GAS_ALARM_SCREEN`：按 `Map<String,String>` 接收，旧值会抛反序列化异常。
- `GAS_ALARM_LOG`：`String.valueOf(redisVal)` 后 `JsonUtils.parse`，旧值失败；清空后可能走“首次报警”分支，给持续中的告警重复入库。
- `GAS_ALARM_LOG_PENDING`：待确认告警队列，清空会丢待入库记录。
- `GAS_ALARM_SCREEN_PENDING`：3 秒内恢复不推大屏的抑制状态，清空会失效或丢待确认项。
- `ALARM_SCEEN_SESSION_HASH`：旧 session 值无法反序列化，推送循环可能中断。
- `GAS_REDIS_PUSHED_RECORD`：推送去重记录，清空可能重复发微信。

现有披露只有一行“上线前需清空 Redis 缓存……”，没有 key 清单、失败表现、业务影响、迁移方案、回滚边界、执行顺序、验证清单和签字记录。`final-report.json` 也没有 `risks` / `acceptedRisks` 字段，`carryover` 为空。

### 4.3 发布就绪度缺失

- 没有“可上线 / 有条件可上线 / 不可上线”的判定。
- 495 条问题被当成一个平面数字，用户无法判断哪些是阻断项、哪些是积压项。
- 当前若引入百分制，会把 338 条静态积压与 6 个 critical CVE、未接受的 P0 风险平均掉，反而误导放行。

### 4.4 静态噪声与规则族问题

- `SPRING_ENDPOINT` 77 条是端点标记，不应计入“待修复缺陷”分母。
- Top10 规则 278 条，适合按规则族批量处理，而不是逐条确认。
- 逐条确认会把一次修复拆成几十轮，直接导致当前 2h52m、6 个计划、3 次回滚的 churn。

### 4.5 构建与计划稳定性问题

- 一个 run 内 18 次 package，约 32 分钟；compile 只需 31.8 秒。
- 6 个计划、3 次回滚说明计划没有冻结，失败后重开计划而不是只回滚当前组。
- 下一轮没有复用 runId/基线，导致“修一处、扫一遍、再生成计划”的循环。

## 5. 真实项目未提交改动

当前验证项目工作区存在未提交修改，`git status` 显示包括：

- `pom.xml`
- `RedisConfig.java`
- `CacheUpdateRunner.java`
- `MonitoringServiceImpl.java`
- `AlarmScreenServiceImpl.java`
- `FastJson2JsonRedisSerializer.java`（deleted）
- 另有 MyBatis、Kafka、Excel、实体类等约 52 个文件变更

其中 Redis 序列化器切换未提交、未验收，不能作为“已完成修复”上线。

## 6. 未决事项

1. 风险披露做成插件强制门禁，还是只在 AI 输出层加强提示。
2. 规则分类是否先跑影子模式，再决定哪些规则族可自动批量处理。
3. Redis 序列化器切换选择哪条路径：暂不切换 / 停机全量清缓存 / 双读兼容。
4. `accepted-risks.json` 的字段、到期机制和审批人如何落地。
5. 发布就绪度是否采用 P0/P1/P2 + 三级状态，而不是百分制。

### 6.1 本轮实现后的状态（2026-11-30，0.30.1）

上述 1、3、4、5 已落地：`quality_finalize` 现在强制 `eligibleRemaining=0`、P0 风险接受门禁、`accepted-risks.json` 审计文件和三级 `readiness`；`final-report` 已包含五类计数、规则族、风险卡和发布就绪度，不再以“下一步”结尾。批次 2/3 也已落地：静态规则族影子分类、族级确认、构建检查点、活动计划续跑复用 runId/基线、测试覆盖门禁、风险到期降级。Redis 序列化器风险卡已归档，但验证项目中的改动仍未提交，状态仍为 **P0 / pending**，不能当作“已修复”。

## 7. 归档规则

- 本文件只记录“已经发生的事实、验证数据、当前缺口、未决项”，不写未实现的承诺。
- 每次优化完成后追加“变更记录”：日期、版本/提交、改了什么、验证结果、对现状的影响。
- 不覆盖旧快照；需要修正历史结论时，新增“更正”条目并说明原因。
- 方案、任务清单、决策记录统一放在 `docs/OPTIMIZATION-PLAN.md`；两份文件通过日期和版本号互相引用。

## 8. 变更记录

| 日期 | 版本/提交 | 变更 | 验证 |
| --- | --- | --- | --- |
| 2026-11-30 | `0.28.21` / `401480a` | 建立现状归档；纳入 Redis 序列化器 P0 风险、真实项目数据、完成契约/风险披露/就绪度三个缺口 | 本文件基于当次代码与真实验证数据整理 |
| 2026-11-30 | `0.29.0` / `0afbe3d` | 实现 T01/T02/T03/T05：完成契约、P0 风险卡与接受门禁、五类计数/三级就绪度、SPRING_ENDPOINT 降噪；归档 Redis 风险卡模板与 R-REDIS-SERIALIZER-01 | `npm run verify:all` 141 通过；Redis 验证项目仍 P0 pending、未提交 |
| 2026-11-30 | `0.30.0` / `457805f` | 实现 T06–T12：规则族影子分类、族级确认、构建检查点、续跑复用、测试门禁、就绪度面板、风险到期降级 | `npm run verify:all` 142 通过；Redis 验证项目仍未提交 |
| 2026-11-30 | `0.30.1` / `8f1a494` | 补 T08 上限：`packageBuilds` 计数，活动计划达到 4 次 package 后改 compile，收尾最多第 5 次 | `npm run verify:all` 142 通过；新增触顶断言 |
