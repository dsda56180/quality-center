# 0.32.0 独立验收（批次 4：T14–T18）

验收对象：`e3cf218`（main）、`package.json 0.32.0`、`quality-center-0.32.0.vsix`
SHA256 `190EAC76A8C6D9170CDA77647F6EC73EFC49490F515B31C030F212ADC8C1D90A`，16,008,191 字节。
验收方式：只读核对，不改另一会话代码；临时复现放在 `%TEMP%\qc-lifecycle-check` 副本，真实项目未写。

## 结论

- 代码与产物一致：vsix 内全部 `out/*.js` 与仓库 `out/` 全量 SHA256 比对 **0 个不一致**，manifest `version=0.32.0`。
- 自测：干净工作区 `npm run verify:all` **180 通过 0 失败**。
- 批次 4 机制基本落地，但 **T14 有 3 个可复现缺口**，T17 的数字口径与验收示例不符，**且 0.32.0 并未真正发布**。

## 发布状态（阻断）

| 通道 | 实际 |
| --- | --- |
| Open VSX `latest` | `0.28.21`（2026-11-27 09:53Z） |
| GitHub Release | 最新 `v0.28.21` |
| Publish 工作流 | 最后一次成功是 `v0.28.21` |
| git tag | 无 `v0.32.0` |

`publish.yml` 由 Release 触发；没有 `v0.32.0` tag/Release，工作流未运行，因此“打包发布”实际只完成了 `vsce package` + 推 main。

安装侧也还没跟上：Trae CN 扩展目录只有 `dsda56180.quality-center-0.31.1` 与 `-0.31.4`，没有 0.32.0（IDEA 插件目录停在 11-24，与本批无关）。

## T14 计划生命周期：首个验收时部分通过（缺口 1 已被后续提交修复，见文末复确认）

1. **`active` 语义偏宽**（当时的 `e3cf218`）。`refreshUpgradeIndex()` 里 `active: !revertedJson && !supersededJson`，副本实测旧项目刷新后 15/17 个计划 `active=true`，面板会显示“计划历史 · 活动 15 个”，与“只列活动计划”的设计相反；只有 rebase（会写 `superseded.json`）后才收敛为唯一 active。**已在 `3c0dc0c` 修复。**
2. **旧索引不回填**。真实项目 `index.json` 无 `active` 字段，刷新前 `next.plan.history` 为空，面板整块计划历史不渲染。
3. **stale/drift 分支丢历史**。`nextAction.ts` 只在 pending/partial/applied 分支构造 `history`；stale/drift 的 `plan` 对象没有该字段——恰恰在“计划已过期、需要替换”时看不到历史与归属。`html.ts` 有 `n.plan.history &&` 守卫，不会崩，但整块消失。

## T15 差异摘要：通过（可读性待改进）

真实项目 `pom.diff`：`hunks=8`、`totalChanges=97`、`items=8`、`truncated=true`，`stale/drift` 均带 `diffSummary`。但 8 条里有 6 条落在同一行 `line 77`，只显示版本 pin，未按 `patches`/`simple` 属性归并，也未出现 Boot 版本一类条目，可读性弱。

## T16 rebase：通过

副本执行 `upgrade plan . --rebase up-20261127-174138` → 新计划 `up-20261130-144113-reb`，19 候选 / 17 skipped，状态回到 `pending`；其余 16 个旧计划全部 `superseded`，`active` 唯一。MCP 侧 `rebasePlanId` 参数存在，与 reuse/replace 互斥。

## T17 分母与进度：机制通过，口径不符

真实活动计划（旧 schema）：`total=39`、`eligible=22`、`blocked=17`（`skipped` 16 manual + 1 policy-denied），另有 cross-line 5。
因此面板/`quality_next` 给的是 **`0/22 可执行（17 阻塞）`**，而验收文档写的 `0/5 可执行` 无法复现——示例来自“17 个 skipped 曾混在 22 个候选里”的旧快照，当前 plan 里 candidates 与 skipped 本就互斥。

另外 `pendingConfirm`（5 个 cross-line）只出现在 CLI 进度文本，面板的 `meta`/明细/历史行都没单列，`eligible` 仍把 5 个需要人确认的算进“可执行”。

## T18 扫描复用可见化：通过（静态 + 构建）

`QualityViewProvider` 在复用/重扫时分别写 `scanInputNote='输入未变（复用）'` / `重扫中：<改动原因>`，快照带 `scanInputNote`、`scanReused`，面板渲染 `.wz-scan-input`；`sameScanInputs`/`describeInputsChange` 已有断言。受限于 0.32.0 未安装，IDE 内实测未做。

## 复测命令

```powershell
# 自测
npm run verify:all
# 真实计划口径
node -e "const {checkUpgradePlan}=require('./out/upgradePlanFile.js');const c=checkUpgradePlan('D:/Idea_workspace/nfdh-sms-backend-qcverify-20261125-v3');console.log(c.state,c.counts)"
# 旧索引 active 复现（副本）
node -e "const {refreshUpgradeIndex}=require('./out/upgradeEvents.js');console.log(refreshUpgradeIndex(process.env.TEMP+'/qc-lifecycle-check').plans.filter(p=>p.active).length)"
```

## 建议（不改代码，待指派）

1. 发版走 `npm run release`（tag `v0.32.0` + Release 触发 `publish.yml`），并轮询 Open VSX `latest` 变成 0.32.0；随后装 Trae CN 复测 T18/T14 面板。
2. T14：`active` 只保留“最新未回滚计划”（其余按 `pending` 历史折叠）；`history` 在所有 next 分支都带；旧索引在只读路径上现算或回填。
3. T17：`pendingConfirm` 单列（面板与 `status.upgradePlan`），并决定是否从 `eligible` 剔除；同步修正文档 `0/5` 示例。
4. T15：`items` 按 pom 节点/属性归并，避免同一行刷屏。

## 复确认（2026-11-30 15:00，对象 `3c0dc0c`）

复核时 HEAD 已前进到 `3c0dc0c`（另一会话 14:58 已推，`fix(batch4): 旧计划索引收敛单活动计划，差异摘要优先结构/框架/guava`），工作区另有未提交改动（`src/nextAction.ts`、`scripts/verify-upgrade.mjs`），`out/` 已按在研代码编译（14:59）。

| 缺口 | 复确认结论 | 证据 |
| --- | --- | --- |
| 1. 多计划 active | **已修复** | `upgradeEvents.ts:335` 改为 `active = 未回滚 && 未替代 && (pending || partial)`；`:361-371` 对旧索引多 pending/partial 只保留最新一支。真实项目 `1/17 active`（`up-20261127-174138`）；合成两个 `applied` 计划后两者 `active=false`，不再计入“活动” |
| 2. 旧索引无 `active` 不回填 | **仍成立** | `readUpgradeIndex()` 仍是纯读（`:385-387`）；把副本 `index.json` 的 `active/superseded*` 全剥离（等价 0.31.x 索引）后，`next.plan.history` 每项 `active` 为 `undefined`，面板 `activeRows=0`，当前计划不标“当前”。刷新只在 `create/reuse/rebase/apply/revert` 写路径触发，只读面板不会自愈 |
| 3. stale/drift 无 history | **HEAD 未修，在研已修** | HEAD 的 `nextAction.ts` 仍只在 `planInfo` 分支挂 `history`；工作区未提交版本把 `planHistory` 上提到分支外并挂到 empty-plan/stale/drift，`verify-upgrade.mjs` 新增“stale 仍带计划历史”断言。真实 stale 计划在当前 `out/` 上 `history` 已为 17 条、active 1 条 |

补充更正：首轮“15/17 active”结论基于 `e3cf218` 的旧构建，现已被 `3c0dc0c` 推翻；真实项目索引也在 14:55 被一次写路径刷新为 `superseded 14 / reverted 2 / pending 1`。

仍未变化：T17 真实数字 `0/22 可执行（17 阻塞 / 5 需确认）` 与文档 `0/5` 仍不符，`pendingConfirm` 未进面板；发布状态仍停在 `0.28.21`，Trae CN 仍未装 0.32.0。

