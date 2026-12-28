---
name: lceda-pcb-review
description: 嘉立创专业版审板、V3 焊盘与客户端比对、BOM/CPL 原点核查。Use when reviewing JLCEDA Pro / EasyEDA Pro schematics or PCBs, checking circuit connections, pinouts, PCB layout, SI/PI, thermal design, DFM, SMT, BOM/CPL 位号、料号、坐标和贴片方向, or fabrication readiness, including online projects and offline .eprj3 folders, .epro2 V3 packages, power budgets, analog checks and incremental review.
---

# LCEDA Pro Schematic & PCB Deep Review (`lceda-pcb-review`)

多页先核对页清单和符号单元。按速查配置 datasheet-pins.py 和 --pdf，冲突须核对型号后缀与封装。只有确认轮廓和走线单位后才设置 fillScale。读取 impedance.json 后用官方工具核对实际叠层，禁用示例结果替代本板求解。

## Engineering workflow / 工程复核

仅有 JLCEDA .enet 时先用 enet-review.mjs 做原理图初审，标明缺少 PCB、装配及手册证据。完整工程用 design-review.mjs。核对 LED 每条独立串联支路，勿从网络名推定极性或自动合并电源。对 Type-C 等多端口先确认每组真实脚号，再按速查填 pairs.alternates。逐组列出端点、平面差、过孔数和投影假设。勿将几何测量解释为阻抗、时延或工厂放行。

同一原理图优先按速查执行 pin-evidence.mjs，给 design-review.mjs 传 --evidence。独立库必须从客户端按来源 UUID 读取。不得把项目内嵌符号或复制的 SCH 网表作为外部证据。逐项报告手册覆盖、接线匹配、明确 NC、冲突和未验证项。多网络标签检查是否为设计意图，NC 核对手册允许状态。

先读 [中文速查](references/engineering.md) 或 [English guide](references/engineering.en.md)。每次采集用空目录。遇到 .epro2 先用 import-epro2.py。正常运行原有四阶段，再按板用 engineering.mjs 交叉核对独立静态网表、客户端 SCH 和 PCB。保留所有冲突、未验证项、模型输入及来源。引脚与替代件需要确切型号、原厂页和库定义。对有依据的电源和模拟电路计算并报告假设。改版时传 --previous，重新检查全板。禁止用补充报告、自动分组或预览消除主报告阻塞。入库先读 [凭据规则](references/placement.md)。

## 客户端复核 / Client check

已获得同版 V3 文件和桌面采集时，按 [工程速查](references/engineering.md) 运行 check-client.mjs。先核对板 UUID、位号、网络、各焊盘及面别，再用客户端包运行 audit-bundle.mjs。PLACEMENT_MATCH 不包含走线、DRC 或工厂方向核准。audit-smt.mjs 可加 --offline 检查画布原点，保留 SMD=No 与 Mid/Ref 差异，禁止从导出表反推入库。

## 四阶段交互报告 / Interactive review

1. 先采集同版证据并运行 audit-bundle 和 SMT 专项。按需求记录功能是否必需，未知时留空。
2. 读 [工程速查](references/engineering.md) 并按 [示例](references/review.example.json) 创建项目独立 spec。示例数字均为合成值。按手册记录型号、页码、脚号、推荐范围与使用条件。分别列出供电、切换、复位和异常工况。所有假设电压均需注明，不能由当前网名推断。保留原厂引脚表和无法验证的项目。
3. 核对电源换流环路、回流孔、参考面、差分分支与机构空间。缺铺铜、模型或端点数据应列为待核。几何估算不能替代电磁或三维验证。
4. 完整审板时运行 scripts/design-review.mjs 生成本地交互报告。随附主报告、装配结论和手册来源。改版传 --previous，并复查完整工程。禁止上传含工程的 HTML 和 JSON，除非用户明确要求分享。

## Overview

面向 **嘉立创 EDA 专业版（JLCEDA Pro / EasyEDA Pro）** 原理图与 PCB 的**证据驱动四阶段深度审板 SOP**，覆盖多页原理图与多 PCB 隔离采集、确定性机械预检、核心 IC 原厂 Datasheet 逐脚核对，以及 Layout / SI / PI / Thermal / 嘉立创 DFM 审查。

**核心原则**：先采集完整、可追溯的结构化证据包，再逐脚核对原厂 Datasheet 与物理布局，最后按证据锚点分级出具结论。**任何关键证据缺失、DRC 不完整或核心器件缺原厂手册时，一律判定为 `BLOCKED`，绝不给出投板放行结论；违反细则即是违反原则。**

## When to Use / Collaboration Boundaries

- **适用**：投板前终审、原理图电气与网表审查、多 PCB 工程逐板审查、核心 IC 引脚核对、Layout/SI/PI/Thermal 与嘉立创 PCB/SMT 可制造性审查。
- **协作分工**：
  - 在线桌面客户端连接、会话发现、保护用户窗口与画布高亮标定 → **REQUIRED SUB-SKILL**: `lceda-online-edit`（审板全程只读不改图、绝不关闭非 `cli` 来源窗口）。
  - 离线 `.eprj3` 工程目录 → `extract-bundle.mjs --eprj3 <dir>` 可独立只读解析（不强制依赖 `lceda-online-edit`），亦可衔接 `easyeda-eprj3` 校验工具。

## Mandatory Four-Stage Review SOP

必须按顺序完成全部四阶段，**禁止跳步**：

### Stage 1: 结构化数据采集与确定性机械预检

1. **提取标准化审查包（`schema: lceda-review-bundle/2`）**：
   - 在线桌面客户端模式（通过 `DMT_Board.getAllBoardsInfo()` 建立多板与所属原理图关系，逐页/逐板激活验证并在采集中途持续监测防焦点漂移，分目录输出 `boards/<board-key>/`）：
     `node <SKILL>/scripts/extract-bundle.mjs --session <id> --out <workDir>/review-bundle`
   - 离线 `.eprj3` 工程目录模式（基于 V3 增量日志归并解码与 `TPadNetWire` 解析，截断记录按损坏降级处理）：
     `node <SKILL>/scripts/extract-bundle.mjs --eprj3 <projectDir> --out <workDir>/review-bundle`
2. **运行确定性机械审计引擎**：
   - 全工程整板投产审计（默认 `--scope full`，逐板生成独立结论与汇总最严结论）：
     `node <SKILL>/scripts/audit-bundle.mjs --bundle <workDir>/review-bundle --out <workDir>/audit [--layers 2|4|6] [--profile jlc-basic|jlc-advanced] [--board <uuid|name>]`
   - 仅原理图阶段评审（显式 `--scope sch-only`，禁止作为整板投产放行结论）：
     `node <SKILL>/scripts/audit-bundle.mjs --bundle <workDir>/review-bundle --out <workDir>/audit --scope sch-only`
   - 产物：`mechanical-audit.json`、`mechanical-audit.md`、`datasheet-pin-matrix-skeleton.md`、以及按板输出带目标 UUID 元数据的 `markers/<board-key>.json` 与 `markers/<board-key>-detail.json`。
3. **Stage 1 五态证据完整性门控**：
   - 严格区分 **`BLOCKER（验证阻塞 / 证据缺失）`** 与 **`P0（已证实电路或制造致命缺陷）`**。
   - 整板审查要求 `schPages`、`schNetlist`、`schDrc` 与每块目标板的 `boardReady`、`pcbNetlist`、`pcbDrc`（仅 `state === "passed" && failedItems === 0 && totalCount === 0` 合格，`checking` / `notChecked` / `incomplete` / 未知状态一律阻塞）、`ratlines`（必须分页完整且数量为 `0`）全部为 `COMPLETE`。任一缺失或失败即锁定 **`BLOCKED`**。

#### Stage 1 独立检查项 · SMT 送厂文件

涉及代贴、BOM/CPL 检查或含贴片的投产评审时，逐板按 [SMT 文件核对](references/smt.md) 运行 `scripts/audit-smt.mjs`。单独查文件只出专项结果。裸板、纯手焊或仅原理图时记为不适用。装配范围未知时明确列为未评估。

### Stage 2: 核心 IC 的 Datasheet 逐脚核对（Pin-by-Pin）

1. 打开 `datasheet-pin-matrix-skeleton.md`，覆盖全部核心器件（MCU/SoC、DCDC/LDO/PMIC、USB/Type-C/PD 控制器、通信收发器、传感器、运放/ADC/基准、晶振、功率驱动）。
2. 对照**原厂 Datasheet** 逐脚填写矩阵（记录手册版本、页码/表格号）：
   `Pin# | Pin Name (Datasheet) | Pin Name (SCH) | Connected Net | Spec Requirement | 实测连接判断 | Status`
3. **零幻觉与未核实标注铁律**：
   - 严禁凭记忆或“同类芯片常规经验”编造引脚号、耐压、Strap 电平、内部 Rd 或 EPAD/TAB 定义。
   - **统一阻塞标准**：凡缺失原厂手册的核心器件，全脚必须保持 **`UNVERIFIED`** 且直接产生 **`BLOCKER`（投板阻塞，`BLOCKED`）**——除非用户明确将该器件设为 DNP 不贴片且已核实封装焊盘空置不会造成电源/总线短路。
4. 器件大类核查要点与计算公式 → 查阅 [references/datasheet-pin-checklist.md](references/datasheet-pin-checklist.md)。

### Stage 3: Layout / SI / PI / Thermal / DFM 双证据审查

结合每块板的 `pcb-geometry.json`（含封装级焊盘 `componentPads`）、`stackup.json`、`rules.json`、`ratlines.json` 与高清截图交叉核查（禁止单凭截图或单凭文本下结论）：
- **PI 与 Thermal**：封装焊盘级去耦回路与地过孔、DC-DC 热环路与反馈隔离、电源线宽载流与铜厚/温升条件核算、LDO/功率器件散热。
- **SI 与 EMC**：参考平面连续性与跨分割、差分对长度差/叠层阻抗/换层对称回流地孔、晶振包地与 RF 模块原厂净空规范。
- **嘉立创 DFM / SMT 三层分级**：区分 **超选定工艺制造能力（P0）**、**超经济/免费工艺需特殊选项或加价（P1）**、**低于内部设计裕量建议（P2）**，并核对阻焊桥、热焊盘、极性丝印、LCSC 料号与结构干涉。
- 详细工艺与检查清单 → 查阅 [references/layout-si-pi-dfm-jlc.md](references/layout-si-pi-dfm-jlc.md)。

涉及代贴时按 [方向复核](references/smt.md) 核对实际贴片预览，按 checklist 逐位号执行 [AI 视觉复核](references/smt.md#ai-视觉复核)，打开实际图像、原厂图和装配预览并记录可见依据。按 [零度与工程确认](references/placement.md) 采集图像标记并运行 scripts/review-placement.mjs。分开报告预览与工程确认，仅凭实际人工确认填写 confirmed、reviewer 和 reviewedRevision，禁止代签。使用 --checklist 输出独立 Markdown 清单，--library 指定已核实旋转记录。

### Stage 4: 分级交付报告与目标核验画布标定

含代贴时将 SMT 文件缺失、冲突、未核实项及未完成方向复核计入 BLOCKER，锁定本次含贴片交付为 BLOCKED。可另列裸板判断。单独的机械审计和文件对齐均不能签发投产 PASS。

1. 严格按 [references/report-template.md](references/report-template.md) 输出报告，区分 `BLOCKER` / `P0` / `P1` / `P2` / `INFO`，每条问题必带 **证据锚点、置信度、机理与量化依据、改法、验证方式**。
2. 给出唯一明确的整板投板结论三态：
   - **`BLOCKED`**：存在任意 `BLOCKER`（证据/DRC 不完整、多 PCB 漏板、核心 IC 缺原厂 Datasheet）或任意已证实 `P0`。
   - **`CONDITIONAL`**：零 `BLOCKER`、零 `P0` 且核心 IC 100% 核对完成，存在需人工权衡确认的 `P1`/`P2`。
   - **`PASS`**：零 `BLOCKER`、零 `P0`、零未闭环 `P1`，全工程所有页与所有目标板均通过完整审查。
3. **可选画布标定（只标不改）**：将 `markers/<board-key>.json`（仅附带 `projectUuid` 与 `documentUuid` 校验头，不固化易过期的历史 `tabId`；调用 `lceda-online-edit` 的 `mark` 时实时核验激活并获取最新 `tabId`）高亮标出坐标。

## Quick Reference

`<SKILL>` 默认路径：`~/.agents/skills/lceda-pcb-review`

| 任务 | 命令 |
| :--- | :--- |
| 从在线桌面会话全量采集（多页+多板） | `node <SKILL>/scripts/extract-bundle.mjs --session <id> --out <bundleDir>` |
| 从离线 `.eprj3` 目录只读采集 | `node <SKILL>/scripts/extract-bundle.mjs --eprj3 <projDir> --out <bundleDir>` |
| 运行整板确定性机械审计 | `node <SKILL>/scripts/audit-bundle.mjs --bundle <bundleDir> --out <auditDir> --layers 2 --profile jlc-basic` |
| 仅原理图阶段审计（不签发整板放行） | `node <SKILL>/scripts/audit-bundle.mjs --bundle <bundleDir> --out <auditDir> --scope sch-only` |
| 目标核验式画布高亮（调用 `lceda-online-edit`） | `node ~/.agents/skills/lceda-online-edit/scripts/lceda-ctl.mjs mark --session <id> --file <auditDir>/markers/<board>.json` |

## Rationalization Table & Red Flags

| 常见偷懒借口 | 真实后果与硬性要求 |
| :--- | :--- |
| “软件 DRC 没红叉，看眼截图就行” | 默认 DRC 查不出引脚接错、LDO TAB 接错、未打开的原理图页与未同步的网表。必须走完整四阶段。 |
| “冷门芯片没 Datasheet，按常规 I2C 经验先给过” | 引脚/耐压/EPAD 猜错即烧板。无原厂手册一律保持 `UNVERIFIED` 并判定 `BLOCKED`。 |
| “多 PCB 工程只审了第一块板，写全工程通过” | 其余板卡可能存在致命 DRC 或飞线。必须逐板隔离采集与审计，若仅审单板须显式声明未纳入板卡。 |
| “PCB DRC 状态是 `checking` 或 `INCOMPLETE_RESULT`，先当没报错” | 未跑完的规则可能隐藏致命短路。仅 `passed && failedItems===0 && totalCount===0` 可放行。 |
| “把 `lceda-online-edit` 的 `snapshot` 目录直接喂给审计器” | 两者 schema 不同，混用会导致证据缺失误判；必须使用 `extract-bundle.mjs` 生成的 `lceda-review-bundle/2`。 |

**红旗警报（出现任意一条立即 STOP 修正）**：
- 存在 `BLOCKER` / `UNVERIFIED` 核心器件 / 未审查 PCB 却给出 `PASS`
- 把缺少证据描述成“已证实电路故障”，或把机械预检通过等同于“可直接投板”
- 脱离结构化网表与封装焊盘几何数据，单凭单张截图下结论
- 审板期间擅自修改原工程或关闭用户 GUI 窗口
