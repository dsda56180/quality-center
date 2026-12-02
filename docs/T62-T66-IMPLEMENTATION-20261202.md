# T62–T66 实施与优化记录（2026-12-02）

对象：`quality-center 0.32.20`。本文记录 T62–T66 的实现、验证和每一步的优化判断；设计口径以 `docs/OPTIMIZATION-PLAN.md` §16.21.10 为准，现状归档见 `docs/PROJECT-STATUS.md`。

## 1. 交付结果

| 任务 | 实现 | 验证 |
| --- | --- | --- |
| T62 配置生命周期与前置自检 | `src/releaseGateSetup.ts`：`init/validate/preflight`、`--fix-settings` 显式写设置；CLI 接入 `release-gate init/validate/preflight` | `verify:gate-ux` 覆盖 init 不覆盖、坏 covers 拒绝、preflight 修复；PASS 夹具 preflight `ok=true`、0 blocker |
| T63 CI 一体化 | `src/ciGate.ts`：`build package → scan（onlyFixed=false）→ finalize → gate`；CLI `ci gate`、`finalize`；`integrate --ci github` 生成 workflow | PASS 夹具 `ci gate` 退出 0、`PASS/current`；workflow 生成断言通过 |
| T64 豁免 covers | `ReleaseWaiver.covers`；逐 check 校验；硬检查禁止覆盖；台账按覆盖项分别记 grant/revoke；旧单 check waiverId 保持兼容 | 一条 covers 豁免同时生效 `high` + `jdk-blocked`，写两条 grant；硬检查 covers 直接报错 |
| T65 门禁历史 | `src/releaseGateHistory.ts`：append-only、按证据去重；`release-gate history --limit N --json`；status/面板读取最近 10 条 | 重复 finalize 不重复写；DENY→PASS 可追溯；面板显示最近决策 |
| T66 结果面统一 | `src/releaseGateReport.ts`：统一 evaluation + 14 项修复映射；CLI/MCP/status/面板共用 | `status.releaseGate` 有 `lastDecision/freshness/historyCount`；`--explain` 输出 action/command/owner；MCP 坏配置返回 invalid |

## 2. 每一步的优化分析

### T62：先校验，再预检

- 初版 `preflight` 在配置有错时仍继续检查项目，会把“配置错误”和“项目未准备好”混在一起。现改为配置错误立即返回，只保留配置修复项，减少噪音。
- `preflight` 与 `release-gate` 的时效判断统一走 `currentScanInputs`，避免 status 显示 current、CLI 显示 stale 的口径分裂。
- `--fix-settings` 仍要求显式调用，不把“预检”变成“自动改项目设置”；这是安全边界，不是可优化项。

### T63：修正设计顺序

- 文档初版写的是 `scan → build → finalize`，实测在 PASS 夹具上得到 `DENY`，原因是 Trivy 没有看到 package 产物，`cve-fresh` 判为“未基于构建产物”。
- 正确顺序是 **build package → scan（`onlyFixed=false`）→ finalize → gate**。该顺序同时写入代码注释、CLI 输出、文档和 GitHub Actions 模板。
- `scan` 显式传 `onlyFixed:false`，不依赖项目设置；`failOn:'none'` 保证扫描本身不会提前中断门禁流程。
- CI 不自动修源码、不自动豁免；`WAIVER` 默认仍退出 1，只有显式 `--allow-waiver` 才放行。

### T64：兼容旧台账优先

- 直接把 `covers` 加进 waiverId hash 会让已有台账把所有历史豁免误判为 revoked/granted；因此单 check 仍用原算法，只有附加 check 用派生 ID。
- 每个被覆盖的 check 仍独立校验计数、owner/approver、到期和 evidence，covers 不是“绕过校验”，只是合并登记。
- 面板当前仍打开 `release-gate.json` 原文；结构化多选/下拉/diff 拆为 T67，避免把“配置能写对”与“表单体验”混成一个验收项。

### T65：历史只做观测

- 历史记录不能成为放行证据，因此 `appendReleaseGateHistory` 写失败不影响门禁结论；重复 finalize 用 `decision + basis.inputs + evidence` 去重。
- `STALE` 记录保留 freshness，不进入“最近 PASS”序列；面板只展示最近 10 条，避免把历史当当前结论。

### T66：一套映射，四个结果面

- 评价逻辑抽到 `releaseGateReport.ts` 后，CLI、CI、status 不再各写一套时效判断。
- `--explain` 的修复命令统一带 `quality-center` 前缀，确保复制即可执行；面板复用同一 `explainReleaseChecks` 映射，只做展示，不重新判定。
- MCP `quality_finalize` 在坏配置时返回 `status=invalid` 和 `nextAction`，不会把“本轮收尾成功”误写成“生产准入通过”。

## 3. 验证记录

```text
npm run verify:all
- verify:upgrade 217 通过，0 失败
- verify:release-pass 20 通过，0 失败
- verify:gate-ux 全部断言通过
- verify:panel / release-gate / authorization / e2e / prompt 全部通过
```

真实 PASS 夹具：

```text
node out/cli.js ci gate fixtures/release-pass --json
→ exitCode=0，build → scan → finalize → gate 全部 ok，decision=PASS，freshness=current

node out/cli.js release-gate preflight fixtures/release-pass --json
→ ok=true，0 blocker，0 warning

node out/cli.js status fixtures/release-pass --json
→ releaseGate.lastDecision=PASS，freshness=current
```

## 4. 未纳入本轮

- T67：面板结构化豁免编辑器（check 多选、reasonCode/control 下拉、owner/approver、expiry、证据预览、写前 diff）。
- CI workflow 的 `QC_SHA256` 仍留空；发布 VSIX 后填具体 sha256 才能满足“版本 + 哈希”完全锁定。
