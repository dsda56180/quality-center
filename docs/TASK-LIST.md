# Quality Center 任务清单（合并版）

> 快照：2026-12-02
> 当前插件版本：0.32.23
> 当前 main：`56acdf9`（v0.32.23）；0.32.22、0.32.21、0.32.20 均已发布
> 版本与发布：0.32.23 已发布 GitHub Release 与 Open VSX；当前最新 tag `v0.32.23`
> 验证基线：`npm run verify:all` 通过；`verify:upgrade` 217 通过 0 失败；`verify:release-pass` 20 通过 0 失败；`verify:e2e` ready/incompatible/no-auth 三场景通过
> 设计源：`docs/OPTIMIZATION-PLAN.md` 第 16 节（生产门禁见 §16.21）；现状源：`docs/PROJECT-STATUS.md`；证据源：`docs/E2E-VERIFICATION-20261201.md`

本文件把 T24–T39 的历史任务与 T40–T48 的新优化合并成一张可执行清单。只记录任务、依赖、验收和状态；设计理由不在此重复。

## 1. 状态口径

- **done**：代码、测试、文档已提交并推送。
- **partial**：主路径可用，但验收条件未全部满足。
- **planned**：已定方案，尚未开工。
- **blocked**：依赖未完成或需要外部条件。
- **drop**：明确不做。

## 2. 历史任务（T24–T39）

| ID | 任务 | 状态 | 证据 / 备注 |
| --- | --- | --- | --- |
| T24 | QCAuthorization v1 schema、严格校验、策略指纹、生命周期 | done | `1b2ae73` |
| T25 | `quality-center authorize` CLI + 面板授权入口 | done | `241a20b`、`459cb03` |
| T26 | 跨线门禁同源、授权清单外拒绝、DM 只能按清单写 | done | `fa52051` |
| T27 | finalize 四态账本、cross-line 不计 eligible | done | `011545c` |
| T28 | 密钥确认、manual 默认 0、blocked 降条件 | done | `31fbda0` |
| T29 | 授权前置样本 diff | done | 并入 T36 |
| T30 | 环境失败仅项目声明 + 基础设施签名 | done | `217c313` |
| T31 | MCP 只读授权、agentPrompt 注入授权边界 | done | `d870588` |
| T32 | 干净 sms 授权 E2E | done | 已由 T46 r5 严格复测（`eligible=0`、授权 `consumed`）与 T37 三场景覆盖 |
| T33 | 授权/队列/样本/事件断言 | done | `check-authorization` |
| T34 | 工作队列、批次、`batch-results.jsonl`、五态账本 | done | `061e88f` |
| T35 | companion 复核、compat 证据、`evidenceId` 门禁、临时 pom 机器复核 | done | `47a7102`、`f70c328` |
| T36 | 每族 3 条样本、`--sample-ack`、面板逐族样本页 | done | `c3872f3`、`f70c328` |
| T37 | 三场景夹具 e2e | done | `verify-e2e.mjs` |
| T38 | 自动 rebase、DM 提升候选、skipped 清理、`allowPartial`、`batchLedger` | done | `4f280bb`、`4834959`、`edc41ac` |
| T39 | 授权绑定 runId、bound/batch-start/batch-result/consumed 事件、审计 | done | `765d73b`、`14f18a3` |
| T39.1 | CLI 授权绑定后跨命令保持同一 run | done | `7488aa9` |
| T39.2 | 终态重跑保留已消费授权快照，清单外项正确分账 | done | `87203a8` |

## 3. 新增任务（T40–T48）

| ID | 任务 | 优先级 | 依赖 | 验收条件 | 状态 |
| --- | --- | --- | --- | --- | --- |
| T40 | 计划阶段仓库可解析性预检：`maven-metadata.xml`、advisory 修复集合内降级、不可用转 manual | P0 | 无 | `5.36.1→5.36.0` 可降级；`33.7.2` 不存在时不出候选；`repositoryCheck` 落 plan.json | done `6b3efd6` |
| T41 | 候选来源字段：`toSource=advisory/repo-lower/preserved`、`versionStatus` | P1 | T40 | plan.json 可区分“漏洞库原版 / 仓库降级 / rebase 保留”；面板和 CLI 能展示 | done `9398433` |
| T42 | 持久化仓库元数据缓存：`.quality-center/repo-cache.json`、TTL、`--refresh-repo`、离线降级 | P1 | T40 | 同一计划内不重复拉取；TTL 过期自动刷新；离线返回 `unknown` 而不是误杀 | done `9398433` |
| T43 | 终态新增 `unavailable-fix` 账本：修复版本不可发布的包单独计数 | P0 | T40 | 终态计数出现 `unavailableFix=N`；`eligible` 不含这类包；报告列出 advisory 版本与仓库最高可用 | done `8e7671b` |
| T44 | 授权后新候选分类：快照外的 DM/跨线/新包一律 `awaiting-authorization` | P0 | T40/T43 | 授权后重扫产生的新候选不再计入 `eligible`；crossline 与 DM 分别列项 | done `8e7671b` |
| T45 | `doctor repos`：仓库可达性、元数据新鲜度、不可解析修复版本清单 | P2 | T42 | 授权前可看到“哪些包无法自动升级”；失败退出码可被 CI 消费 | done `9398433` |
| T46 | 严格覆盖范围复测：干净 sms + 宽授权，禁止手工改 pom，要求 `eligible=0` 后 strict finalize | P0 | T42/T43/T44 | `status` 允许 blocked/conditional，但 `eligibleRemaining=0`；授权 `consumed`；无 `allowPartial` | done `9398433`（r5 现场） |
| T47 | Maven Resolver 适配器替换 `curl`：认证仓库、镜像、离线缓存 | P3 | T42 | 不依赖外部 `curl`；私服认证与镜像配置生效；离线可复现 | done（opt-in，见代码提交） |
| T48 | 文档同步：设计、现状、E2E、任务清单一致性 | P0 | 当前 | 四份文档同一提交哈希、同一计数口径 | done（本文件） |
| T49 | 范围覆盖账本：以 `authorization.scopes` 为准，拆分可执行/待授权/人工，修正 static/code 误判 | P0 | T43/T44 | `scopeCoverage` 有 `authorizationLevel/executableOpen/awaitingCount/manualCount`；空 `run-state.scopes` 不再回退掩盖授权；未授权静态项不误判 `not-run` | done `701fb3a` |
| T50 | 授权覆盖摘要：`all` 不等于全族全 DM，授权摘要展示静态族/DM/跨线覆盖 | P0 | T49 | `quality-center authorize --show`/摘要能看到“静态族 1/12、DM N、跨线 M，未列项待授权” | done `701fb3a` |
| T51 | 验证与收口：198→201 断言、r5 只读重算、四文档一致性 | P0 | T49/T50 | `verify:all` 全绿；r5 覆盖重算不改原报告；文档记录 completed≠releaseReady | done（本文件） |
| T52 | 生产准入门禁开关：项目级 `release-gate.json`，默认关闭，关闭时结果层完全省略 | P0 | T48 | 默认无 `release`；文件缺失按关闭；损坏/未知版本 fail-closed（T60 起，CLI 退出 2）；面板命令可人工切换；MCP/CLI 无写开关入口 | done（本轮提交） |
| T53 | 生产准入判定：硬检查（build/build-fresh/tests/eligible/secrets/critical）+ 可豁免（high/awaiting/manual/unavailable-fix/accepted-risk）+ `PASS/WAIVER/DENY` | P0 | T52 | 硬检查不可豁免；`WAIVER` 必须 owner/approver 不同、control/reason 合法、未过期、maxCount 够；`DENY` 有 whyNotPass | done（本轮提交） |
| T54 | 结果面接线：`final-report.json/md`、面板、`status --json`、MCP `quality_finalize`、`release-gate` CLI | P0 | T53 | 关闭时四处均无 release/标题/占位；开启时 panel 有卡、md 有表、status 有 release、CLI DENY 退出 1 | done（本轮提交） |
| T55 | 验证与文档：单元断言、finalize 开关端到端、`verify:all`、版本 0.32.17 | P0 | T52/T53/T54 | `verify:release-gate` 全过；`verify:upgrade` 207；文档 §16.21；提交并推送 main | done（本轮提交） |
| T56 | 真实项目回归：干净 SMS 开启/关闭对比，真实小型 Maven PASS 夹具，修复无 plan 密钥误判 | P0 | T55 | 干净 SMS `DENY`（805 项、critical 29、high 192、secrets 8、tests skipped）；关闭态无 release；`fixtures/release-pass` 真实 10 测试 + 0 问题 → `PASS`；`verify:release-pass` 12 通过 | done（本轮提交） |
| T57 | 证据与审计闭环：evidence 指纹、cve-fresh、jdk-blocked、豁免台账、面板逐项/编辑入口、schema v2 | P0 | T56 | v1 兼容、v2 默认；证据变化旧豁免失效；只扫非 Trivy 不能 PASS；台账 granted/invalidated/revoked 不重复；面板逐项 + 编辑入口；关闭态不渲染 | done（本轮提交） |

## 4. 执行顺序

### 第 1 波：账本正确性（P0）

1. T43 `unavailable-fix` 账本：先让“不可发布修复版本”有独立归属。
2. T44 授权后新候选分类：快照外项不得进入 eligible。
3. 补 `check-authorization` / `verify-upgrade` 断言：不可解析修复版本、授权后新候选、终态计数。

完成标志：只跑夹具和单元断言也能证明 `eligible` 不包含这两类项。

状态：**done**（`8e7671b`）；`verify:upgrade` 192 通过，`verify:all` 全绿。下一步进入第 2 波 T42。

### 第 2 波：可重复与可诊断（P1/P2）

1. T42 持久缓存与 `--refresh-repo`。
2. T41 `toSource/versionStatus` 字段与展示。
3. T45 `doctor repos`。
4. 补 T42/T45 测试，保证离线/超时不会误杀。

完成标志：同一项目连续两次 plan 的候选集合稳定，`doctor repos` 能解释每个不可用包。

状态：**done**（`9398433`）；r4 第二次 plan 缓存命中后 0 秒完成仓库检查；`doctor repos --json` 可被 CI 消费，存在不可达仓库或不可用修复项时退出 1。下一步进入第 3 波 T46。

### 第 3 波：严格复测（P0）

1. 新建干净 sms worktree，基线 `9d4abfe`。
2. 构建 + 全量扫描 + 初始计划。
3. 宽授权：framework + independent + 初始 DM 清单 + `serial-version`；跨线仍排除。
4. rebase → apply 所有仓库可解析候选 → 每组建后 build/rescan。
5. 静态串行批次 → 复扫清零 → 批次写回。
6. strict `finalize`（不传 `allowPartial`），要求 `eligibleRemaining=0`。
7. 记录：授权事件、批次历史、fixed、unavailableFix、awaiting、manual、build gate。

完成标志：无手工改 pom、无手工降级版本、无 `allowPartial`，终态可解释。

状态：**done**（r5，代码基线 `9398433`）。干净 worktree `nfdh-sms-backend-e2e-20261201-r5`，基线 `9d4abfe`；宽授权 `auth-e2e-r3-1796107667280`，`23` 个依赖候选落盘，`46` 个静态项；`strict finalize` 不传 `allowPartial`，终态 `completed`、`eligibleRemaining=0`、授权 `consumed`，`build-result` gate=`package` 成功。

### 第 4 波：解析器硬化（P3）

T47 用 Maven Resolver 替换 `curl`，支持认证仓库/镜像/离线缓存；作为发布前硬化，不阻塞第 3 波。

状态：**done（opt-in）**。`--resolver maven` 走 `mvn dependency:get`，使用 Maven settings 的镜像/认证/本地仓库，`--offline-repo` 映射 `mvn -o`；不依赖 curl。默认仍用 metadata 以保持计划生成速度，接线人可在授权前显式切换。

### 第 5 波：范围覆盖修正（P0）

1. T49：`finalize` 不再用 `run-state.scopes` 空值回退 `all`；范围覆盖以 `authorization.scopes` 为准。
2. T50：`scopeCoverage` 从“已进阶段/未处理”扩展为“授权级别 + 可执行/待授权/人工”，并把未授权静态族从 `not-run` 改成 `awaiting-authorization`。
3. T51：补断言、在 r5 上只读重算、修订四份文档并提交推送。

完成标志：报告能同时说清“本轮收尾完成”“授权内可执行=0”“还有多少未授权/人工/阻断”；不再把 code/static 未覆盖误写成已覆盖或全部未进入阶段。

状态：**done**（`701fb3a`）；`verify:all` 全绿，`verify:upgrade` 201 通过；r5 只读重算已记录在 E2E。

### 第 6 波：可开关的生产准入门禁（P0）

1. T52：新增项目级 `.quality-center/release-gate.json`，默认 `enabled=false`；文件缺失按关闭，损坏/未知版本在 T60 起 fail-closed；关闭时 `release` 字段完全省略。
2. T53：开启后计算硬检查与可豁免检查，输出 `PASS/WAIVER/DENY`；硬检查不允许豁免，豁免必须逐项有 reason/control/owner/approver/expiry。
3. T54：接入 `final-report.json/md`、面板、`status --json`、MCP `quality_finalize` 与 `release-gate` CLI；关闭时所有结果面不出现“生产准入”。
4. T55：补 `verify:release-gate` 与 finalize 开关端到端断言；版本升到 0.32.17；文档同步。
5. T56：干净 SMS r6 开启/关闭对比；真实 `fixtures/release-pass`（真实 `mvn package` + 10 个 JUnit）达到 `PASS`；修复无 plan 时 `remaining.secrets` 缺失导致密钥误判为 0；`verify:release-pass` 固化全链。
6. T57：`schemaVersion=2` 与 evidence 指纹；`cve-fresh` 硬检查；独立 `jdk-blocked`；豁免台账；面板逐项展开与“编辑豁免”；扫描来源落盘 `scanSources`；版本升到 0.32.18。

7. T58：`gateFacts` 未静音/未基线化原始计数与硬检查 `facts`；`scanMeta` 落盘；`release.basis` 绑定扫描输入，CLI 过期报告返回 `STALE` 退出 2。
8. T59：`build-result.json` 记录 jar sha256 与 `artifactDigest`；Trivy 记录版本、模式、`onlyFixed`、DB 时间；`cve-fresh` 要求构建产物 + 全量 CVE + 7 天内漏洞库。
9. T60：损坏配置不再静默关闭，CLI/面板/报告显式 fail-closed；撤销台账保留原豁免元数据；`.vscodeignore` 排除 AOCI/AGENTS；版本升到 0.32.19。

完成标志：关闭态辅助 finalize 不产生 `release`，报告/面板/status/CLI 均无生产准入内容；开启态 PASS/WAIVER/DENY 可解释，DENY 退出 1，硬检查不可豁免；真实项目 DENY，真实 PASS 夹具 PASS；豁免必须绑定当批证据且状态变化可审计；门禁计数不来自静音/基线，旧报告不能继续 PASS。

状态：**done**（T58–T60）；`verify:release-gate` 全过，`verify:upgrade` 217 通过，`verify:release-pass` 20 通过。

### 第 7 波：体验与流程自动化（done）

设计见 `docs/OPTIMIZATION-PLAN.md` §16.21.10。原则：不改门禁判定语义、不把硬检查降级、不新增 MCP 写开关、不自动改业务代码。

| 任务 | 目标 | 优先级 | 依赖 | 验收 | 状态 |
| --- | --- | --- | --- | --- | --- |
| T62 | `release-gate init/validate/preflight`：v2 模板、严格结构校验、finalize 前检查 `onlyFixed=true`/buildGate/tests/Trivy/过期报告；显式 `--fix-settings` 才写设置 | P0 | T60 | PASS 夹具 preflight 0 阻塞；普通项目 `onlyFixed=true` 返回带修复命令的阻塞；`init` 不自动开启；坏 JSON 退出 2 | done |
| T63 | `quality-center ci gate`：无 IDE 的 CI 顺序 **`build package` → `scan --all`（onlyFixed=false）→ `finalize` → `release-gate --require-pass`**；Open VSX 下载固定版本 VSIX，解包运行 CLI；生成 GitHub Actions 模板 | P0 | T62 | PASS 夹具 `PASS/current` 退出 0；上传 final-report/SARIF；版本固定、发布后可填 sha256；不自动修源码 | done（`ci gate` 强制 package 并忽略计划漂移；模板显式安装 gitleaks；`--vsix-sha256` 可锁哈希） |
| T64 | 豁免 `covers` 与结构化校验：一条依赖风险豁免覆盖 `high` + `jdk-blocked`；逐 check 校验计数/证据/期限；硬检查禁止覆盖；台账按覆盖项分别记 grant/revoke | P1 | T62 | 一条豁免覆盖两项；少计数/证据仍 DENY；硬检查出现在 covers 直接拒绝；撤销两项各写 ledger | done（核心） |
| T65 | 门禁历史 `release-gate-history.jsonl`：append-only、按证据去重、`history --json` 与面板趋势；`STALE` 不计入 PASS 序列 | P1 | T63 | 重复 finalize 不重复写；DENY→PASS 可追溯；面板显示最近 10 次 | done（含全量 count 与 500 条阈值提示） |
| T66 | 结果面统一：`status --json` 独立 `releaseGate` 摘要、`release-gate --explain` 修复映射、MCP `quality_finalize` 返回 `invalid` 与 `nextAction`，不误报 PASS | P1 | T63 | 坏配置在 CLI/status/MCP/面板均为 invalid 且无 PASS；每个失败 check 有可执行命令 | done |
| T67 | 面板结构化豁免编辑器：check 多选、reasonCode/control 下拉、owner/approver、expiry、证据预览、写前 diff | P2 | T64 | 不手写 JSON 即可生成合法 covers；非法组合在提交前被表单拦截 | done |

建议顺序：**T62 → T63 → T66 → T64 → T65 → T67**。第 7 波全部收口；T67 已交付结构化表单、证据预览与写前 diff。



## 5. 本轮已验证的结论

- **r5 严格复测已达成一次到底**：干净 worktree、宽授权、23 个依赖 + 46 个静态项、CLI `package` 构建成功；没有手工改 pom、没有手工降级版本、没有传 `allowPartial`，终态 `completed`、`eligibleRemaining=0`、授权 `consumed`。
- 终态仍有 `awaitingAuthorization=187`、`manual=394`、`unavailableFix=2`：跨线与未授权规则族没有冒充完成，2 个不可用修复版本单独记账。
- 根因不是“版本号写错”，而是 advisory 修复版本 ≠ 仓库已发布版本；T40 预检、T43 独立账本、T42 缓存与 T45 诊断把假候选和不可达仓库都转成可解释结论。

## 6. 变更记录

| 日期 | 变更 |
| --- | --- |
| 2026-12-01 | 创建合并任务清单；纳入 T24–T39 历史、T40–T48 新增；T40 已完成，T46 因严格验收 blocked |
| 2026-12-01 | T43/T44 完成：`unavailable-fix` 独立账本、授权外 DM 候选 awaiting；`verify:upgrade` 192 通过 |
| 2026-12-01 | T41/T42/T45 完成：候选来源字段、持久仓库缓存与 `doctor repos`；`verify:upgrade` 197 通过 |
| 2026-12-01 | T46 完成：r5 干净 sms 严格复测通过；`eligibleRemaining=0`、授权 `consumed`、无 `allowPartial` |
| 2026-12-02 | v0.32.18 发版：GitHub Release + Open VSX；已更新发版文档 |
| 2026-12-02 | T58–T60 完成：门禁原始事实、报告时效、产物/Trivy 证据、配置 fail-closed、台账撤销元数据、打包排除；`verify:upgrade` 217、`verify:release-pass` 20 |
| 2026-12-01 | T49/T50 完成：范围覆盖以授权为准，拆分 `authorizationLevel/executableOpen/awaitingCount/manualCount`；未授权族不再误判 `not-run`；授权摘要显示静态族/DM/跨线覆盖 |
| 2026-12-01 | T51 完成：`verify:upgrade` 201 通过；r5 只读重算确认 static 1/12、可执行 0；文档记录 `completed` 不等于 `releaseReady` |
| 2026-12-01 | T52–T55 完成：项目级 opt-in `release-gate.json` 默认关闭，关闭时结果层完全省略；开启后 `PASS/WAIVER/DENY`、硬检查与结构化豁免；`verify:upgrade` 207 通过，版本 0.32.17 |
| 2026-12-01 | T56 完成：干净 SMS r6 开启态 `DENY`（805 项、secrets 8、critical 29、tests skipped），关闭态无 `release`；真实 `fixtures/release-pass` 10 测试 + 0 问题 → `PASS`；修复无 plan 密钥误判；`verify:release-pass` 12 通过 |
| 2026-12-01 | T57 完成：schema v2 + 四类 evidence；13 项检查（新增 cve-fresh、jdk-blocked）；豁免台账不重复；只扫非 Trivy 判 DENY；面板逐项/编辑入口；`verify:upgrade` 215、`verify:release-pass` 16；版本 0.32.18 |
| 2026-12-02 | v0.32.19 发版：GitHub Release + Open VSX；VSIX 16,891,026 bytes、sha256 `8f685328…` |
| 2026-12-02 | T62–T66 登记为 planned：配置生命周期/CI 一体化/豁免 covers/门禁历史/结果面统一；设计见 §16.21.10 |


