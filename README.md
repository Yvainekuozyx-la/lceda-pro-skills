<div align="center">

# lceda-pro-skills

[English](README.en.md) · [工程速查](lceda-pcb-review/references/engineering.md) · [更新日志](CHANGELOG.md)

**嘉立创 EDA 专业版（JLCEDA Pro / EasyEDA Pro V4.1+）AI Agent Skills**

*Safe desktop CLI editing & 4-stage schematic/PCB deep review SOP for Antigravity, Codex & Claude Code*

[![JLCEDA Pro](https://img.shields.io/badge/JLCEDA_Pro-%3E%3D_4.1.94_(Full_4.1.118%2B)-2563EB)](#环境要求与安装)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D_18-339933?logo=node.js&logoColor=white)](#环境要求与安装)
[![Tests](https://img.shields.io/badge/Unit_Tests-91%2F91_Passing-16A34A)](#运行单元测试)
[![Agents](https://img.shields.io/badge/Skills-Antigravity_%C2%B7_Codex_%C2%B7_Claude_Code-7C3AED)](#安装与触发示例)
[![License: MIT](https://img.shields.io/badge/License-MIT-F59E0B)](LICENSE)

</div>

## 多页审板与物理复核

支持同一原理图跨页复算、镜像和多单元核对。新增 PDF 表格提取、实心铺铜投影和阻抗输入导出。官方求解仍须单独执行。[配置与证据边界](lceda-pcb-review/references/engineering.md)

## 网表初审与分支测量

只有 JLCEDA 格式的原理图网表时，运行 `node lceda-pcb-review/scripts/enet-review.mjs board.enet fresh.json`。可检查重复位号、接线冲突、相似电源名和 LED 串联候选。完整工程另可核对焊盘、比较同一差分对的多组端点、定位同层直线最小铜边间距。[参数、限制和参考项目](lceda-pcb-review/references/engineering.md)

## 独立符号与静态网表

[按速查手册采集](lceda-pcb-review/references/engineering.md)可通过客户端按来源 UUID 读取独立符号，从同一原理图各页的引脚坐标、导线和端口重算网络。报告分列接线匹配、明确 NC 和待复核项。真实工程回放中，73 个有手册记录的引脚有 53 个接线匹配、10 个明确 NC、10 个需复核。库覆盖位号不等于已核实型号或功能。

## 客户端与离线交叉验证

反重力用户可在空白对话输入 `/lceda` 检查是否显示新版简介。[刷新与核对步骤](lceda-pcb-review/references/engineering.md#反重力更新后如何确认生效)

V3 支持封装内焊盘、底层镜像与画布原点。运行 [客户端复核](lceda-pcb-review/references/engineering.md) 对比离线包与桌面采集。三块实板设计共 379 个焊盘，最大单轴差 0.05 mil。真实客户端工程副本验证了事务回滚、提交和恢复。机贴方式未明确、缺独立校准或人工生产凭据时继续拦截。

## 交互式审板报告

[使用步骤](lceda-pcb-review/references/engineering.md#交互审板) · [合成参数示例](lceda-pcb-review/references/review.example.json)

新增本地 HTML 板图、筛选定位、勾选导出和改版对比。按需求核对引脚与上下拉，估算 MOS 工况和降额，检查回流孔、差分线、换流环路与机构空间。需要工程参数和人工复核。

## 工程复核升级

[中文速查](lceda-pcb-review/references/engineering.md) · [English quick reference](lceda-pcb-review/references/engineering.en.md)

支持 V3 .epro2 离线导入（Python 3.9+ 和 Node）、按板三方网表比对、逐脚证据核查、电源路径与预算、模拟估算、替代件初筛和版本差异。采集须用空目录。离线数据不能证明客户端 DRC 或贴装方向正确。旧 SMT 报告请带 --rules 重跑，入库新增文件摘要、型号及人工确认核验。--tx-pcb 脚本回读断言后必须返回 `{ok:true, verified:true}`。

实测覆盖 ESP32-S3 归档、CD4060 客户端采集和 PD 板送厂文件。官方预览只验证偏差与拦截，生产确认成功路径使用模拟凭据。

---

## English Summary

**`lceda-pro-skills`** provides two production-focused **AI Agent Skills** for **JLCEDA Pro / EasyEDA Pro (V4.1+)** compatible with **Antigravity**, **Codex**, **Claude Code**, and any agent supporting the `~/.agents/skills/` convention:

- **`lceda-online-edit`** — Native desktop CLI inspect, canvas annotation, and safe editing guardrails for JLCEDA Pro (`origin === "cli"` session whitelist, pre-edit `lceda-online-snapshot/1` baseline with `baselineComplete`, mid-capture focus-drift detection, atomic PCB `--tx-pcb` command-group transactions with rollback, application-layer static safety checks, and Windows PowerShell stdout capture compatibility).
- **`lceda-pcb-review`** — Evidence-driven **4-stage schematic & PCB review SOP** supporting both live desktop extraction (`DMT_Board` multi-board mapping) and standalone offline `.eprj3` / `.esch2` / `.epcb2` V3 log parsing (`|||` & keyed `PAD_NET`), five-state cross-verified completeness gating, deterministic mechanical audit (bidirectional SCH↔PCB diff, duplicate/cross-device refdes, USB Type-C connector CC/5.1 kΩ Rd, I2C pull-ups, copper track & arc DFM, JLCPCB 2/4/6-layer baselines with honest `UNVERIFIED` for 8+ layers), Datasheet pin-by-pin matrix skeleton, Layout/SI/PI/Thermal/DFM checklists, and target-verified `markers/<board-key>.json` canvas highlighting.

---

## 解决什么痛点？

| 常见 AI 裸操作风险 | 本套 Skill 的工程护栏 |
| :--- | :--- |
| 随手调用 `session close` 直接销毁用户 GUI 窗口、丢失未保存改动 | 严格白名单，仅允许关闭 `origin === "cli"` 会话，绝不触碰用户手动打开的窗口 |
| Windows PowerShell 5.1 直接捕获 `lceda-pro` 输出得到空字符串 | 底层通过 Node `spawnSync` 调用 CLI，彻底规避 PowerShell 重定向空输出问题 |
| 改图出错半途中断，画布残留脏走线/脏过孔 | `--tx-pcb` 包裹 PCB 命令组事务，抛错或业务返回 `false` 均自动回滚并显式报错 |
| 缺飞线/未跑完 DRC/缺网表时 AI 仍误判“可以投板” | 五态证据交叉防伪门控：不盲信元数据，实查文件存在性、`pcbCount`、DRC 自洽性与飞线分页完整性 |
| 仅凭单张截图或经验猜芯片引脚，直接放行导致烧板 | 强制四阶段 SOP（机械预检 → 原厂 Datasheet 逐脚核对 → 双证据 Layout/SI/PI/DFM → 分级报告） |

---

## 核心能力速览

### 1. `lceda-online-edit`（在线读图、批注与安全改图）
- **保护用户 GUI 会话**：`close` 命令强制校验 `origin === "cli"`，杜绝误关用户窗口或重复 `sessionId` 歧义。
- **改前快照与完整性门控**：落盘 `lceda-online-snapshot/1` 基线并输出 `baselineComplete` 状态。
- **激活校验与中途焦点防漂移**：切换文档后校验 `tabId`、`waitForDocumentReady` 与 `uuid`，关键异步步骤前后持续执行 `__assertStillActive()` 并显式回报 `focusRestore`。
- **PCB 原子事务与一致性屏障**：支持 `--tx-pcb` 命令组事务（业务失败、提交失败、回滚失败显式上报），配合 SCH `waitForAllDocsConsistent()` 一致性屏障。
- **应用层静态护栏**：公开入口 `invokeCode()` 无绕过参数，拦截下单 API、动态属性/Unicode 转义/解构/反射绕过，以及未显式授权的破坏性 API。
- **画布高亮标定**：`mark` / `unmark` 支持按 `target.documentUuid` 实时解析最新 `tabId`，不依赖可能过期的历史 `tabId`。

### 2. `lceda-pcb-review`（四阶段深度审板 SOP）
- **双源采集（`lceda-review-bundle/2`）**：
  - **在线模式**：通过 `DMT_Board.getAllBoardsInfo()` 建立多板与所属原理图映射，逐页/逐板隔离采集，追踪逐器件封装焊盘失败数（`padFetchSummary`）。
  - **离线模式**：独立只读解析 `.eprj3` / `.esch2` / `.epcb2` V3 增量日志（严格区分官方删除 `||""` / 带尾随 `|` 的 `|||` 空记录与截断损坏行 `||`），完整保留同编号多物理焊盘冲突 `physicalPads`。
- **五态证据交叉防伪门控**：核验真实文件存在性、`meta.schema`、`meta.pcbCount`、SCH DRC 状态、PCB DRC `state`/`totalCount`/`violations` 一致性及飞线 `total`/`hasMore`/`items` 一致性。
- **确定性机械预检（Stage 1）**：
  - 双向 SCH↔PCB 差异、重复位号与跨型号冲突、PCB 端 `anomalies` 消费；
  - USB Type-C 连接器角色限定 CC 检查与无源 Sink `5.1 kΩ` Rd 阻值核验；
  - I2C 上拉电阻阻值检查（区分毫欧 `4m7` 与兆欧 `4M7`）；
  - 铜层走线与圆弧 DFM、嘉立创 2/4/6 层三档工艺基线（`0.15/0.25 mm` 过孔归为经济档 `P1` 而非无法制造的 `P0`，8+ 层与未知叠层诚实标为 `UNVERIFIED`）；
  - 违规坐标精准对齐最差（最小尺寸）图元，路径穿越防护（`assertPathWithin`），复用输出目录前自动清理旧 `markers/*.json`。
- **Datasheet 逐脚矩阵与报告模板（Stage 2–4）**：生成 `datasheet-pin-matrix-skeleton.md`、分级 Markdown/JSON 报告及按板隔离的 `markers/<board-key>.json`（仅附 `projectUuid` / `documentUuid`）。

---

## SMT 送厂文件核对

准备送厂时，用同一版本的 BOM、CPL 和审查包逐板核对。支持 UTF-8 和带 BOM 的 UTF-16LE，支持逗号或制表符分列。脚本会展开合并位号，检查数量、重复、缺件、LCSC 料号、贴片面、中心坐标及旋转角。

以下为单板示例。在仓库根目录运行，多板时使用目标板自己的原理图网表。首次可省略 `--rules rules.json` 获取待核实清单。

```bash
node lceda-pcb-review/scripts/audit-smt.mjs --board bundle/boards/01-PCB1 --sch bundle/sch-netlist.json --bom BOM.csv --cpl CPL.csv --rules rules.json
```

支持 R1-R5 等升序范围和分号表格。追加 `--library library.json --checklist review.md` 可复用已核实的旋转基准并生成逐位号 Markdown 清单。视觉 Agent 对照 PCB、手册与贴片预览，缺证据时保留待确认。库由使用者维护，未附工厂全量数据。清单文件须使用新文件名。

按 [SMT 指南](lceda-pcb-review/references/smt.md) 配置排除项和校准依据。退出码 0 表示文件对齐，1 表示存在差异或待核实项，2 表示输入不可用。即使返回 `FILES_ALIGNED`，仍需在贴片预览中核对 Pin 1、极性和底面方向。仅裸板审查可跳过此项。

### 从预览到生产确认

按 [官方零度依据和实操示例](lceda-pcb-review/references/placement.md) 记录包装信息和图像位置。视觉 Agent 读图，脚本对比中心偏差及 1 脚象限。普通预览只筛查问题。工程确认资料、完整逐位号清单、原始审计和同版人工确认凭据都齐全时可导出下一版旋转库。

```bash
node lceda-pcb-review/scripts/review-placement.mjs --audit audit.json --evidence evidence.json --save next.json
```

## 环境要求与安装

- **Node.js**：`>= 18`（使用内置 `node:test` 运行回归测试）
- **嘉立创 EDA 专业版桌面客户端**：
  - 基础 API（命令组 / DRC / 飞线 / 叠层）：`>= 4.1.94`
  - 完整能力（重叠检测 / 文档一致性屏障）：`>= 4.1.118`

### 安装与触发示例

将两个 Skill 目录复制到你的 Agent Skills 目录（默认 `~/.agents/skills/`；如使用 Claude Code 专属目录，可替换为 `~/.claude/skills/`）：

**macOS / Linux：**
```bash
git clone https://github.com/Yvainekuozyx-la/lceda-pro-skills.git
mkdir -p ~/.agents/skills
cp -r lceda-pro-skills/lceda-online-edit ~/.agents/skills/
cp -r lceda-pro-skills/lceda-pcb-review ~/.agents/skills/
```

**Windows PowerShell：**
```powershell
git clone https://github.com/Yvainekuozyx-la/lceda-pro-skills.git
New-Item -ItemType Directory -Force -Path "$HOME\.agents\skills" | Out-Null
Copy-Item -Recurse -Force .\lceda-pro-skills\lceda-online-edit "$HOME\.agents\skills\"
Copy-Item -Recurse -Force .\lceda-pro-skills\lceda-pcb-review "$HOME\.agents\skills\"
```

**安装后直接对 AI 说（自然语言触发示例）：**
- *“检查我当前打开的嘉立创 EDA 工程，列出全部板卡和原理图页，不要改图、不要关窗口。”*
- *“帮我对这块 PCB 做投板前四阶段深度审板，按嘉立创 2 层经济工艺检查，列出 BLOCKER/P0/P1。”*
- *“在改图前先做快照，然后把我要改的走线包进 PCB 原子事务里执行，完成后复核。”*
- *“把审计出来的 P0/P1 问题坐标高亮标定到当前 PCB 画布上。”*

---

## 真机实测输出示例

以下摘自 **`JLCEDA Pro 4.1.128.eafc08c8`** 无头 CLI 会话对多器件工程 `blink.eprj3`（`J1`、`R1`、`D1`、6 焊盘、9 段走线、2 过孔）执行 `extract-bundle` + `audit-bundle` 后的真实 Stage 1 输出：

```markdown
# Stage 1 确定性机械审计摘要 — blink

- **Run ID**：`00b9919e-70a3-4a86-9ebc-fbd6f4b343a5` | **来源**：`online-cli` | **范围**：`full` | **工艺基线**：`jlc-basic`（JLCPCB public capabilities (standard FR4 1oz), 2026-12）
- **统计**：原理图页 `1/1` | 器件 `3` | 网络 `3` | 关键 IC `0` | 已审 PCB `1/1`
- **分级计数**：`BLOCKER: 0` | `P0: 1` | `P1: 0` | `P2: 0` | `INFO: 1`
- **Stage 1 预检结论**：**`BLOCKED`**

## 各板卡独立结论

| 板卡名称 | Board UUID | 铜层 | 状态 | BLOCKER | P0 | P1 | 结论 |
| :--- | :--- | :--- | :--- | ---: | ---: | ---: | :--- |
| PCB1 | `d7d7a08e0a7f1c51` | 2 | COMPLETE | 0 | 1 | 0 | `BLOCKED` |

### [INFO-01] (INFO / SMT_BOM / MISSING_LCSC_PART / 置信度:HIGH) 3 个拟贴装 BOM 器件缺少 LCSC 料号
- **证据锚点**：D1, J1, R1

### [P0-02] (P0 / PCB_DRC / PCB_DRC_VIOLATIONS / 置信度:HIGH) [PCB1] PCB DRC 存在 1 项违规
- **证据锚点**：pcb-drc.json: totalCount=1, violations=1, groups=[...{"name":"Netlist Error","count":1}]
```

同时在 `FullSmokeBoard.eprj3` 上完成 `--tx-pcb` **真实原子事务提交 + 双路径回滚**实测：
- **提交**：成功创建并持久化 2 铜线 + 2 过孔 + 2 焊盘（`committed: true`）。
- **抛错回滚 & `return false` 回滚**：组内已创建图元后抛错或返回 `false`（触发 `TX_BUSINESS_FAILURE`），回读确认精确回到先前 2 线 2 孔 2 焊盘，零脏残留。
- **DFM 分级与画布标定**：正确将 `6/9.8 mil`（约 `0.15/0.25 mm`）过孔归为 `P1` 经济档、`4 mil` 过孔与 `2.5 mil` 铜线归为 `P0`，并将 7 个真实问题坐标实时绘制到画布后清除。

---

## 快速命令行参考

```bash
# 1. 环境体检与会话列表
node ~/.agents/skills/lceda-online-edit/scripts/lceda-ctl.mjs doctor
node ~/.agents/skills/lceda-online-edit/scripts/lceda-ctl.mjs sessions

# 2. 在线全量采集审查包（纯只读）
node ~/.agents/skills/lceda-pcb-review/scripts/extract-bundle.mjs --session <sessionId> --out ./review-bundle

# 3. 离线 .eprj3 目录只读采集
node ~/.agents/skills/lceda-pcb-review/scripts/extract-bundle.mjs --eprj3 <projectDir> --out ./review-bundle

# 4. 运行确定性机械审计
node ~/.agents/skills/lceda-pcb-review/scripts/audit-bundle.mjs --bundle ./review-bundle --out ./audit --layers 2 --profile jlc-basic

# 5. 按目标 UUID 高亮标定 / 清除标定
node ~/.agents/skills/lceda-online-edit/scripts/lceda-ctl.mjs mark --session <sessionId> --file ./audit/markers/<board-key>.json
node ~/.agents/skills/lceda-online-edit/scripts/lceda-ctl.mjs unmark --session <sessionId>
```

---

## 目录结构

```text
lceda-pro-skills/
├── lceda-online-edit/
│   ├── SKILL.md
│   ├── references/
│   │   └── cli-and-api-cheatsheet.md
│   ├── scripts/
│   │   └── lceda-ctl.mjs
│   └── test/
│       └── lceda-ctl.test.mjs
└── lceda-pcb-review/
    ├── SKILL.md
    ├── references/
    │   ├── datasheet-pin-checklist.md
    │   ├── layout-si-pi-dfm-jlc.md
    │   ├── engineering.md / engineering.en.md
    │   ├── placement.md
    │   ├── smt.md
    │   └── report-template.md
    ├── scripts/
    │   ├── design-review.mjs / review-html.mjs
    │   ├── board-checks.mjs / enet-review.mjs
    │   ├── check-client.mjs
    │   ├── engineering.mjs / pin-evidence.mjs / import-epro2.py
    │   ├── extract-bundle.mjs
    │   ├── review-placement.mjs
    │   ├── audit-smt.mjs
    │   └── audit-bundle.mjs
    └── test/
        ├── engineering.test.mjs / import_epro2_test.py
        ├── smt.test.mjs
        └── review-pipeline.test.mjs
```

---

## 运行单元测试

```bash
node --test lceda-online-edit/test/lceda-ctl.test.mjs lceda-pcb-review/test/review-pipeline.test.mjs lceda-pcb-review/test/smt.test.mjs lceda-pcb-review/test/engineering.test.mjs lceda-pcb-review/test/design-review.test.mjs
python lceda-pcb-review/test/import_epro2_test.py
```

---

## 验证状态矩阵

| 验证维度 | 状态 | 说明 |
| :--- | :---: | :--- |
| 单元测试与对抗回归（Node 87 + Python 4） | **✅ 已实测通过（91/91）** | 覆盖 SMT 编码、位号、数量、料号、位置与角度、静态护栏绕过、焦点漂移、五态证据防伪、多物理焊盘冲突、V3 `\|\|\|` 与截断行区分、8 层/未知叠层、圆弧 DFM、Type-C CC/Rd、路径穿越阻断与旧 Marker 清理 |
| 基础真机无头链路（`SmokeBoard`） | **✅ 已实测通过** | `JLCEDA Pro 4.1.128.eafc08c8`（`HALF_OFFLINE`）：`doc` → `doctor` → `sessions` → `inspect` → `snapshot`（`baselineComplete: true` + 双截图）→ `extract-bundle` → `audit-bundle` → `mark`/`unmark` → `close --destroy` |
| PCB 原子事务与双路径回滚（`FullSmokeBoard`） | **✅ 已实测通过** | 提交 2 线 2 孔 2 焊盘；抛错与 `return false` 双路径回滚后精确保持原状；`0.15/0.25 mm` 过孔分级与 7 坐标画布标定通过 |
| 多器件带封装焊盘审板（`blink.eprj3`） | **✅ 已实测通过** | 在线 `schNetlist`/`pcbNetlist` 6 脚零差异、`componentPads` 6/6 `COMPLETE`、`schConsistent`/`schDrc`/`pcbDrc`/`ratlines` 全 `COMPLETE`；离线 `.epcb2` 正确解码 `PAD_NET`（`parseErrorCount: 0`） |
| 真实 `ONLINE` 云端模式工程联调 | **⏳ 待进一步验证** | 当前真机实测均在 `HALF_OFFLINE` 无头 CLI 会话下完成，尚未接入真实 `ONLINE` 云端工程 |
| 复杂多板（2+ 块 PCB 含独立子原理图）真机实测 | **⏳ 待进一步验证** | 多板映射与隔离逻辑已通过单元测试，待真实多板工程复测 |

---

## License

[MIT](LICENSE)
