# Quality Center 任务清单（合并版）

> 快照：2026-12-01
> 当前插件版本：0.32.16
> 当前 main：文档提交见 `git log`；代码基线 `8e7671b`
> 验证基线：`npm run verify:all` 通过；`verify:upgrade` 192 通过 0 失败；`verify:e2e` ready/incompatible/no-auth 三场景通过
> 设计源：`docs/OPTIMIZATION-PLAN.md` 第 16 节；现状源：`docs/PROJECT-STATUS.md`；证据源：`docs/E2E-VERIFICATION-20261201.md`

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
| T32 | 干净 sms 授权 E2E | partial | 首轮暴露队列/账本问题，转入 T34 |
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
| T41 | 候选来源字段：`toSource=advisory/repo-lower/preserved`、`versionStatus` | P1 | T40 | plan.json 可区分“漏洞库原版 / 仓库降级 / rebase 保留”；面板和 CLI 能展示 | planned |
| T42 | 持久化仓库元数据缓存：`.quality-center/repo-cache.json`、TTL、`--refresh-repo`、离线降级 | P1 | T40 | 同一计划内不重复拉取；TTL 过期自动刷新；离线返回 `unknown` 而不是误杀 | planned |
| T43 | 终态新增 `unavailable-fix` 账本：修复版本不可发布的包单独计数 | P0 | T40 | 终态计数出现 `unavailableFix=N`；`eligible` 不含这类包；报告列出 advisory 版本与仓库最高可用 | done `8e7671b` |
| T44 | 授权后新候选分类：快照外的 DM/跨线/新包一律 `awaiting-authorization` | P0 | T40/T43 | 授权后重扫产生的新候选不再计入 `eligible`；crossline 与 DM 分别列项 | done `8e7671b` |
| T45 | `doctor repos`：仓库可达性、元数据新鲜度、不可解析修复版本清单 | P2 | T42 | 授权前可看到“哪些包无法自动升级”；失败退出码可被 CI 消费 | planned |
| T46 | 严格覆盖范围复测：干净 sms + 宽授权，禁止手工改 pom，要求 `eligible=0` 后 strict finalize | P0 | T42/T43/T44 | `status` 允许 blocked/conditional，但 `eligibleRemaining=0`；授权 `consumed`；无 `allowPartial` | blocked |
| T47 | Maven Resolver 适配器替换 `curl`：认证仓库、镜像、离线缓存 | P3 | T42 | 不依赖外部 `curl`；私服认证与镜像配置生效；离线可复现 | planned |
| T48 | 文档同步：设计、现状、E2E、任务清单一致性 | P0 | 当前 | 四份文档同一提交哈希、同一计数口径 | done（本文件） |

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

### 第 3 波：严格复测（P0）

1. 新建干净 sms worktree，基线 `9d4abfe`。
2. 构建 + 全量扫描 + 初始计划。
3. 宽授权：framework + independent + 初始 DM 清单 + `serial-version`；跨线仍排除。
4. rebase → apply 所有仓库可解析候选 → 每组建后 build/rescan。
5. 静态串行批次 → 复扫清零 → 批次写回。
6. strict `finalize`（不传 `allowPartial`），要求 `eligibleRemaining=0`。
7. 记录：授权事件、批次历史、fixed、unavailableFix、awaiting、manual、build gate。

完成标志：无手工改 pom、无手工降级版本、无 `allowPartial`，终态可解释。

### 第 4 波：解析器硬化（P3）

T47 用 Maven Resolver 替换 `curl`，支持认证仓库/镜像/离线缓存；作为发布前硬化，不阻塞第 3 波。

## 5. 本轮已验证的结论

- 宽授权能完成 23 个依赖候选 + 46 个静态项，`fixed=69`，构建 `package` 通过。
- 但旧计划仍留下 4 个 `eligible`：其中 2 个是漏洞库版本未发布，2 个未继续执行。
- 根因不是“版本号写错”，而是 advisory 修复版本 ≠ 仓库已发布版本；已用 T40 预检消除假候选。
- 覆盖范围复测仍未达到 `eligible=0`，因此 T46 保持 blocked，不能把 r4 当成一次到底成功。
- T43/T44 已让不可用修复版本与授权外新 DM 候选有独立归属：前者进 `unavailableFix` 并从 eligible 移除，后者进 `awaiting-authorization`。r4 最新计划重跑 `finalize` 后 old 4 → 3 个 eligible，剩余 3 个是授权内但未落盘的 amqp-client / commons-lang3 / ognl，属于真实未完成任务，不再被账本掩盖。

## 6. 变更记录

| 日期 | 变更 |
| --- | --- |
| 2026-12-01 | 创建合并任务清单；纳入 T24–T39 历史、T40–T48 新增；T40 已完成，T46 因严格验收 blocked |
| 2026-12-01 | T43/T44 完成：`unavailable-fix` 独立账本、授权外 DM 候选 awaiting；`verify:upgrade` 192 通过 |
