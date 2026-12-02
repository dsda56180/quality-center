# Quality Center 项目现状归档

> 快照日期：2026-12-02
> 插件版本：0.32.23
> 主分支代码基线：`0.32.23` / `56acdf9`（0.32.22、0.32.21 已发布）
> 用途：本文件是“系统当前状况”的唯一归档入口；**唯一设计方案文档是 `docs/OPTIMIZATION-PLAN.md`**（本文件只记录现状，不复述设计）；**合并任务清单是 `docs/TASK-LIST.md`**。后续每次优化、发版、验证结论变化，都在文末“变更记录”追加条目，不覆盖历史快照。

## 1. 结论摘要

- **0.32.13 历史快照**：批次 4（T14–T18）与面板系列（0.32.1–0.32.13）已落地，`npm run verify:all` **186 通过 0 失败**；Trae CN 已安装 0.32.13；当时 Open VSX 仍是 0.28.21、无 `v0.32.x` Release，分发未闭环。
- **授权批次（2026-12-01）**：T24–T28、T30、T31、T25 面板入口、T33 断言已落地并推送；`verify:authorization` 覆盖 schema/指纹/一授权一 run/写穿/非 TTY 拒绝/环境分类/同线优先。干净 sms 已跑通“一次授权 → 清单内自动落盘 → 终态报告并消费授权”；终态 `blocked`（跨线 companion 不兼容 + 静态项未修）。T29 的“样本 diff”前置已并入 T36；T32 小 fixture 与干净 sms 验收已由 T37 三场景与 T46 r5 严格复测覆盖，T32 关闭。
- **覆盖范围复测（2026-12-01）**：在全新 sms r4 上授权 framework+independent+19 DM+serial，实际完成 23 个依赖候选与 46 个静态项，`fixed=69`、`package` 构建通过；但终态仍有 4 个 `eligible`，没有达到一次到底。根因已定位为 `fixedVersion` ≠ 仓库已发布版本，T40 仓库预检已落地（`amqp 5.36.1` 降级到存在的 `5.36.0`，`guava 33.7.2` 转 manual）；严格复测 T46 仍为 blocked。
- **T43/T44 账本收口（2026-12-01）**：仓库预检不可用项标记 `decision=unavailable-fix`，终态新增 `counts.unavailableFix` 与 `remaining.unavailableFix`，只进人工账本、不进 `eligible`；计划中授权快照外的间接依赖候选按 `plan-dependency-management` 计入 `awaiting-authorization`。r4 最新计划重跑 `finalize` 后 old 4 → 3 个 eligible，剩余 3 个是授权内但未落盘的 `amqp-client` / `commons-lang3` / `ognl`，属于真实未完成任务。
- **T41/T42/T45 可重复性收口（2026-12-01）**：`plan.json` 候选新增 `toSource`（advisory/repo-lower/preserved）与 `versionStatus`（published/unverified），CLI/面板同步展示；仓库元数据写入 `.quality-center/repo-cache.json`（24h TTL，`--refresh-repo` 强制刷新），404 缓存空结果、超时/403 短 TTL 记 unknown，不误杀候选；新增 `doctor repos [--json]`，输出仓库状态、缓存新鲜度与 `unavailable-fix` 清单，异常退出 1。
- **T46 一次到底达成（2026-12-01，r5）**：全新 worktree `nfdh-sms-backend-e2e-20261201-r5`（基线 `9d4abfe`），宽授权 `auth-e2e-r3-1796107667280`；落盘 23 个依赖候选 + 46 个 `serialVersionUID`，CLI `package` 构建成功；`strict finalize` 不传 `allowPartial`，终态 `completed`、`eligibleRemaining=0`、授权 `consumed`，批次五态全 0；`awaiting=187`、`manual=394`、`unavailableFix=2` 全部有独立归属。
- **T47 Maven Resolver（opt-in，2026-12-01）**：`--resolver maven` 用 `mvn dependency:get` 自身解析器核对 advisory 版本，继承 `~/.m2/settings.xml` 的镜像/认证/本地仓库，`--offline-repo` 映射 `mvn -o`；结果写 `.quality-center/maven-resolve-cache.json`。默认仍走 metadata 以保持速度。
- **T49/T50 范围覆盖修正（2026-12-01）**：`scopeCoverage` 改以 `authorization.scopes` 为准，新增 `authorizationLevel/executableOpen/awaitingCount/manualCount`；未授权静态族从 `not-run` 改为 `awaiting-authorization`，code 87 项改记 `manual`，不再把 `run-state.scopes` 为空回退成 `all` 并硬编码 `authorized=true`。r5 只读重算：static 规则族 `1/12`、可执行 0、待授权 143、人工 151；终态仍 `completed` + `conditional`，明确 `completed` 只代表本轮收尾。授权摘要同步展示静态族/DM/跨线覆盖。
- **v0.32.18 GitHub Release（2026-12-02）**：`v0.32.18` 标签指向 `358ec33`，GitHub Release 已发布，`Publish Extension` 工作流成功；Release 资产 `quality-center-0.32.18.vsix` 为 16,940,973 bytes、sha256 `7ca2d262702025b9f8c3d589f791c2937e4157e87d37afe15b115440cd136474`；Open VSX `dsda56180.quality-center` latest 已更新到 0.32.18。
- **v0.32.16 GitHub Release（2026-12-01）**：`v0.32.16` 标签指向 `84313a0`，GitHub Release 已发布；`Publish Extension` 工作流成功并把最终 VSIX 附加为 `quality-center-0.32.16.vsix`（16,925,113 bytes、sha256 `161c98ef…`）。此前本地/GitHub 只到 `v0.28.21`，本轮把 0.29–0.32 的分发缺口补齐。
- **T52–T55 可开关生产门禁（2026-12-01）**：新增项目级 `.quality-center/release-gate.json`，默认关闭；关闭时 `finalize` 不计算、不追加 blockers/conditions，`release` 字段完全不存在，报告/面板/status/MCP 均不出现“生产准入”。开启后独立计算 `PASS/WAIVER/DENY`：构建、构建新鲜度、测试、可执行未完成、密钥、critical 为硬检查；high/awaiting/manual/unavailable-fix/accepted-risk 可逐项豁免，豁免必须有 reason/control/owner/不同 approver/到期时间。`release-gate` CLI 只读，DENY 退出 1，`--require-pass` 时 WAIVER 退出 1；开关只能由人工面板命令或配置文件切换，AI/MCP 无写入口。
- **T58–T60 门禁事实硬化（2026-12-02）**：新增 `gateFacts`，在静音/聚合/baseline 之前计算 critical/high/secrets，硬检查从 13 项增至 14 项（`facts`）；`release.basis` 绑定扫描输入，CLI 在 pom/git/源码变化后返回 `STALE` 退出 2。`cve-fresh` 加严为构建产物 + `onlyFixed=false` + 漏洞库 7 天内；`build-result.json` 记录 jar sha256 与 `artifactDigest`；损坏配置改为 fail-closed（CLI 退出 2、面板/报告显式提示）；`revoked` 台账保留原豁免元数据；`.vscodeignore` 排除 AOCI/AGENTS。验证：`verify:upgrade` 217、`verify:release-pass` 20、`verify:release-gate` 全过。
- **T57 证据与审计闭环（2026-12-01）**：生产门禁升到 `schemaVersion=2`，`release.evidence` 绑定构建/测试/扫描/修复四类 sha256，证据变化后旧豁免自动失效；新增 `cve-fresh` 硬检查（只有本轮含 Trivy 且构建至少到 package 才承认 CVE 清零）和独立 `jdk-blocked` 可豁免项，共 13 项检查。豁免状态变化写入 `.quality-center/release-waiver-ledger.jsonl`（granted/invalid/invalidated/revoked），重复 finalize 不重复写；`issues.json` 落盘 `scanSources`，避免部分扫描误判。面板卡可逐项展开、显示证据短哈希与豁免状态，新增“编辑豁免”入口和 `qualityCenter.openReleaseGate` 命令。关闭态仍完全不渲染。验证：`verify:upgrade` 215 通过、`verify:release-pass` 16 通过、`verify:release-gate` 全过。
- **T56 真实验证与密钥口径修复（2026-12-01）**：干净 SMS r6（`9d4abfe` detached worktree）构建 32.03 秒成功，六路扫描 805 项（critical 29 / high 192 / secrets 8）；开启生产门禁后 `DENY`，关闭后 `release` 键不存在、CLI 不计算，证明真实问题项目不会被误判 PASS。新增 `fixtures/release-pass` 真实 Maven 夹具：`mvn package` 实际执行 10 个 JUnit、零失败，六路扫描 0 项，输出 `PASS`。同时修复“无 plan 时 `remaining.secrets` 为空、8 处 gitleaks 被误判为 0”的门禁缺陷，`secrets` 改从当前 `bySource.gitleaks` 计算；新增 `verify:release-pass` 与无 plan 密钥断言。
- **一次到底未达成（历史现场）**：干净 sms 实测落盘 8/9 后停在 cross-line，`finalize` 仍 190 可执行 / 431 人工 / 8 密钥；设计已定稿为“一次性授权清单”，见 `docs/OPTIMIZATION-PLAN.md` 第 16 节。
- 插件已经具备“计划 → 执行 → 构建 → 收尾 → 报告”的主流程，并在 0.28.14–0.28.21 补上了策略选择、上一轮复盘、carryover、静态阶段硬门禁。
- 0.29.0 之前存在三个结构性缺口：**没有完成契约**（AI 不知道何时可以真正停）、**没有风险披露门禁**（高风险改动只给一句备注）、**没有发布就绪度**（用户只看到“还剩多少条”，不知道能不能上线）。
- 真实项目验证结果：三轮扫描 543 → 506 → 495，净减少仅 48；单 run 约 2 小时 52 分，生成 6 个计划、3 次回滚、62 次工具调用（10 次失败）、18 次构建。
- 当前真实项目存在一个未提交的 Redis 序列化器切换；用户已选择方案 A（暂不切换），该改动不采纳、不上线，风险按 accepted 记录到 2027-02-28，不能作为上线依据。
- 0.29.0–0.31.1 已关闭上述三个缺口（完成契约、P0 风险门禁、三级就绪度），并落地规则族/构建检查点/续跑/测试与风险到期；0.31.0 把计划过期与扫描过期拆开；0.31.1 再把规则族决定、可执行项账本、授权范围覆盖与发布策略落盘。
- 0.31.2–0.31.4 把批次 5 收口：T19 运行续跑守门（未 finalize 不显示完成、空闲复用 runId/基线）、T20 发布策略全字段生效、T21 账本/计数/范围覆盖同源、T22 规则族未知 ID 拒绝落盘、T23 全量扫描的 compile/Trivy 新鲜度标记。
- 0.32.0 把批次 4 收口：计划 `counts {total,eligible,blocked}` 与进度分母同源、`stale/drift` 差异摘要、`upgrade plan --rebase`、`active/superseded` 计划生命周期、扫描复用原因可见。
- **T62–T66 体验与流程自动化（2026-12-02）**：新增 `release-gate init/validate/preflight`、`ci gate`、豁免 `covers`、门禁历史与结果面统一。CI 顺序实测修正为 **build package → scan（onlyFixed=false）→ finalize → gate**；PASS 夹具 `ci gate` 退出 0、`preflight` 0 阻塞。`verify:all` 全绿（`verify:upgrade` 217、`verify:release-pass` 20、`verify:gate-ux` 新增断言）。T64 的 `covers` 与严格校验已完成；T67 已交付面板结构化豁免编辑器（check/covers 多选、枚举下拉、owner/approver、到期、证据预览、写前 diff）。
- **T67 面板结构化豁免（0.32.21，2026-12-02）**：面板不再默认打开 JSON，新增结构化表单与写前 diff；服务端复用 `validateReleaseGateDocument`，非法 covers、硬检查、owner/approver 同人、过期、缺 evidence 均在保存前拦截。`ci gate` 改为强制 package 且忽略本地计划漂移，`buildGate=compile` 的 PASS 夹具实测仍为 `PASS/current` 退出 0；`integrate --ci github --vsix-sha256` 可锁定发布 VSIX 哈希；门禁历史 `historyCount` 改为全量并给出 500 条阈值提示。
- **证据闭环（T58–T60 已完成）**：`gateFacts` 使用未静音/未基线化原始计数；`release.basis` 与 `release-gate` 时效复核阻止旧 PASS；CVE 证据绑定构建产物、全量 Trivy 与 7 天内漏洞库；构建产物记录 jar sha256；损坏配置 fail-closed。生产准入结构层已收口；T62–T67 的体验、CI、覆盖、历史、结果面与结构化编辑已全部交付。

## 2. 插件侧现状

| 项目 | 当前值 | 证据 |
| --- | --- | --- |
| 版本 | `0.32.22` | `package.json` |
| 主分支 | `main` | `git branch --show-current` |
| 代码最新提交 | `a35be3a`（0.32.22；0.32.21 为 `7156828`） | `git log` |
| 远端 | `https://github.com/dsda56180/quality-center.git` | `git remote -v` |
| 验证 | `npm run verify:all` 全绿；`verify:upgrade` 217、`verify:release-pass` 20、`verify:gate-ux` 全过；`buildGate=compile` 夹具 `ci gate` 仍 `PASS/current` | 2026-12-02 收尾记录 |
| 本机安装 | 待复核（上一轮记录为 `0.31.1`） | 安装日志 |
| 发版产物 | 0.32.22 已发布，VSIX 16,921,282 bytes / sha256 `b5f5a149…25f9`；0.32.21 为 16,920,932 bytes / `2d82fd3c…bc71` | GitHub Releases / Open VSX |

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
| 0.29.0 | 完成契约（`eligibleRemaining=0`）、P0 风险卡与接受门禁、三级就绪度、`SPRING_ENDPOINT` 降噪 |
| 0.30.0 | 规则族影子分类、族级确认、构建检查点、续跑复用 runId/基线、测试覆盖门禁、风险到期降级 |
| 0.30.1 | `packageBuilds` 硬上限：活动计划满 4 次 package 后改 compile，收尾最多第 5 次 |
| 0.31.0 | 计划 `stale`/`drift` 分层；扫描结果记录 `inputs`，启动只在输入变化时重扫 |

### 2.2 0.31.0 的状态模型（计划与扫描）

| 概念 | 判定 | 行为 |
| --- | --- | --- |
| `pending` | 当前 pom == `plan.pomHash` | 可 apply |
| `partial` | 当前 pom == 某一步 `hashAfter` | 可继续下一组 |
| `applied` | 当前 pom == `pomHashAfter` 且落盘记录齐全 | 计划完成 |
| `stale` | 当前 pom ≠ 基线，且计划**0 落盘** | 只给警告「计划已过期」；唯一动作是重新生成计划（`upgrade plan --replace`） |
| `drift` | 当前 pom ≠ 基线，且**已有落盘** | 阻塞 apply 与构建：再写会覆盖手工改动 |
| `inputs` | `pomHash + gitHead + gitStatusHash`（`git status` 排除 `.quality-center`） | 打开项目时输入未变即复用上次扫描结果，变了才重扫并写原因 |
| `run open` | `run-state.json` 无 `closedAt` 且 `status != done` | `status`/`next`/面板都标“本轮未收尾”；空闲 ≥ 30 分钟给出继续入口；`done`/`clean` 降级为 `unfinished` |
| `run closed` | 有 `closedAt` 或 `status == done` | 不再复用；下一次扫描/修复开新 run 并重新固定基线 |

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

### 3.3 计划与策略边界（2026-11-30 复核）

- 最新计划：`up-20261127-174138`，22 个候选、17 个 skipped、落盘 0，目录下无 `steps.json`；skipped 构成 16 个 JDK8 不兼容 + 1 个 fastjson 策略拒绝。
- 计划基线 `pomHash = sha256:19bc9a19…`，`pomHashAfter = sha256:7e7d7ebd…`；当前 `pom.xml = sha256:5905faa0…`，最后写入 2026-11-30 11:13:11。
- 实际差异：`git diff --stat -- pom.xml` 为 **+226 / −15 行**（Boot 2.4.2→2.7.18、批量版本 pin、新增 `dependencyManagement`）；工作区共 59 个文件未提交。
- 0.31.0 判定：**`stale`（计划过期）**，因为 0 项落盘；面板只提示“重新生成计划”，不再红色阻塞，也不需要回滚。
- 目录堆积（0.32.0 前的迁移前快照）：`upgrade/` 下 17 个计划（12 pending、3 partial、2 reverted），`index.json` 旧版没有 `active` 字段。0.32.0 起索引写 `active/superseded`，面板只铺开活动 + 最近 2 个；旧计划文件、log、revert 仍保留。
- 结论（0.32.0 真实复扫后）：22 个候选是 `eligible`，17 个 skipped 是 `blocked`，另有 5 个 cross-line 需跨版本确认；显示 **`0/22 可执行（17 阻塞 · 5 需确认）`**，不是旧文档的 `0/5`。真实 `index.json` 已收敛为 17 个计划、active 仅 `up-20261127-174138`、superseded 14。

### 3.4 构建与测试

- 当前工作区 `mvn -B -q -DskipTests compile` 通过，耗时约 31.8 秒。
- `final-report.md` 记录：构建成功，测试执行 3 个用例，失败 0，错误 0，跳过 0，package 108.29 秒。
- 测试规模：`src/test` 仅 2 个文件（`RedissionTest.java`、`StandardApplicationTest.java`）。
- 主代码规模：234 个 `.java` 文件、约 18092 行。
- 结论：3 个用例无法覆盖 Redis 序列化、告警读写、大屏推送等关键路径；测试覆盖不足必须限制“可上线”等级。

### 3.5 扫描与结果复用

- 现有 `issues.json` 生成于 `2026-11-30T03:14:05Z`（本地 11:14:05），495 条：trivy 110、spotbugs 338、qcsec 20、astgrep 19、gitleaks 8。
- 该文件**没有 `inputs` 字段**（0.31.0 之前写入），按新规则属于“旧结果”：升级到 0.31.0 后首次打开会补扫一次并写入指纹，之后输入未变才复用。
- 指纹口径：`pomHash + gitHead + gitStatusHash`，其中 `git status` 排除 `.quality-center`，避免扫描自己写台账被误判成输入变化。

## 4. 当前核心缺口

> 4.1–4.5 是 0.28.21 快照的缺口，已在 0.29.0–0.30.1 落地关闭，保留以便追溯；当前仍未解决的只有 4.6“可读性”缺口。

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

### 4.6 计划与扫描的“可读性”缺口（0.31.0 后仍存在）

- 计划目录没有归属：17 个计划、`index.json` 无 `active` 字段，人和 agent 都得靠文件名猜哪份算数。
- 进度分母失真：22 候选里 17 个 skipped，面板仍按 22 计算，实际可执行 5 个。
- 不一致只有哈希：`19bc9a… ≠ 5905fa…` 无法回答“该保留还是回滚”，实际差异是 226 行 pom 改动。
- 复用不可见：启动跳过扫描只写日志；面板既不显示“结果复用于何时”，也不显示“为什么重扫”。
- 计划过期后只能重规划：旧计划的 22 项意图会被丢弃，没有 rebase 通道。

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
3. Redis 序列化器切换选择哪条路径：暂不切换 / 停机全量清缓存 / 双读兼容——已由 6.7 选择“暂不切换”（方案 A），2027-02-28 前复评 B/C。
4. `accepted-risks.json` 的字段、到期机制和审批人如何落地。
5. 发布就绪度是否采用 P0/P1/P2 + 三级状态，而不是百分制。
6. 旧计划只标 `superseded` 并折叠，还是按时间线自动归档（不删除、保留 steps/events）。
7. `upgrade plan --rebase` 的语义边界：保留哪些意图、跨线候选如何处理、rebase 后 `planId` 是否沿用。
8. 非 git 仓库的扫描复用兜底：`pomHash + 源文件最大 mtime` 是否足够，是否需要把 git 之外的构建产物也排除。

### 6.1 本轮实现后的状态（2026-11-30，0.30.1）

上述 1、3、4、5 已落地：`quality_finalize` 现在强制 `eligibleRemaining=0`、P0 风险接受门禁、`accepted-risks.json` 审计文件和三级 `readiness`；`final-report` 已包含五类计数、规则族、风险卡和发布就绪度，不再以“下一步”结尾。批次 2/3 也已落地：静态规则族影子分类、族级确认、构建检查点、活动计划续跑复用 runId/基线、测试覆盖门禁、风险到期降级。Redis 序列化器风险卡已归档，但验证项目中的改动仍未提交；本节为历史结论，T04 已在 2026-11-30 按用户选择 A 转为 accepted（见 6.7），但不能当作“已修复”。

### 6.2 0.31.0 之后的状态

- 计划与扫描的“过期”判定已拆开：`stale`（0 落盘，只提示重规划）与 `drift`（已有落盘，继续阻塞）；验证项目 `up-20261127-174138` 由“永久红色阻塞”变为 `stale`。
- 启动扫描改为按 `inputs` 复用，输入未变不再全量重扫；旧结果缺 `inputs` 时补扫一次。
- 仍未解决：17 个计划的归属、进度分母、差异呈现、复用可见性、过期后的意图保留（见 4.6，已立项批次 4：T14–T18）。
- 历史记录（已被 6.3 更正）：快照时插件仓库工作区另有**未提交的并行在研改动**（`finalize.ts` 约 286 行变动，含 completion/scopeCoverage；新增 `releasePolicy.ts`、`ruleFamilyState.ts`；另涉及 `agentPrompt.ts`、`ruleFamilies.ts`、`runState.ts`、`check-runstate.cjs` 等，合计约 +490/−21）。这些改动不属于本快照、未提交、未验收，本文件不据此调整结论。

### 6.3 0.31.1 收口（2026-11-30）

- 上述“未提交并行改动”已在 0.31.1 完成并提交 `a4ea3c0`，不再是工作区悬空改动。
- 规则族决定持久化：`quality_rule_family` 写 `.quality-center/rule-family-decisions.json`；未决定族仍计入可执行项，`rejected/manual` 后才转人工，`finalize` 不能绕过。
- 可执行项账本：`completion` 逐项列出计划剩余、规则族、backlog、密钥和策略阻断；`eligibleRemaining = max(AI 声明, 计划剩余, 未决定规则族)`。
- 授权范围覆盖：`scopeCoverage` 区分 `covered/not-run/manual/blocked`；授权 static/code/secrets 但未进阶段的，只作条件项，不冒充完成。
- 发布策略：`.quality-center/release-policy.json` 取代硬编码 10 个用例门槛，`integrate` 会生成默认文件。
- 风险审计：新增 append-only `risk-audit.jsonl`；`status=completed` 只表示本轮收尾，另给 `runClosed/releaseReady`，面板分开显示。
- 构建计数：失败 package 不占成功配额；apply 阶段 compile 后扫 Trivy 会提示可能读旧 jar。
- 验证：`npm run verify:all` 161 通过；`quality-center-0.31.1.vsix` 已打包并安装到 Trae CN，重启/Reload 后生效。
- 仍未关闭：Redis 序列化器 `R-REDIS-SERIALIZER-01` 当时为 P0/pending（已由 6.7 转为 accepted A）；验证项目 52 个文件未提交；批次 4 T14–T18 当时未开始（现已由 §15.2.6 一次性登记）。
- 0.31.1 复查新增缺口：`mustContinue/mustFinalize` 没有消费方，模型仍可绕过 finalize 直接停；`release-policy.json` 的 `requireTests`/`maxManualItems` 只解析未生效；`completion` 人工项与 `counts.manual` 缺对账；`scopeCoverage` 未覆盖 consolidation；`quality_rule_family` 未校验未知 familyId；全量扫描缺少旧 jar 新鲜度提示。
- 任务清单已更新：批次 5（T19–T23）优先，批次 4 顺延；并行按文件所有权分轨，详见 `docs/OPTIMIZATION-PLAN.md` 第 15 节。

### 6.4 0.31.2 状态（T19 运行续跑守门，2026-11-30）

- 事实层面“已处理完”不再等于“本轮已收尾”：`RunState` 新增 `closedAt/closedStatus`，只有 `finishRun` 会写入；`runSnapshot` 暴露 `closed/open/needsContinue/idleMinutes/continueHint`。
- `quality_status` 的 run 段同步这些字段，未收尾且空闲 ≥ 30 分钟时在 `nextStep` 追加“本轮 X 未收尾，继续会复用该 run 与基线”。
- `quality_next` 在 `done`/`clean` 但 run 未收尾时降级为 `unfinished`（动作 `confirm`，理由指向 `quality_finalize`）；`handoff.md` 增加本轮运行行，避免下次开会话把上一轮读成完成。
- 复用窗口改为“未收尾即复用（24h 内，或有活动计划时 12h）”，空闲超过 30 分钟也不再新建 run；收尾后 `ensureRun` 强制开新一轮。
- 面板消息栏新增「本轮未收尾 · 空闲 N 分钟」与「继续本轮」按钮，`continueRun()` 复用 runId 与基线并刷新活动时间；收尾后点击只提示已收尾。
- 顺带修正 `newRunId()` 的秒级+pid 冲突：收尾后立刻继续或并发开轮会撞同一 runId，现加 4 位随机后缀。
- 验证：`verify:runstate` 新增 5 项断言（未收尾、空闲提示、空闲复用、收尾关闭、收尾后新 run）；`verify:all` 在无并行在研改动时全绿。
- 仍未关闭：T04 Redis P0 当时 pending（已由 6.7 转为 accepted A）；T21–T23 与批次 4 当时未开始（T21/T23 见 6.6，批次 4 见 §15.2.6）；T20 已由本会话提交 `cd3c7fd`。

### 6.5 0.31.3 状态（T22 规则族写入校验，2026-11-30）

- `quality_rule_family` 只接受当前 `RULE_FAMILY_TABLE` 中存在的 `familyId`；未知 ID（含 backlog 规则名）返回 `isError` 并附 `validFamilyIds`，不写 `rule-family-decisions.json`。
- 校验逻辑抽到 `applyRuleFamilyDecision()`（`ruleFamilyState.ts`），MCP 与后续 CLI/面板可复用，不再各写一份 if。
- 非法 `status`（非 accepted/rejected/manual）同样拒绝且不覆盖已有决定。
- 验证：`verify:families` 新增 4 类断言；真实 MCP 调用确认未知族不落盘；`verify:all` 164 通过。
- 更正（2026-11-30）：6.5 记录时点之后，T21 已由 `68f6ae2` 完成，T23 已由 `3ea994e` 完成；见 6.6。

### 6.6 0.31.4 状态（T20/T21/T23 收口，2026-11-30）

- T20：`release-policy.json` 的 `requireTests` 与 `maxManualItems` 不再只解析不生效；`requireTests=false` 允许无测试执行，`maxManualItems` 超阈值进入 `conditional`。
- T21：`completion.eligibleRemaining` 改为逐项求和，AI 额外声明项落为 `declared-eligible`；计划分母排除 `plan.blocked`；`counts.manual` 与 `completion.manual` 同源；`scopeCoverage` 增加 `consolidation`，重复依赖建议计入人工项。
- T23：`quality_scan` 用 `scanFreshness()` 判断最近构建 gate；全量扫描（`only` 缺省或空数组）和 `only=['trivy']` 在 `compile` 后都返回 `cveEvidenceValid=false` + `freshnessWarning`，不能作为 CVE 验收证据；非 Trivy、`package`、无构建记录不误报。
- 验证：`verify:freshness` 6 项断言；`verify:upgrade` 164 通过；`npm run verify:all` 全绿。
- 仍未关闭：批次 4 T14–T18 已在 0.32.0 交付（见 6.9），真实项目复扫待做；`finalize` 尚未消费 `cveEvidenceValid`（stale Trivy 仍可能被当作验收证据）。T04 已按用户选择 A 收口，见 6.7，不再列为待决。

### 6.7 T04 收口（Redis 序列化器，用户选 A，2026-11-30）

- 用户选择 **A 暂不切换**：保留 `FastJson2JsonRedisSerializer`，序列化器改动不上线、不混部、不清缓存；CVE 仍计入扫描，不标“已修复”。
- `docs/risk-cards/R-REDIS-SERIALIZER-01.md` 状态改为 `P0 / accepted`，写入 `acceptedBy=daisd`、`acceptedAt=2026-11-30T05:35:00Z`、缓解措施、到期 `2027-02-28`。
- 验证项目 `.quality-center/accepted-risks.json` 写入同一份接受记录（`risks[]` 结构，含 title/change/evidence/impact/failureMode/options/recommended/rollback/verification），供 `quality_finalize` 合并，不再返回 P0 pending 阻塞。
- 到期动作：2027-02-28 前复评 B（停机清缓存）/C（双读兼容）；续期必须重新签字并更新 acceptedAt/expiresAt。
- 验证项目仍有 59 个文件未提交，本记录不改代码、不提交业务改动。

### 6.8 执行体归属与批次 4 统一登记（2026-11-30）

- 外部执行体（仓库登记名「会话 A / MainAgent」）已完成 T19（`8865f4e`）、T22 文档/0.31.3（`4e4d9b5`）、T04 方案 A（`2e33f90`）；`git reflog` 显示均为当前工作副本本地 commit。
- 云主机没有本仓库，`quality-center-wt-upgrade` 干净且停在 `401480a`；因此可确认是另一个执行会话，但无法从仓库证据证明是独立物理机。
- 本会话已按“进入阶段一次标全”的规则，在 `OPTIMIZATION-PLAN.md` §15.2.6 一次性登记批次 4 的 T17 → T15 →（T16 ∥ T18）→ T14 全部五项；不再逐项补登。
- 外部执行体未持有批次 4 的任何文件或分支；若需接手，必须先在该表显式改归属并释放对应文件。

### 6.9 0.31.4 之后的协作与 0.32.0 交付（2026-11-30）

- S2 完成批次 4 全部代码（`upgradePlanFile`/`nextAction`/`status`/`panel`/`model`/`scanInputs`/`cli`/`mcp`/`upgradeEvents`），`npm run verify:all` 全绿（`verify:upgrade` 180 通过、`verify:panel` 全 true），已以 `368f05c` 提交并推送；0.31.4 之后 178 通过的记录是在研快照，不再作为最终结果。
- S1 完成未被占用的文案流（`23f1898`）：`agentPrompt` 新增“本轮未收尾不得重开 run（state=unfinished / needsContinue）”与“quality_rule_family 未知 familyId 按 validFamilyIds 纠正、backlog 不是族”两条规则；README 同步 `quality_next` 的 `unfinished` 与 `quality_rule_family` 的 isError 契约；`verify:prompt` 增加两处断言。
- 归属纪律已固化：一阶段一整批登记；工作区有人在研时后到者只登记验收、不改文件；任务释放必须显式写“已提交并释放”。15.2.7 的改派未在 S2 会话确认，实际交付以 `368f05c` 与 `OPTIMIZATION-PLAN.md` 15.2.6/15.2.8 为准。
- 未关闭：批次 4 的能力已提交，但真实验证项目尚未用 0.32.0 复扫；S1 的独立验收仍可继续，不写补丁。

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
| 2026-11-30 | `0.31.0` / `eef71af` | 计划 `stale`/`drift` 分层；`ScanResult`/`issues.json` 记录 `inputs`，启动只在 pom/HEAD/工作区变化时重扫；CLI/MCP/next/面板同步；批次 4（T14–T18）立项 | `npm run verify:all` 155 通过；验证项目由 drift 阻塞变 stale（基线 `19bc9a…` vs 当前 `5905fa…`） |
| 2026-11-30 | `0.31.1` / `a4ea3c0` | 规则族决定持久化、可执行项账本、授权范围覆盖、项目级发布策略、风险 append-only 审计、`runClosed/releaseReady` 语义拆分、失败 package 不计数 | `npm run verify:all` 161 通过；VSIX 打包并安装到 Trae CN |
| 2026-11-30 | 文档修订（0.31.1 之后） | 任务清单新增批次 5（T19–T23）并把批次 4 顺延；并行分配按文件所有权分轨；6.2 标注为历史记录，补执行闭环与策略字段缺口 | 本轮仅文档更新，无代码改动 |
| 2026-11-30 | `0.31.2` / T19 | run 收尾标记与续跑守门：`closedAt`、`needsContinue`、`unfinished`、面板「继续本轮」；复用不再受 30 分钟窗口限制；修 runId 同秒冲突 | `verify:runstate` 10 项断言通过；其余 8 个检查通过；`verify:upgrade` 163 通过 |
| 2026-11-30 | `0.31.3` / T22 | `quality_rule_family` 写入校验：未知 familyId 返回 `isError` 且不落盘；校验抽成 `applyRuleFamilyDecision()` | `verify:families` 新增断言 PASS；MCP 实测未知族 zero-write；`verify:all` 164 通过 |
| 2026-11-30 | 文档/风险卡（T04，A 方案） | Redis 序列化器 P0 由 pending 转 accepted（暂不切换）：风险卡与验证项目 `accepted-risks.json` 写入签字、缓解、到期 2027-02-28 | 未上线，无运行时验证；`quality_finalize` 可读取接受记录，CVE 仍计分 |
| 2026-11-30 | 文案/提示词（0.31.4 之后） | `agentPrompt` 增加 unfinished/needsContinue 续跑规则与 quality_rule_family 错误口径；README 同步；`verify:prompt` 增断言 | `npm run verify:prompt` 通过；批次 4 在研代码 `verify:all` 178 通过（未提交） |
| 2026-11-30 | `0.31.3` / T20 / `cd3c7fd` | `requireTests=false` 不再强制测试条件；`maxManualItems` 超阈值降为 `conditional` | `verify:upgrade` 新增默认/自定义策略矩阵，163 通过 |
| 2026-11-30 | `0.31.3` / T21 / `68f6ae2` | `completion` 账本逐项求和、`counts` 同源、计划分母排除阻断项、`consolidation` 纳入范围覆盖 | `verify:upgrade` 新增账本/计数/范围对账，164 通过 |
| 2026-11-30 | `0.32.0` / 批次 4 / `368f05c` | T17 计划 `counts` 与进度分母、T15 `stale/drift` 差异摘要、T16 `upgrade plan --rebase` 与 MCP、T14 `active/superseded` 生命周期、T18 扫描复用原因可见 | `verify:upgrade` 180 通过 0 失败；`verify:panel` 全 true；`verify:all` 全绿；真实项目复扫未做 |
| 2026-11-30 | `0.31.4` / T23 / `3ea994e` | 全量扫描也检查 compile 新鲜度；Trivy 结果返回 `cveEvidenceValid=false` 与 `freshnessWarning` | 新增 `verify:freshness` 6 项断言；`verify:all` 全绿 |
| 2026-12-01 | 设计（批次 6，未实现） | 定稿“一次到底授权模型” QCAuthorization v1：`authorization.json`、人类一次性授权、写穿现有策略/族/风险文件、四态账本（eligible/awaiting/manual/blocked）、`terminalPolicy=report-and-finish`；批次 6 任务 T24–T33 立项并整批登记给本会话（代码未开工） | 无代码改动；依据 0.32.13 干净 sms E2E（8/9 落盘后停在 cross-line，finalize 190 可执行/431 人工/8 密钥） |
| 2026-12-01 | 授权批次（T24–T28/T30/T31） | 新增 `src/authorization.ts`（schema/校验/指纹/生命周期）、`src/authorize.ts`（TTY 确认+写穿+风险卡）、跨线/DM/族扩权收口、四态账本（cross-line 不再计入 eligible）、report 终态与授权消费、环境失败“声明+签名”双命中、MCP 只读 `quality_authorization` 与提示词边界 | `npm run verify:all` 186 通过；`verify:authorization` 33 组断言；干净 sms `eligible` 190→189、跨版本 1 项转 `awaiting-authorization` |
| 2026-12-01 | `0.32.16` / T25 面板 / `459cb03` | 面板新增“一次性授权并开始”：生成/复用计划 → 多选族 → 逐包跨线证据 → 选终态策略 → 摘要确认后才写穿；取消不落盘 | `verify:panel` 全 true；`verify:all` 186 通过 |
| 2026-12-01 | `0.32.16` / T32 修复 / `657279d` | 授权首次使用绑定 runId；已授权 DM 计入 eligible 而非 awaiting；next 不再把已授权 cross-line 算 pendingConfirm；补 T33 同线优先断言 | `verify:all` 186 通过；干净 sms 授权 E2E 跑通并终态消费授权（`status=blocked`、`auth=consumed`） |
| 2026-12-01 | `0.32.16` / 复测重修 / `765d73b` | 复测暴露 6 个问题并新增 T34–T39：工作队列/批次执行、跨线 companion+证据门禁、静态样本 diff、双夹具、账本状态机、授权绑定审计；先行实现授权写入即绑定 runId | `verify:authorization` 新增 runId 绑定断言；`verify:all` 186 通过 |
| 2026-12-01 | `0.32.16` / T34 / `061e88f` | 新增 `src/workQueue.ts`：静态族（仅 batch-auto/batch-confirm/group-auto-manual）与已授权 DM 拆批；CLI `queue` / `batch-result`，MCP `quality_work_queue` / `quality_batch_result`；`next` 返回 `execute-batch`；`finalize` 在队列未清空时拒绝；复扫重建按 itemId 保留进度 | 干净 sms 194 项拆 9 批；首批发 verified 后剩余 148；`verify:all` 187 通过 |
| 2026-12-01 | `0.32.16` / T35 / `47a7102` | 新增 `src/compatibility.ts`：poi/jackson/log4j companion；授权跨线落盘后跑 `dependency:tree` 复核实际版本，不等则恢复 pom、不写步骤、返回 `companion-mismatch` | 现场 `poi-ooxml 5.4.0 + poi 3.17` 被拦且 pom 哈希恢复；`verify:all` 187 通过 |
| 2026-12-01 | `0.32.16` / T36 / `c3872f3` | 新增 `src/sampleDiff.ts`：每族最多 3 条真实样本写 `sample-diff/<family>.json`；授权 CLI/面板摘要展示样本，`applyAuthorization` 记录 `sampleDiffAckAt`；执行批次继承 `maxBatch` | `verify:authorization` 新增样本生成/落盘断言；`verify:panel` 全 true；`verify:all` 187 通过 |
| 2026-12-01 | `0.32.16` / T38 部分 / `4f280bb` | `next` 检测“DM 已授权但旧计划仍 skipped”，优先返回 `action=plan` 与 `upgrade plan --rebase --replace`，不再直接进队列或收尾 | 临时现场 19 项 DM 正确转 plan；`verify:all` 187 通过 |
| 2026-12-01 | `0.32.16` / 试点验收 | `finalize` 新增 `allowPartial`：队列未清空默认拒绝，显式开启才允许写 `blocked` 终态并消费授权；干净 sms 实跑 serial-version 46 项成功、unicode-case 11 项判定误报失败，POI 回退 3.17 | serial 批复扫 46→0、构建成功；终态 `blocked`、`runClosed=true`、授权 `consumed`；`verify:all` 187 通过 |
| 2026-12-01 | `0.32.16` / 批次审计补齐 | 新增 `batch-results.jsonl` 持久历史；`next` 推批写 `batch-start`，写回写 `batch-result`，收尾消费写 `consumed`；`counts.fixed` 取历史已验证项；新增 `batchLedger` 五态 | 干净 sms 重算 `fixed=46`、`batchLedger queued=7/failed=1`；`verify:authorization` 新增事件与历史断言通过 |
| 2026-12-01 | `0.32.16` / T38 自动 rebase + T39 bound | `createUpgradePlan` 把授权 DM 加入 allowlist；`next` 对已授权但旧计划跳过的 DM 直接 rebase 并返回 apply；授权写入追加 `bound` 事件，终态报告新增 `authorizationAudit` | 临时现场 9→24 候选，19 个 DM 进入计划；`verify:all` 187 通过 |
| 2026-12-01 | `0.32.16` / T35/T36/T37 | `upgrade compat` 生成 `cmp-*` 证据，授权 cross-line 强制 `evidenceId`；`--sample-ack` 硬拒绝，面板确认样本后自动 ack；新增 `fixtures/e2e-ready` 与 `verify:e2e` 三场景并接入 `verify:all` | `verify:e2e` ready/incompatible/no-auth 通过；`verify:all` 187 + e2e 通过 |
| 2026-12-01 | `0.32.16` / 收口 / `edc41ac` | 批次结果存在未 verified 项时整批降级 `failed`；rebase 清理已成候选的旧 `skipped`；新增干净 sms r2 全链复测 | 干净 sms：805 → 计划 9/20 → 授权 1 族 → 1 批 46 项 → 构建 OK → 复扫 0 → 批量写回 → `blocked`/`consumed`；`fixed=46`、事件 5 条、账本全 0 |
| 2026-12-01 | `0.32.16` / 收口 / `f70c328` | `upgrade compat --check` 用临时 pom 强制目标版本并跑 `dependency:tree`，证据标记 `machine-check`；面板授权样本改为逐族 Markdown 页；修正 compat CLI 根目录/坐标参数位 | 夹具 `poi-ooxml@5.4.0` 机器复核通过并写入 `cmp-df6dba6cae5aaf2c`；`verify:all` 187 + e2e 通过 |
| 2026-12-01 | `0.32.16` / 终态修复 / `87203a8` | 重跑 finalize 保留已消费授权快照；清单外规则族/DM 正确分账 | 旧 `eligible=151` 修正为 `eligible=8 / awaiting=163 / manual=393`；重跑断言通过 |
| 2026-12-01 | `0.32.16` / run 连续性 / `7488aa9` | 授权绑定 run 后 CLI 不再逐命令关 run，直到 finalize 消费授权 | 干净 sms 中 `queue → scan → batch-result` 保持同一 runId |
| 2026-12-01 | `0.32.16` / T40 / `6b3efd6` | `src/repoAvailability.ts` 计划阶段查 maven-metadata；advisory 修复集合内降级；不可用转 manual；plan JSON 记 `repositoryCheck` | `amqp 5.36.1→5.36.0`；`guava 33.7.2` 转 manual；`verify:all` 189 + e2e 通过 |
| 2026-12-01 | 文档 / TASK-LIST | 新建 `docs/TASK-LIST.md`，合并 T24–T40 与 T41–T48；同步设计/现状/E2E 指针 | 四份文档同一任务口径；T46 保持 blocked |
| 2026-12-01 | `0.32.16` / T43+T44 / `8e7671b` | `PlanSkipped.decision` 新增 `unavailable-fix`；`finalize` 新增 `counts.unavailableFix` 与独立完成项；计划中授权快照外 DM 候选计入 awaiting | r4 重生成 `up-20261201-141227` 后 `unavailableFix=1`、eligible 3；`verify:upgrade` 192 通过 |
| 2026-12-01 | `0.32.16` / T41+T42+T45 / `9398433` | 候选 `toSource/versionStatus`；仓库缓存 24h TTL、`--refresh-repo`；`doctor repos` 输出可达性/新鲜度/不可用清单 | r4 缓存 48 条、二次 plan 0 秒；`doctor repos --json` 退出 1；`verify:upgrade` 197 通过 |
| 2026-12-01 | `0.32.16` / T46 / r5 | 干净 sms 宽授权严格复测；23 依赖 + 46 静态；`package` 构建；strict finalize 无 `allowPartial` | `status=completed`、`eligibleRemaining=0`、授权 `consumed`、批次全 0 |
| 2026-12-01 | `0.32.16` / T47 | `mavenResolver.ts`：`mvn dependency:get` 探测版本，继承 settings 镜像/认证，`--offline-repo`；结果缓存 | `--resolver maven` 下无 curl；guava 33.7.2 判 missing、commons-lang3 3.18.0 exists；`verify:upgrade` 198 通过 |
| 2026-12-01 | `0.32.16` / T49+T50 | `scopeCoverage` 以授权为准，新增授权级别与可执行/待授权/人工拆分；授权摘要展示静态族/DM/跨线覆盖 | r5 只读重算 static 1/12、可执行 0、待授权 143、人工 151；`verify:upgrade` 201 通过 |
| 2026-12-01 | `0.32.17` / T52–T56 | 项目级 opt-in 生产门禁 `release-gate.json`，默认关闭；`PASS/WAIVER/DENY`、硬检查与结构化豁免；干净 SMS 开启 DENY/关闭无 release；真实 Maven PASS 夹具；修复无 plan 密钥误判 | `verify:upgrade` 208、`verify:release-pass` 12；关闭态报告/面板/status/CLI 均无生产准入 |
| 2026-12-01 | `0.32.18` / T57 | `schemaVersion=2` + 四类 evidence；13 项检查（cve-fresh、jdk-blocked）；豁免台账；面板逐项/证据短哈希/编辑入口；`scanSources` 落盘 | `verify:upgrade` 215、`verify:release-pass` 16、`verify:release-gate` 全过；关闭态回归通过 |
| 2026-12-02 | `v0.32.18` 发版 / `358ec33` | 打 tag 并创建 GitHub Release；`Publish Extension` 工作流成功，VSIX 附回 Release，Open VSX latest 更新到 0.32.18 | 资产 16,940,973 bytes、sha256 `7ca2d262…`；Release 与 Open VSX 均已核对 |
| 2026-12-02 | `0.32.19` / T58–T60 | `gateFacts` + `facts` 硬检查；`release.basis` + CLI STALE/退出 2；`cve-fresh` 全量产物 + onlyFixed=false + DB 7 天；jar sha256/artifactDigest；配置 fail-closed；台账撤销元数据；打包排除 AOCI | `verify:upgrade` 217、`verify:release-pass` 20、`verify:release-gate` 全过 |
| 2026-12-02 | `v0.32.19` 发版 / `b13087d` | GitHub Release 与 Open VSX 0.32.19 上线；`Publish Extension` 成功 | 资产 16,891,026 bytes、sha256 `8f685328…`；Open VSX timestamp `2026-12-02T02:22:42Z` |
| 2026-12-02 | T62–T66 落地 / `0.32.20` | `release-gate init/validate/preflight`；`ci gate` build→scan→finalize→gate；豁免 `covers`；门禁历史；status/MCP/explain/面板结果面统一 | `verify:all` 全绿；PASS 夹具 `ci gate` 退出 0、preflight 0 阻塞；T64 面板表单转 T67 |
| 2026-12-02 | T67 收口 / `0.32.21` | 结构化豁免编辑器（多选/下拉/证据预览/diff）；`ci gate` 强制 package + ignorePlan；`--vsix-sha256`；history 全量计数与阈值提示；T32 关闭 | `verify:all` 全绿；`buildGate=compile` 夹具 `ci gate=PASS/current` 退出 0；结构化豁免保存/删除/非法同人拦截均通过 |
| 2026-12-02 | T62–T66 规划 | 登记配置生命周期、CI 一体化、豁免 covers、门禁历史、结果面统一 | 设计见 `docs/OPTIMIZATION-PLAN.md` §16.21.10；任务状态 planned |
| 2026-12-02 | `v0.32.22` 发版 / `a35be3a` | 修复 CI 模板缺 gitleaks；真实 GitHub runner 首次暴露 Trivy action 不可解析 | 资产 16,921,282 bytes、sha256 `b5f5a149…`；Open VSX 0.32.22 上线 |
| 2026-12-02 | `0.32.23` / 首次运行修复 | 无本地 DB 时先 `--download-db-only` 预热并刷新证据；CI 模板直接下载 Trivy 0.77.0 二进制；新增 gate-ux 断言 | 真实 `ubuntu-latest` PASS 夹具 run `46827274817` 1m56s 全绿；`verify:all` 217 + 20 通过 |
| 2026-12-02 | `v0.32.23` 发版 / `56acdf9` | GitHub Release 与 Open VSX 0.32.23 上线；发布工作流 run `46828393363` 成功 | 资产 16,922,267 bytes、sha256 `1384b559…`；用发布产物在 hosted runner run `46829559784` 复验 1m31s PASS |

