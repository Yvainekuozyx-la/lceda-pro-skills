---
name: lceda-online-edit
description: Use when a user wants to inspect, export, annotate, or safely modify schematics or PCBs in a running JLCEDA Pro / EasyEDA Pro desktop client (嘉立创EDA专业版), including online cloud projects, existing GUI sessions, and desktop CLI connection issues.
---

# LCEDA Pro Online Edit (`lceda-online-edit`)

## Overview

面向 **嘉立创 EDA 专业版 V4.1+ 桌面客户端**（重点覆盖 `ONLINE` 在线云端模式与用户已打开的 GUI 窗口）的原生 CLI 读图、批注与安全改图规范。

**核心原则**：附着现有窗口、先快照后动手、现查文档不猜 API、改图必裹事务或校验一致性屏障、绝不破坏用户未保存工作。**违反细则即是违反原则，时间紧迫不是跳步理由。**

## When to Use / When NOT to Use

- **适用**：
  - 用户已在嘉立创 EDA 专业版桌面客户端（`ONLINE` / `HALF_OFFLINE` / `OFFLINE`）打开了工程，要求 AI 读取电路、导出网表/DRC/截图、在画布上高亮标定坐标或执行安全改图。
  - 在 Windows 终端下稳定驱动 `lceda-pro` CLI 并规避 PowerShell 捕获与命令行长度限制。
- **不适用**：
  - 从零离线生成本地 `.eprj3` 工程目录 → 使用 `easyeda-eprj3`。
  - 执行四阶段深度硬件审板 → 使用 `lceda-pcb-review`（其在线取数环节复用本 Skill 协议）。
  - 浏览器网页版嘉立创 EDA（不支持本地 Bridge 与 CLI 会话）。

## Iron Rules (Non-Negotiable)

1. **严格白名单保护用户窗口**
   - `lceda-pro session close` 对用户手动打开的窗口（`origin: "user"`）**默认直接销毁窗口并丢弃未保存修改**。
   - **只允许关闭 `origin === "cli"` 的会话**；对 `user`、缺失或未知来源的会话**一律禁止**调用 `session close` 或 `session abort`（`lceda-ctl.mjs close` 在代码层强制按白名单拒绝）。
2. **禁止在 PowerShell 中直接赋值或重定向 `lceda-pro` 输出**
   - 在 Windows PowerShell 5.1 等环境下，`$x = & lceda-pro ...` 与 `& lceda-pro ... > out.txt` 往往得到空输出。
   - 统一通过 `node <SKILL>/scripts/lceda-ctl.mjs` 调用（底层用 Node `spawnSync` 捕获 stdout），或在 PowerShell 中显式使用 `| Out-String` / `Start-Process -RedirectStandardOutput`。
3. **禁止猜测 API 签名、枚举与坐标系**
   - 调用任何不确定的 `eda.*` 方法前，必须先跑 `node <SKILL>/scripts/lceda-ctl.mjs doc --class <Class> --method <Method>` 或 `--search <kw>` 核验。
   - 严禁混淆单位：原理图/符号画布单位为 **`0.01 inch`（10 mil）、Y 向上**；PCB/封装单位为 **`mil`**（`TOP=1`, `BOTTOM=2`, `BOARD_OUTLINE=11`）。
4. **改前必存、必快照并验完整性、必确认**
   - 在线工程若处于未保存草稿状态，写操作前必须提醒用户先手动 `Ctrl+S` 保存。
   - 写操作前必须执行 `snapshot` 落盘改前网表/DRC/坐标基线，并确认 `manifest.json` 中 **`baselineComplete === true`**（若命令退出非零或 `SNAPSHOT_INCOMPLETE`，禁止带着残缺基线强行改图）。
   - 向用户输出清晰的 **拟改动清单**（目标文档、改动明细、影响范围、回退方式）；高风险改动（删器件/改网络/移动已布线器件/清布线/改规则/自动布线/重建铺铜）须经用户确认后执行。
5. **激活校验、防中途焦点漂移、事务护栏与一致性屏障**
   - **激活即校验 + 中途防漂移**：切换图页或 PCB 后依次确认 `openDocument` 返回有效 `tabId`、`waitForDocumentReady` 为 `true`、且 `dmt_SelectControl.getCurrentDocumentInfo().uuid === targetUuid` 与 `parentProjectUuid` 匹配；在关键异步读取前后持续复核焦点未漂移；`try/finally` 恢复原焦点后校验并输出 `focusRestore` 结果。
   - **PCB 写操作**：必须启用命令组事务（`invoke --tx-pcb` 或显式 `beginCommandGroup` / 业务结果回读断言 / `commitCommandGroup` / `rollbackCommandGroup`）。使用 `--tx-pcb` 时必须回读实际修改对象并逐项断言，成功后返回 `{ ok: true, verified: true }`，缺任一标志都会回滚。包装器只能校验标志，不能证明调用方真的回读过；若回滚失败必须显式报 `ROLLBACK_FAILED`；若 `invoke` 超时（`REQUEST_TIMEOUT`），编辑器内脚本可能仍在运行，**严禁直接重试写操作**，必须先只读复查真实工程状态。
   - **SCH Source API 写操作**：写后按需检查 `SCH_SourceDocument.waitForPersistReady`（注意云端在线工程可返回 `notApplicable: true`，不能单凭此项证明云端落盘）、`SCH_Document.save()` 及 `SCH_Document.waitForAllDocsConsistent()`（检查 `result?.ok === true`，且仅在原理图编辑器激活时可用）。
   - **多页原理图防漏页**：`SCH_PrimitiveComponent.getAll(undefined, true)` 不会主动加载未打开图页，跨页读取前必须逐页激活并等待就绪。
6. **业务结果二次校验与静态护栏边界**
   - `invoke` 顶层 `ok: true` 只表示 JS 未抛异常，不代表业务成功；脚本内部必须回读校验目标状态并在失败时 `throw`。
   - `lceda-ctl.mjs` 的 `invokeCode()` 公开入口强制执行应用层静态防误操作护栏（无绕过选项）：拦截下单 API、括号下标/解构/别名/反射/Unicode 转义绕过，以及未显式 `--allow-destructive=true` 的删除/清布线/覆写规则 API。该护栏用于防止标准脚本误操作，不替代 OS 级恶意代码沙箱与人工确认。

## Standard Workflows

### Workflow 1: Read-Only Inspect（只读读图 / 定位）

1. **环境体检**：`node <SKILL>/scripts/lceda-ctl.mjs doctor` → 分别确认 CLI 可用、Bridge 已连接、版本满足要求（完整能力需 **`>= 4.1.118`**；工具基础支持版本为 `4.1.94`，对应命令组/DRC/飞线 API 自 `4.1.93` 引入）与当前运行模式（`ONLINE` 不可 `mode switch`）。
2. **发现并附着会话**：`node <SKILL>/scripts/lceda-ctl.mjs sessions` → 锁定目标 `sessionId`（多窗口时先与用户确认）。
3. **只读探查**：`node <SKILL>/scripts/lceda-ctl.mjs inspect --session <id>` → 获取工程元数据、Board 归属、全部图页/PCB、当前激活文档、叠层及当前激活文档器件计数。
4. **按需画布标定（可选）**：用 `mark` 高亮坐标（带 `target.documentUuid` 时会忽略文件中可能已过期的历史 `tabId`，实时核验/激活目标文档并取最新 `tabId` 绘制），结束后用 `unmark` 清理。

### Workflow 2: Safe Online Edit（在线安全改图）

1. 完成 Workflow 1 的 1–3 步；提醒用户先 `Ctrl+S` 保存当前未保存进度。
2. **落盘改前快照**：`node <SKILL>/scripts/lceda-ctl.mjs snapshot --session <id> --out <snapshotDir>`。
3. **现查 API + 出具变更计划**：通过 `doc` 核实签名，列出变更清单，高风险变更获确认后再继续。
4. **独立 `.js` 脚本 + 护栏执行**：写入 `.js` 文件用 `invoke --file`（底层走 `--code-file`），PCB 改图加 `--tx-pcb "<name>"`，脚本内完成业务回读断言。
5. **改后复核与证据汇报**：复跑 DRC、飞线与对比快照，汇报改前 vs 改后实测差异；保持用户 GUI 窗口打开。

## Quick Reference (`scripts/lceda-ctl.mjs`)

`<SKILL>` 默认路径：`~/.agents/skills/lceda-online-edit`

| 任务 | 命令 |
| :--- | :--- |
| 检查 CLI、连接、模式与版本能力 | `node <SKILL>/scripts/lceda-ctl.mjs doctor` |
| 列出全部会话（标出受保护窗口） | `node <SKILL>/scripts/lceda-ctl.mjs sessions` |
| 现查编辑器静态 API / 格式文档 | `node <SKILL>/scripts/lceda-ctl.mjs doc --search <kw>` 或 `--class <C> --method <M>` |
| 只读探查工程与当前文档状态 | `node <SKILL>/scripts/lceda-ctl.mjs inspect --session <id>` |
| 落盘改前基线快照（非审板包） | `node <SKILL>/scripts/lceda-ctl.mjs snapshot --session <id> --out <dir>` |
| 执行自定义脚本（内置静态护栏） | `node <SKILL>/scripts/lceda-ctl.mjs invoke --session <id> --file <op.js> --args '{"k":"v"}'` |
| 带 PCB 原子事务执行改图脚本 | `node <SKILL>/scripts/lceda-ctl.mjs invoke --session <id> --file <op.js> --tx-pcb "move-R5"` |
| 画布高亮标定 / 清除标定 | `node <SKILL>/scripts/lceda-ctl.mjs mark --session <id> --file <m.json>` / `unmark --session <id>` |
| 仅关闭 `origin: "cli"` 会话 | `node <SKILL>/scripts/lceda-ctl.mjs close --session <id> --destroy` |

> 注意：`snapshot` 输出的是改图对比基线（`schema: lceda-online-snapshot/1`），不等同于 `lceda-pcb-review` 的审板数据包（`schema: lceda-review-bundle/2`），两者不可互换传入审计器。

## Rationalization Table & Red Flags

| 常见偷懒借口 | 真实后果与硬性要求 |
| :--- | :--- |
| “赶时间，改一颗电阻跳过快照直接改” | 在线云端工程无本地 Git，改错难对照还原。改前必须先提示保存并跑 `snapshot`。 |
| “改完顺手 `session close` 帮用户关会话” | 非 `cli` 来源窗口被关闭会直接销毁 GUI 并丢稿；严格白名单仅允许关闭 `origin === "cli"`。 |
| “`invoke` 超时了，我再重试跑一遍写脚本” | 超时后编辑器内脚本仍在后台执行，盲目重试会造成重复放置/错位。必须先只读核查真实状态。 |
| “`invoke` 返回 `ok: true`，肯定改成功了” | `ok: true` 只代表没抛异常。必须在脚本内复读器件/网络/DRC 校验业务结果。 |
| “用动态属性拼接方法名图省事” | 静态护栏会拒绝无法确定目标的动态派发，所有 `eda.*` 调用必须显式写出真实方法名。 |

**红旗警报（出现任意一条立即 STOP 修正）**：
- 尝试关闭 `origin !== "cli"` 的会话
- 忽略 `waitForDocumentReady` / `getCurrentDocumentInfo().uuid` / `waitForAllDocsConsistent().ok` 的返回值继续操作
- 未确认保存与快照即写工程，或 `invoke` 超时后未检查状态直接重试写操作
- 尝试调用任何自动下单 API

## Deep Reference

完整 API 签名、版本引入矩阵、坐标系、事务回滚细节、在线模式限制与排错表，按需查阅 [references/cli-and-api-cheatsheet.md](references/cli-and-api-cheatsheet.md)。
