# 干净工作空间端到端验证（nfdh-sms-backend，2026-12-01）

对象：0.32.13（`669771b`）；工作空间 `D:\Idea_workspace\nfdh-sms-backend-e2e-20261201`（`feat/qc-e2e-20261201`，基线 `9d4abfe`，无任何 `.quality-center` 历史）。

## 实际走到哪

| 阶段 | 结果 |
| --- | --- |
| 基线构建（默认策略） | **失败**：`WxControllerTest.getOpenId` 报 `Failed to load ApplicationContext`（依赖 Kafka/Redis/DB 等外部环境），门禁不放行 |
| 基线构建（`runTests=false`） | 成功，11s，产出 jar |
| 全量扫描 | 805 问题：critical 29 / high 192 / medium 369 / low 215，50s |
| 升级计划 | 9 候选 + 20 跳过；framework 3（Boot 2.4.2→2.7.18、mysql 8.0.18→8.0.28、okhttp 4.1.0→4.9.2），independent 5，cross-line 1（poi-ooxml 3.17→5.4.0）；20 项因 `allowDependencyManagement=false` 跳过 |
| framework 落盘 | 3 处改动；随后构建成功（12.8s） |
| independent 落盘 | 6 处改动；随后构建成功（7.8s） |
| `next` | `needs-confirm`：`已落盘 8/9 可执行（20 阻塞 / 1 需跨版本确认）`，只剩 cross-line |
| 复扫 | 761 问题（比基线少 44） |
| `finalize`（eligibleRemaining=0） | **ok=false**：`仍有 190 个可执行项；仍有 8 处密钥未轮换/清理`；账本 `manual 431 / blocked 28 / eligible 190` |

`finalize` 阻断清单（关键项）：

- 8 处 gitleaks 密钥必须先由人轮换；
- 19 项间接依赖未授权写 `dependencyManagement`，1 项跨大版本未确认；
- 静态规则族仍有 190 项“可执行”，其中 `expose-internal 70`、`serial-version 46`、`bean-property-injection 19`、`log-crlf 17` 等，必须逐族人工确认后才能批量处理；
- 人工判断 431 项，超过发布策略阈值 0，最高只能到 `conditional`；
- 授权范围“代码与编译”仍有 88 项未覆盖。

## 结论

1. 自动链路本身是通的：计划 → 分组落盘 → 每组构建 → 复扫 → 收尾账本，失败会拦、账本不信 AI 口头“修完了”。
2. “一次到底”在干净项目上**仍然不成立**，实际停点有 5 个：
   - 基线测试依赖外部环境（默认策略直接卡死，必须事前决定 `runTests=false`）；
   - cross-line 必须人确认；
   - 密钥必须人轮换；
   - 静态规则族逐族确认（190 项，至少 7 个族）；
   - 间接依赖写 `dependencyManagement` 默认未授权。
3. 若要“一次到底”，最小改动是把这些决策前置成一张启动授权清单（跨版本白名单、密钥轮换确认、dependencyManagement 白名单、规则族批量确认、manual 阈值），再由 autopilot 在清单内一次跑完；否则当前设计只能做到“自动面清零 + 停在人工闸门”。设计已并入唯一基准：`docs/OPTIMIZATION-PLAN.md` 第 16 节（批次 6，T24–T33）。

## 复现命令

```powershell
$w = 'D:\Idea_workspace\nfdh-sms-backend-e2e-20261201'
node out/cli.js build $w            # 默认策略会在 WxControllerTest 处失败
# 写入 .quality-center/upgrade-policy.json: {"runTests":false} 后重跑 build
node out/cli.js scan $w
node out/cli.js upgrade plan $w
node out/cli.js upgrade apply $w --plan <id> --hash <hash> --group framework --write
node out/cli.js build $w
node out/cli.js upgrade apply $w --plan <id> --hash <hash> --group independent --write
node out/cli.js build $w
node out/cli.js next $w --json      # needs-confirm: cross-line
node out/cli.js scan $w
node -e "require('./out/finalize.js').finalizeRun('$w',{eligibleRemaining:0})"
```

## 授权端到端复测（0.32.16，2026-12-01）

对象：`459cb03` + 本次 `657279d`；工作空间 `D:\Idea_workspace\nfdh-sms-backend-e2e-auth-20261201`（`feat/qc-e2e-auth-20261201`，基线 `9d4abfe`）。

| 阶段 | 结果 |
| --- | --- |
| 策略 | `runTests=false`、`buildGate=package`、`allowDependencyManagement=false` |
| 基线扫描 | 805 项（critical 29 / high 192 / medium 369 / low 215） |
| 计划 `up-20261201-101958` | 9 candidates / 20 skipped / 1 cross-line / DM 19 / 11 个规则族 |
| 授权 `auth-e2e-20261201101958` | cross-line `poi-ooxml@5.4.0`、DM 19 包、11 族 accepted、`report-and-finish`、`maxManualItems=500` |
| framework 组 | 3 处落盘，构建成功 12.4s |
| independent 组 | 6 处落盘，构建成功 8.1s |
| cross-line 组 | 1 处落盘（未传 `--allow-cross-line`，由授权清单放行），**构建失败 26.1s** |
| 终态 | `status=blocked`、`runClosed=true`、`auth status=consumed` |

跨线失败链：POI 5.4 不再传递 `checkerframework`，先删未用 import；随后 `ExcelUtil.java:194` 报 `WorkbookFactory` 找不到符号。`dependency:tree` 证实 `poi-ooxml:5.4.0` 生效，但 `poi` 仍被 `commons-component` 锁在 `3.17`，companion 未同步，属真实兼容性缺口。

### 这次暴露并已修的两个问题（`657279d`）

1. **授权未绑定 runId**：`applyUpgradePlan` 只校验清单，没在首次使用时 `bindAuthorizationRun`；已补“有 active 授权时按当前 runId 绑定，冲突则拒绝”。
2. **DM 账本口径错**：授权已写穿的 19 项仍被计入 `awaitingAuthorization`，导致“已授权却仍显示等授权”；现在已授权 DM 计入 `eligible`（需重新生成计划后落盘），未列清单的才计入 awaiting。

修复后复测同一现场：`eligible 194 / awaiting 0 / manual 398 / blocked 0`，授权 `consumed`，readiness 仍 `blocked`（原因只剩“194 项未实际处理 + 构建未通过”）。这说明 awaiting 不再虚假残留，剩余阻断都是真实工作量。

### 结论

- “一次人类授权 → 清单内自动落盘（含 cross-line）→ 无中途提问 → 终态报告并消费授权”这条链已实际跑通。
- 终态是 `blocked`，原因不是授权死锁，而是：跨线 companion 不兼容、175 静态项未实际修、`manual 398` 超阈值。授权只消除“决策停点”，不替代“把活干完”。
- 计划仍是“逐包升级”，未把 companion（如 `poi-ooxml` 必须同步 `poi`）作为同组候选；这是后续兼容性候选策略要补的点。

### 试点执行（2026-12-01，serial-version + unicode-case）

按“授权链闭环 + 小规模真执行”的验收口径，在干净 sms 现场实际跑了两个静态批次，不再只做流程验证：

| 批次 | 结果 | 证据 |
| --- | --- | --- |
| `b-static-serial-version-01`（46 项） | **成功** | 46 个 Serializable 类补 `serialVersionUID=1L`（含 `AsyncTaskConfig.MdcThreadPoolTaskExecutor` 嵌套类）；`mvn -B -DskipTests package` BUILD SUCCESS；复扫 `SE_NO_SERIALVERSIONID` 46 → 0 |
| `b-static-unicode-case-01`（11 项） | **失败（判定误报）** | 改为 `Locale.ROOT` 大小写比较后构建成功，但复扫 `IMPROPER_UNICODE` 仍 11 处；已回退，不计入自动修复 |

POI 处置：按推荐永久排除该跨线，`pom.xml` 的 `poi.version` 从 5.4.0 回退 3.17，构建恢复成功；`poi-ooxml 5.4.0 + poi 3.17` 不再进入执行队列。

队列状态：serial 批成功后从队列移除（对应规则已清零）；unicode 批保留 `failed`；其余 7 批仍 `queued`。终态用新增的 `allowPartial` 显式收尾：`status=blocked`、`runClosed=true`、授权 `consumed`，`ready=False`。

这次试点暴露的新问题及处理：

1. **批次结果没有进授权事件流**：`batch-result` 只改 `work-queue.json`，`authorization-events.jsonl` 只有 `granted`。已补 `batch-start` / `batch-result` 事件，`next` 推出批次即记 `running`；终态消费时补 `consumed` 事件。
2. **终态 `fixed=0`**：`final-report.json` 的 `counts.fixed` 没有反映 46 项已清零。已改为取 `batch-results.jsonl` 中已验证批次的项数；重算后 `fixed=46`。
3. **队列重建会丢已验证批次**：serial 批写回后因规则清零，`ensureWorkQueue` 重建时直接移除该批。已新增 `.quality-center/batch-results.jsonl` 追加历史，队列重建不再影响“哪批做过、证据是什么”。
4. **终态缺少批次五态**：已新增 `batchLedger`：`queued=7 / running=0 / verificationPending=0 / needsReplan=0 / failedBatch=1`，与 `counts` 分账。

### 夹具级 e2e（`verify:e2e`）

新增 `fixtures/e2e-ready` 与 `scripts/verify-e2e.mjs`，已接入 `verify:all`：

- **ready**：合成 3 条 `EI_EXPOSE_REP2`，授权 `expose-internal` + `sampleAck`，队列 1 批 → 写回 verified → 复写 0 条 + 合成 build ok → `finalize` 断言 `ready`。
- **incompatible**：对 `poi-ooxml@5.4.0` 跑 companion 复核，实际解析 `3.17`，断言 `ok=false`。
- **no-auth**：同一夹具不授权，计划含 `poi-ooxml` 跨线候选，`applyUpgradePlan` 断言被拒绝且原因指向跨大版本/授权。

同时补了两道授权门禁：

- `--sample-ack`：`sampleDiffRequired=true` 时，不显式确认样本直接拒绝写穿；面板确认样本页后自动带 `sampleAck`。
- `evidenceId`：cross-line 授权必须引用 `upgrade compat` 生成的 `cmp-*` 证据文件，缺失/包版本不一致直接拒绝。

### 干净 sms 复测 r2（2026-12-01）

全新 worktree `D:\Idea_workspace\nfdh-sms-backend-e2e-20261201-r2`，分支 `feat/qc-e2e-r2-20261201`，基线 `9d4abfe`，不复用旧现场的任何文件。

| 阶段 | 结果 |
| --- | --- |
| 首次扫描（未构建） | 243 项，spotbugs 跳过 |
| `mvn -DskipTests package` + 复扫 | 805 项，critical 29 / high 192 / medium 369 / low 215 |
| 计划 | `up-20261201-121507`，9 candidates / 20 skipped |
| 授权 | `auth-e2e-r2-1796098519285`，仅 `serial-version`，`sampleAck=true`，无跨线、无 DM |
| 建队 | 1 批 46 项，授权绑定 `run-20261201-041519-32272-1icx` |
| 执行 | 46 个 Serializable 类补 `serialVersionUID=1L`，`mvn -DskipTests package` BUILD OK，复扫 46→0 |
| 逐项协议演练 | 同批先写 1 项 failed → 整批自动降级 `failed`；再写全量 verified → 整批 `verified`，队列清零 |
| 终态 | `allowPartial=true`：`status=blocked`、`runClosed=true`、授权 `consumed`、`counts.fixed=46`、`batchLedger` 全 0、事件 5 条（granted/bound/batch-start/batch-result/consumed） |

复测确认了两个新修正：

- `recordBatchResult` 在 `status=verified` 但存在未 verified 项时，整批降级 `failed`，避免“整批绿、个别红”。
- rebase 后旧 `skipped` 中已成为候选的包被清理，`skipped` 不再随每次 rebase 累积。

已知基线噪声：`WxControllerTest` 在干净基线就失败（`Tests run: 1, Errors: 1`），所以本轮用 `-DskipTests` 验证编译与打包；终态 `status=blocked` 同时包含该构建失败原因与 151 个未授权可执行项，不是修复失败。

补充机器复核与面板样本：

- `quality-center upgrade compat <dir> group:artifact@ver --check --evidence ...` 把目标包及 companion 强制写入临时 pom，再跑 `dependency:tree`；证据 `method=machine-check` 并保存 `checked`。夹具 `poi-ooxml@5.4.0` 复核通过，`cmp-df6dba6cae5aaf2c`。
- 面板授权前把每族 3 条样本写成 `.quality-center/sample-diff/授权样本预览.md` 并逐族打开，不再只显示 6 行摘要；确认后 `sampleAck=true`。

### 覆盖范围复测 r4（2026-12-01）

`nfdh-sms-backend-e2e-20261201-r4`，基线 `9d4abfe`，授权覆盖 framework + independent + 19 个初始 DM + `serial-version`，跨线不授权。

| 阶段 | 结果 |
| --- | --- |
| 初始扫描 / 计划 | 805 项；9 candidates / 20 skipped |
| rebase | 28 candidates，旧 skipped 20 → 1 |
| 依赖落盘 | framework 3 + independent/DM 20，共 23 |
| 构建 | 首次失败：`amqp 5.36.1`、`guava 33.7.2` 仓库不存在；手工改为 5.33.x/33.5.0 后 `package` 通过 |
| 静态 | serial 46 项，构建通过，复扫 46→0 |
| 最终扫描 | 733 项 |
| 终态 | `blocked`、`runClosed=true`、授权 `consumed`、`fixed=69`、`eligible=4`、`awaiting=186`、`manual=392` |
| 事件/账本 | 4 条事件；批次五态全 0 |

结论：这次覆盖范围执行验证了 23 个依赖 + 46 个静态项，但**没有达到 `eligible=0`**。直接原因是漏洞库 `fixedVersion` 指向仓库未发布版本；已由 T40 仓库预检修复：`amqp 5.36.1` 自动降级到仓库存在的 `5.36.0`，`guava 33.7.2` 转 manual，不再生成假候选。严格复测 T46 仍为 blocked。

另外修复了两个流程缺陷：

- 授权绑定 run 后，CLI 每条命令都会关 run，导致后续 `scan → apply` 报“授权已绑定另一个 run”；`7488aa9` 改为授权 active 时保持同一 run，直到 finalize。
- `finalize` 重跑时把已 `consumed` 授权当成不存在，清单外项误算 eligible；`87203a8` 保留授权快照并正确分账。


### T43/T44 账本复测（2026-12-01）

在 r4 上用 T43 代码重生成计划 `up-20261201-141227`，再重跑 `finalize`（仍 `allowPartial=true`，仅用于复盘，不作为验收）：

| 项 | 结果 |
| --- | --- |
| 仓库预检 | `checked=7`；`amqp 5.36.1→5.36.0` 降级；`guava` 不可用 |
| `guava` skipped | `decision=unavailable-fix`，advisory `33.7.2`，仓库最高可用 `33.8.0-android` |
| 终态计数 | `fixed=69`、`eligible=3`、`awaiting=186`、`unavailableFix=1`、`manual=393` |
| 独立完成项 | `kind=unavailable-fix`、`count=1`、`status=manual` |
| 剩余 eligible | `amqp-client`、`commons-lang3`、`ognl`：授权内但未落盘，属于真实未完成任务 |

结论：不可发布修复版本已从 eligible 剥离并单独可解释；账本不再把“仓库根本没有这个版本”和“还有活没干”混为一类。r4 授权已消费且 POM 有手工改动，因此这里只作为账本回归，不作为 T46 严格验收。

### T41/T42/T45 可重复性复测（2026-12-01）

在 r4 上重新生成计划并检查仓库缓存：

| 项 | 结果 |
| --- | --- |
| 持久缓存 | `.quality-center/repo-cache.json` 48 条，含 404 空结果与超时 unknown |
| 二次 plan | 仓库检查 0 秒（全部命中缓存）；首次冷启动仍需等待不可达私服探测 |
| 候选来源 | `up-20261201-143733` 的 7 个候选均有 `toSource` 与 `versionStatus`；`amqp` 为 `repo-lower`/`published` |
| `doctor repos` | 6 个仓库：4 个 fresh、1 个 snapshots 空缓存、1 个 `10.60.7.36` unreachable |
| 不可用清单 | `guava` 1 项，advisory `33.7.2`，仓库最高 `33.8.0-android` |
| CI 退出码 | `--json` 输出 `ok=false`、`repositories=6`、`unavailableFixes=1`，退出 1 |

结论：仓库元数据不再每次计划重复拉取；不可达仓库只记录为 unknown，不会把候选误判成“版本不存在”；`doctor repos` 能在授权前给出可消费的失败信号。

### 严格覆盖范围复测 r5（2026-12-01，T46）

`nfdh-sms-backend-e2e-20261201-r5`，全新 worktree，基线 `9d4abfe`，分支 `feat/qc-e2e-r5-20261201`。

| 阶段 | 结果 |
| --- | --- |
| 初始构建 / 扫描 | `mvn -DskipTests package` 成功；805 项 |
| 初始计划 | `up-20261201-144737`：9 candidates / 20 skipped，仓库检查 checked=9、无不可用 |
| 授权 | `auth-e2e-r3-1796107667280`；19 个初始 DM + `serial-version`；跨线不授权 |
| rebase | `up-20261201-144752-reb`：28 candidates / 1 skipped；`amqp 5.36.1→5.36.0`、`guava 33.7.2→32.0.0-android` |
| 依赖落盘 | framework 3 + independent 20，共 23；`mvn package` 通过 |
| 源码阻塞 | `AlarmPushRoleRelationServiceImpl` 残留无效 `org.checkerframework...A` import；删除后构建通过（不是手工改 pom） |
| 二次计划 | `up-20261201-145452`：8 candidates / 42 skipped；2 个 `unavailable-fix`（guava / amqp-client） |
| 静态 | serial 46 项；构建成功；复扫 spotbugs 377→331 |
| 最终扫描 | 685 项 |
| strict finalize | 不传 `allowPartial`；`status=completed`、`eligibleRemaining=0`、`awaiting=187`、`unavailableFix=2`、`manual=394`、`fixed=66` |
| 授权 / 批次 | 授权 `consumed`，4 条事件；批次五态全 0；`build-result` gate=`package` 成功 |

结论：干净 sms 首次达到一次到底：**没有手工改 pom、没有手工降级版本、没有 `allowPartial`，终态 eligible 为 0**。跨线 5 项与未授权规则族保持 awaiting，不可发布修复版本单独计入 `unavailableFix`，没有冒充完成。

### T47 Maven Resolver 适配器（2026-12-01，opt-in）

| 项 | 结果 |
| --- | --- |
| 调用方式 | 计划加 `--resolver maven`；`--offline-repo` 映射 `mvn -o` |
| 实现 | `src/mavenResolver.ts` 用 `mvn dependency:get -Dartifact=g:a:v -Dtransitive=false` |
| 认证/镜像 | 继承 `~/.m2/settings.xml` 的 mirrors/servers/本地仓库，不再自己拼 URL 或处理私服凭据 |
| 缓存 | `.quality-center/maven-resolve-cache.json`，exists/missing 24h；unknown 不缓存 |
| 实测 | `commons-lang3:3.18.0` → exists；`guava:33.7.2` → missing；`guava 32.0.0-android` 被选为可用修复版本 |
| 平台 | Windows 通过 `mvn.cmd` + shell 启动；Linux/macOS 直接 `mvn` |

结论：`--resolver maven` 路径完全不调用 curl，认证私服、镜像与离线模式由 Maven 自身解析器处理。默认仍保留 metadata 快路径，避免每个计划都启动多次 Maven。

### T49/T50 范围覆盖修正（2026-12-01）

| 项 | 结果 |
| --- | --- |
| 旧问题 | r5 `run-state.scopes` 为空，旧 `finalize` 回退成 `all` 并硬编码 `authorized=true`；static 294 项全部显示 `not-run`，code 87 项也被当作未进阶段 |
| 新字段 | `scopeCoverage` 增加 `authorizationLevel`、`executableOpen`、`awaitingCount`、`manualCount`；static 额外给 `authorizedFamilies/totalFamilies` |
| 新口径 | `authorization.scopes` 为唯一范围来源；只有 `executableOpen>0` 才要求阶段或阻断；未授权项记 `awaiting-authorization`；code 87 项记 `manual` |
| r5 重算 | upgrade partial / 可执行 0 / 待授权 44；static partial 1/12 / 可执行 0 / 待授权 143 / 人工 151；code manual 87；secrets blocked 8 |
| 终态 | 仍 `completed` + `conditional`，但报告明确 `completed` 只代表本轮收尾，不代表全范围或发布就绪 |
| 断言 | 新增“范围覆盖以 authorization.scopes 为准”“授权摘要暴露部分覆盖”“已授权静态项未进阶段仍 not-run”三项；`verify:upgrade` 201 通过 0 失败 |

结论：r5 的 `eligibleRemaining=0` 仍是授权内 upgrade + `serial-version` 的真实结果；报告不再把 `completed` 暗示成全范围或发布就绪，也不再把这些项整段误报成 `not-run`。


### T52–T55 可开关生产门禁（2026-12-01）

| 项 | 结果 |
| --- | --- |
| 默认关闭 | 无 `.quality-center/release-gate.json` 时 `finalize` 不输出 `release`；报告无“生产准入”标题，面板不渲染卡片，`status --json` 无 release |
| 开启 | `release-gate.json` 写 `enabled=true`、`waivers=[]`；空问题 + 10 个已执行测试 + 新鲜构建时输出 `decision=PASS`，报告出现“生产准入（通过）” |
| 关闭回退 | 同一 fixture 改回 `enabled=false` 再 finalize；`release` 消失，报告标题消失，status 也不输出 |
| 硬检查 | build / build-fresh / tests / eligible / secrets / critical 不可豁免；critical 即使写 waiver 仍 DENY |
| 豁免 | high=2 且有合法 waiver（reason/control/owner/approver/expiry/maxCount 齐备）时 `decision=WAIVER`；过期、同人审批、maxCount 不足均 DENY |
| 断言 | `verify:release-gate` 12 组断言全过；`verify:upgrade` 208 通过 0 失败 |

### T56 干净 SMS 与真实 PASS 夹具（2026-12-01）

| 项 | 结果 |
| --- | --- |
| 干净基线 | `D:\Idea_workspace\nfdh-sms-backend-e2e-20261201-r6`，`git worktree add --detach ... 9d4abfe`；仅写入 `.quality-center/upgrade-policy.json`（`runTests=false`、`buildGate=package`） |
| 真实构建 | `quality-center build` 32.03 秒，`gate=package`，产物 `target/nfdh-sms-service-1.0.0.jar` |
| 真实扫描 | 48.8 秒、805 项：critical 29、high 192、medium 369、low 215；checkstyle 88 / gitleaks 8 / trivy 292 / spotbugs 377 / qcsec 20 / astgrep 20；`errors=[]` |
| 开启态 | `release.decision=DENY`；tests `skipped/0`、eligible 189、secrets 8、critical 29、high 192、manual 242；CLI `--json` 退出 1 |
| 关闭态 | 同一现场 `enabled=false` 后 finalize：`release` 键不存在；CLI 输出“未启用：不计算、不显示、不限制”退出 0；`status` 与报告无“生产准入” |
| 反例价值 | 证明全量真实项目不会被误判 PASS；`completed`/`eligible=0` 不能代替生产安全结论 |
| PASS 夹具 | `fixtures/release-pass`：真实 `mvn package`，JUnit `Tests run: 10, Failures: 0, Errors: 0`；六路扫描 0 项；`release.decision=PASS`，13 项检查全 pass、四类证据指纹齐全，`--require-pass` 退出 0 |
| 修复缺陷 | 无 plan 时 `remaining` 为空，旧实现把 gitleaks 8 当 0；现改为 `bySource.gitleaks`，`counts.secrets=8` 与 readiness blocker 同步出现 |
| 回归 | `verify:upgrade` 208（新增“无 plan 时 gitleaks 仍进入 release 硬门禁”）；`verify:release-pass` 12；`npm run verify:all` 全绿 |

### T57 证据与审计闭环（2026-12-01）

| 项 | 结果 |
| --- | --- |
| schema v2 | 默认写 `schemaVersion=2`；v1 旧配置可读；`schemaVersion=3` 等未知版本在 T60 起改为 fail-closed |
| 证据指纹 | PASS 夹具 `release.evidence` 四类 sha256 齐全；报告同时渲染 8 位短哈希与完整 sha256 |
| CVE 新鲜度 | 只扫 `checkstyle`（不含 Trivy）且构建到 package 时 finalize 为 `DENY`，原因“Trivy 未覆盖当前构建” |
| 豁免绑定证据 | v2 无 evidence 拒绝；scan 摘要不匹配拒绝；同一批 evidence 生效 `WAIVER` |
| 豁免台账 | 首次生效 1 行 `granted`；重复 finalize 仍 1 行；移除配置后追加 `revoked` 并回到 `DENY`；首次无效写 `invalid`，生效后失效写 `invalidated` |
| 扫描来源 | `issues.json` 落盘 `scanSources`；旧结果无该字段按全量兼容 |
| 面板 | 逐项展开 13 项检查、证据短哈希、豁免状态、“编辑豁免”入口；`qualityCenter.openReleaseGate` 可打开/创建配置 |
| 关闭态 | 干净 SMS r6 `release-gate --json` 返回 `enabled=false / decision=null`；`final-report.json` 无 `release` 键 |
| 回归 | `verify:upgrade` 215；`verify:release-pass` 16；`verify:release-gate` 全过；`verify:panel` 新增 4 项生产准入断言 |

### T58–T60 门禁事实硬化（2026-12-02）

| 项 | 结果 |
| --- | --- |
| 未过滤事实 | `issues.json.gateFacts` 在静音/聚合/baseline 之前计算；PASS 夹具 `facts` 检查通过；无 `gateFacts` 时 DENY |
| 报告时效 | `release.basis` 登记扫描输入；PASS 后追加 pom，`release-gate --json` 返回 `freshness=stale`、退出 2；未改动时 `freshness=current`、退出 0 |
| CVE 证据 | `scanMeta.trivy` 记录版本/模式/onlyFixed/DB 时间；PASS 夹具要求 `onlyFixed=false`、`usedBuildArtifacts=true`、`dbFresh=true`，14 项检查全 pass |
| 产物绑定 | `build-result.json.artifacts` 每个 jar 带 sha256，`artifactDigest` 进入 build evidence |
| 配置 fail-closed | 坏 JSON 配置下 CLI 返回 `invalid=true`、退出 2；关闭态文件缺失仍退出 0 |
| 台账撤销 | `revoked` 事件保留原 check/reasonCode/control/owner/approvedBy/expiresAt/evidence |
| 打包 | `.vscodeignore` 排除 `.aoci/**`、`.aoci*`、`aoci.*`、`AGENTS.md` |
| 回归 | `verify:upgrade` 217；`verify:release-pass` 20；`verify:release-gate` 全过；`npm run verify:all` 全绿 |

### v0.32.19 发布与目标复核（2026-12-02）

| 项 | 结果 |
| --- | --- |
| tag | `v0.32.19` → `b13087dab5d2bf8a97500637d3d01d302ae60754` |
| GitHub Release | `https://github.com/dsda56180/quality-center/releases/tag/v0.32.19` 已创建 |
| Actions | run `46794510462` conclusion `success`，编译/打包/Open VSX/Release 附件/artifact 全部通过 |
| 发布资产 | `quality-center-0.32.19.vsix` 16,891,026 bytes，sha256 `8f68532899d63a9f64f03b49d34a3a2baaac8d125d31ed00a181487dafda4d51` |
| Open VSX | `0.32.19` 已上线，timestamp `2026-12-02T02:22:42.38835Z`，size 与 sha256 与 Release 一致；普通 `/latest` 受 CDN `max-age=600` 影响可能短暂返回 0.32.18 |
| 关闭态 | 干净 SMS r6：`{enabled:false, configured:true, decision:null}`，退出 0；不计算、不显示、不限制 |
| 开启态 PASS | `fixtures/release-pass`：14 项全 pass，`PASS / freshness=current`，退出 0；`verify:release-pass` 20 通过 |
| 开启态 STALE | 旧 PASS 报告在 HEAD 变化后返回 `freshness=stale`、退出 2；重新 finalize 后恢复 `current` |
| 目标结论 | “可开关生产准入门禁”已达成；剩余为体验/流程自动化项（T62–T66），不是判定正确性缺口 |

## 0.32.20 门禁体验自动化验证（2026-12-02）

对象：`0.32.20`（T62–T66）。所有命令在 `D:\Idea_workspace\quality-center` 本地 Windows 执行。

| 验证项 | 命令 | 结果 |
| --- | --- | --- |
| 全量回归 | `npm run verify:all` | 全绿；`verify:upgrade` 217、`verify:release-pass` 20、`verify:gate-ux` 全过 |
| 预检 | `node out/cli.js release-gate preflight fixtures/release-pass --json` | `ok=true`、0 blocker、0 warning |
| CI 一体化 | `node out/cli.js ci gate fixtures/release-pass --json` | build → scan → finalize → gate 全部 ok，`exitCode=0`、`decision=PASS`、`freshness=current` |
| 状态面 | `node out/cli.js status fixtures/release-pass --json` | `releaseGate.lastDecision=PASS`、`freshness=current`、`historyCount=4` |
| 历史 | `node out/cli.js release-gate history fixtures/release-pass --limit 3 --json` | 最近 3 条均为 PASS/current，14 项检查全 pass |
| 修复指引 | `node out/cli.js release-gate fixtures/release-pass --json --explain` | 14 项均输出 `action/command/owner`；PASS 时也保留可执行修复动作 |

关键修正：CI 初版设计为 `scan → build → finalize`，实测在 PASS 夹具上得到 `DENY`，原因 `cve-fresh: Trivy 未基于构建产物`。改为 `build package → scan（onlyFixed=false）→ finalize → gate` 后得到 `PASS/current`。该顺序已同步到代码、CLI 帮助、文档与 GitHub Actions 模板。

## 0.32.21 T67 与 CI 收口验证（2026-12-02）

对象：`0.32.21`（T67、T63 强制 package、T65 历史阈值、T32 关闭）。所有命令在 `D:\Idea_workspace\quality-center` 本地 Windows 执行。

| 验证项 | 命令/对象 | 结果 |
| --- | --- | --- |
| 全量回归 | `npm run verify:all` | 全绿；`verify:upgrade` 217、`verify:release-pass` 20、`verify:gate-ux` 与 `verify:panel` 全过 |
| 面板脚本语法 | 提取 `getHtml()` 内联脚本后 `node --check` | 通过；新增 `panelScriptSyntax` 断言防止模板字符串把 `\n` 提前换行 |
| CI 强制 package | 复制 PASS 夹具，改 `upgrade-policy.json.buildGate=compile`，执行 `ci gate` | `exit=0`、`buildGate=package`、`decision=PASS`、`freshness=current`，build/scan/finalize/gate 四步全 ok |
| 真实哈希锁定 | `integrate <tmp> --ci github --vsix-sha256 2d82fd3c…bc71` | 生成 `quality-center-gate.yml`，`QC_SHA256` 与 `sha256sum -c` 行均写入 |
| 发布资产 | `gh release download v0.32.21` | `quality-center-0.32.21.vsix` 16,920,932 bytes，sha256 `2d82fd3ca5d519ed6dc6f90fa6f74ba730012ae1c902973c2afb41b19425bc71` |
| 发布链路 | GitHub Release `v0.32.21` | Actions run `46818756558` success；Open VSX 已上线 `0.32.21` |

T32 关闭依据：干净 sms 授权 E2E 由 T46 r5 严格复测（`nfdh-sms-backend-e2e-20261201-r5`，基线 `9d4abfe`，`eligible=0`、授权 `consumed`、无 `allowPartial`）与 T37 三场景共同覆盖，不再保留 `partial`。

## 0.32.22 CI 模板自包含修复（2026-12-02）

| 项 | 结果 |
| --- | --- |
| 缺陷 | GitHub 托管 Ubuntu runner 不预装 gitleaks；原模板只装 Trivy，`scan --all` 会因密钥扫描器缺失直接 DENY |
| 修复 | `integrate --ci github` 生成的工作流新增 `Install gitleaks`，从官方最新 release 下载 linux_x64、安装到 `/usr/local/bin` 并执行 `gitleaks version` |
| 断言 | `verify:gate-ux` 新增“安装 gitleaks / 可执行校验”；`npm run verify:all` 全绿（217/20/gate-ux） |
| 发布 | tag `v0.32.22` → `a35be3a`；Actions run `46823695422` success；Open VSX `0.32.22` 已上线 |
| 发布资产 | `quality-center-0.32.22.vsix` 16,921,282 bytes，sha256 `b5f5a149d42257a0d5e04fc7d358495522178d9e88d363bc053624f083de25f9`；Release 与 Open VSX 大小一致 |

## 0.32.23 首次运行与真实 hosted runner 验证（2026-12-02）

| 项 | 结果 |
| --- | --- |
| 现场缺陷 1 | `aquasecurity/setup-trivy@v0.2.0` 在真实 runner 无法解析；换 `v0.3.1` 后其内部 `contrib/install.sh` 仍退出 1 |
| 现场缺陷 2 | 干净 runner 没有本地漏洞库，扫描固定传 `--skip-db-update`，Trivy 报 `--skip-db-update cannot be specified on the first run` 并 FATAL |
| 修复 | CI 模板直接下载官方 Trivy 0.77.0 release 二进制并 `trivy --version`；扫描在本地无 DB 时先 `--download-db-only` 预热，预热后重读版本刷新 DB 证据，再离线扫描 |
| 本地验证 | 空 `TRIVY_CACHE_DIR` 触发首次预热，缓存落盘 1,781.4 MB；`npm run verify:all` 全绿（`verify:upgrade` 217、`verify:release-pass` 20、`verify:gate-ux` 通过） |
| 真实 runner | 临时私有仓库 `dsda56180/qc-ci-smoke-20261202`，`ubuntu-latest` + PASS 夹具 + 0.32.23 VSIX；run `46827274817` success，耗时 1m56s，Trivy/gitleaks 安装、DB 首次预热、package 构建、扫描、finalize 全绿 |
| 正式发布 | tag `v0.32.23` → `56acdf9`；发布工作流 run `46828393363` success；Open VSX `0.32.23` 已上线 |
| 发布资产 | `quality-center-0.32.23.vsix` 16,922,267 bytes，sha256 `1384b559b9f6237397e359509a9e56a328b1261ebd88e3883eab02bb7ae91d93` |
| 发布产物复验 | 临时仓库从 Open VSX 下载 0.32.23 并用 `QC_SHA256` 校验；run `46829559784` success，耗时 1m31s，生产门禁全绿 |
| 断言 | `verify:gate-ux` 新增 `hasLocalDb` / `--download-db-only` 预热断言与 Trivy 显式安装断言 |
