---
name: lceda-pcb-review
description: 嘉立创专业版审板、V3 焊盘与客户端比对、BOM/CPL 原点核查与交互式 HTML 报告。Use when reviewing JLCEDA Pro / EasyEDA Pro schematics or PCBs, checking circuit connections, pinouts, PDF datasheet tables, PCB layout, SI/PI, thermal design, DFM, SMT, BOM/CPL 位号、料号、坐标和贴片方向, or fabrication readiness, including online projects, offline .eprj3 folders, .epro2 V3 packages, .enet netlists, power budgets, analog checks and incremental review.
---

# LCEDA Pro Schematic & PCB Deep Review (`lceda-pcb-review`)

## 1. Overview & Iron Principles

面向 **嘉立创 EDA 专业版（JLCEDA Pro / EasyEDA Pro V4.1+）** 的**证据驱动四阶段深度审板 SOP**，覆盖在线桌面采集、离线 `.eprj3` / `.epro2` / `.enet` 解析、独立符号库四方核对、PDF 引脚表提取、确定性机械与 DFM 审计、SMT BOM/CPL 核对、Layout/SI/PI/Thermal/机构评估及本地交互式 HTML 报告。

**铁律（违反细则即是违反原则）**：
- **证据优先**：任何关键证据缺失、DRC 不完整、多板漏板、SMT 未核实或核心器件缺原厂手册时，一律判定为 **`BLOCKED`**，绝不签发投板放行。
- **独立输出**：每次采集与完整审板必须写入**不存在或空目录**；禁止用补充报告、自动分组或普通预览消除主报告阻塞。
- **零幻觉与隐私**：严禁凭记忆猜引脚号/耐压/TAB/阻抗；含私板工程数据的 HTML/JSON 仅供本地使用，未经用户明确要求禁止上传分享。
- **协作分工**：在线会话连接、窗口保护与画布标定 → **REQUIRED SUB-SKILL**: `lceda-online-edit`（审板全程只读，绝不关闭非 `cli` 来源窗口）。

## 2. Quick Start（优先使用统一入口 `scripts/review.mjs`）

`<SKILL>` 默认路径：`~/.agents/skills/lceda-pcb-review`

```bash
# 1. 一键运行全流程审板（按输入自动串联采集/导入 -> 机械审计 -> SMT 核对 -> 交互式 HTML 报告）
node <SKILL>/scripts/review.mjs run --session <sessionId> --out <freshDir>
node <SKILL>/scripts/review.mjs run --eprj3 <projectDir> --out <freshDir>
node <SKILL>/scripts/review.mjs run --epro2 <archive.epro2> --out <freshDir>
node <SKILL>/scripts/review.mjs run --enet <board.enet> --out <freshDir>

# 2. 追加 BOM/CPL 与工程复核参数
node <SKILL>/scripts/review.mjs run --bundle <bundleDir> --bom <BOM.csv> --cpl <CPL.csv> --smt-rules <rules.json> --spec <spec.json> --out <freshDir>

# 3. 自动生成参数脚手架（避免手敲 JSON，默认保留待核实空字段）
node <SKILL>/scripts/review.mjs init-spec --bundle <bundleDir> --out <spec.json>
node <SKILL>/scripts/review.mjs init-smt-rules --bundle <bundleDir> --out <rules.json>

# 4. 10 秒离线合成体验（无需客户端，生成完整审计与交互式 HTML 报告）
node <SKILL>/scripts/review.mjs demo --out <freshDir>
```

> 退出码语义：`run` 在出现 `BLOCKED` / `CONFLICT` / 失败时返回非零退出码（`1`）；参数错误或目录非空返回 `2`。

## 3. Mandatory Four-Stage Review SOP

必须按顺序完成全部四阶段，**禁止跳步**：

### Stage 1: 结构化数据采集、机械预检与 SMT 送厂文件核对

1. **提取审查包（`schema: lceda-review-bundle/2`）**：
   - 在线桌面客户端（通过 `DMT_Board.getAllBoardsInfo()` 建立多板与所属原理图关系，逐页/逐板激活校验并监测焦点漂移）或离线 `.eprj3` / `.epro2` V3 归档（`import-epro2.py`）。
   - 若仅有 JLCEDA `.enet` 网表，运行 `enet-review.mjs` 做原理图初审，并明确标注缺少 PCB、装配及手册证据。
2. **确定性机械审计与五态门控（`audit-bundle.mjs`）**：
   - 严格区分 **`BLOCKER`（证据缺失/验证阻塞）** 与 **`P0`（已证实电路或制造致命缺陷）**。
   - 整板要求 `schPages`、`schNetlist`、`schDrc` 与每块目标板的 `boardReady`、`pcbNetlist`、`pcbDrc`（仅 `state === "passed" && failedItems === 0 && totalCount === 0` 合格）、`ratlines`（分页完整且为 `0`）全部为 `COMPLETE`。
   - 仅原理图评审显式使用 `--scope sch-only`，禁止作为整板投产放行结论。
3. **客户端与 V3 离线交叉验证（`check-client.mjs`）**：
   - 已同时获得同版 V3 文件与桌面采集时，核对板 UUID、位号、网络、各焊盘锚点及面别；`PLACEMENT_MATCH` 不包含走线、DRC 或工厂方向核准。
4. **SMT 送厂文件核对（`audit-smt.mjs`）**：
   - 涉及代贴、BOM/CPL 检查或含贴片的投产评审时，逐板按 [references/smt.md](references/smt.md) 运行；裸板/纯手焊/仅原理图记为不适用，装配范围未知时列为未评估。
   - 可加 `--offline` 检查画布原点，保留 `SMD=No` 与 `Mid/Ref` 差异；名称含 `NC` 或未纳入 BOM 不足以证明 `DNP`，禁止从导出表反推入库。

### Stage 2: 核心 IC 原厂 Datasheet 逐脚核对与四方证据

1. **打开 `datasheet-pin-matrix-skeleton.md`**，覆盖全部核心器件（MCU/SoC、DCDC/LDO/PMIC、USB/Type-C/PD、收发器、传感器、运放/ADC/基准、晶振、MOS/功率驱动）。
2. **PDF 引脚表提取（`datasheet-pins.py`）**：按 [references/engineering.md](references/engineering.md) 配置精确型号 `mpn` 与 PDF 页码/列坐标，提取结果带 SHA-256 与页码追溯；冲突须核对型号后缀与封装。
3. **独立符号库与多页静态连通性核对（`pin-evidence.mjs`）**：
   - 独立库必须从客户端按来源 UUID 读取，**不得把项目内嵌符号或复制的 SCH 网表作为外部证据**。
   - 给 `design-review.mjs` / `review.mjs run` 传 `--evidence`；多页先核对页清单、镜像与符号单元，逐项报告手册覆盖、接线匹配、明确 `NC`、冲突与未验证项。
4. **零幻觉阻塞标准**：缺失原厂手册的核心器件，全脚必须保持 **`UNVERIFIED`** 并直接产生 **`BLOCKER`**。要点与公式查阅 [references/datasheet-pin-checklist.md](references/datasheet-pin-checklist.md)。

### Stage 3: Layout / SI / PI / Thermal / DFM 与贴片方向复核

结合每块板的 `pcb-geometry.json`（含 `componentPads`）、`stackup.json`、`rules.json`、`ratlines.json` 与高清截图做双证据交叉核验：
- **PI / Thermal / 工况与降额（`engineering.mjs`）**：核对焊盘级去耦回路与地过孔、DC-DC 换流环路、电源线宽载流前提（IPC-2152）、LDO/MOS/阻容供电/切换/复位/异常工况与降额；所有假设电压必须显式注明。
- **SI / 铺铜投影 / 阻抗与机构（`physical.mjs` / `board-checks.mjs`）**：核对回流孔距、参考平面覆盖与开槽、LED 独立串联支路、差分对多组端点（`pairs.alternates`）与同层直线最小铜边间距、机构包围盒与固定片通断。**只有确认轮廓和走线单位后才设置 `fillScale`；读取 `impedance.json` 后须用官方工具核对实际叠层，禁用示例结果替代本板求解；几何测量不等同于阻抗、时延、EM 或 3D 干涉放行。**
- **嘉立创 DFM 三层分级**：区分超公开制造能力（`P0`）、超经济/免费档需特殊选项或加价（`P1`）、低于推荐裕量（`P2`）；8 层及以上或未知叠层标为 `UNVERIFIED`。详见 [references/layout-si-pi-dfm-jlc.md](references/layout-si-pi-dfm-jlc.md)。
- **贴片方向复核与工程确认（`review-placement.mjs`）**：按 [references/placement.md](references/placement.md) 分开报告普通预览与工程确认；仅凭实际人工确认填写 `confirmed`、`reviewer`、`reviewedRevision`，禁止代签或用预览自动污染旋转库。

### Stage 4: 分级报告、交互式复核与画布标定

1. **生成本地交互式 HTML 报告（`design-review.mjs` / `review-html.mjs`）**：产出 `index.html`、`review.json`、`impedance.json`；改版时传 `--previous` 并重新检查全板。
2. **输出三态投板结论**（按 [references/report-template.md](references/report-template.md)）：
   - **`BLOCKED`**：存在任意 `BLOCKER`（证据/DRC 不完整、多 PCB 漏板、核心 IC 缺手册、代贴含 SMT 缺失/冲突/未核实/方向未复核）或任意已证实 `P0`。
   - **`CONDITIONAL`**：零 `BLOCKER`、零 `P0` 且核心 IC 100% 核对完成，存在需人工权衡确认的 `P1`/`P2`。
   - **`PASS`**：零 `BLOCKER`、零 `P0`、零未闭环 `P1`，全工程所有页与所有目标板均通过完整审查。
3. **可选画布标定（只标不改）**：调用 `lceda-online-edit` 的 `mark` 绘制 `markers/<board-key>.json`（仅附 `projectUuid` / `documentUuid`，实时解析最新 `tabId`）。

## 4. Complete Command Matrix

| 分类 | 脚本 | 用途 |
| :--- | :--- | :--- |
| **统一入口** | `scripts/review.mjs` | `run` 全流程编排、`init-spec` / `init-smt-rules` 脚手架、`demo` 合成演示 |
| **采集与导入** | `scripts/extract-bundle.mjs` | 在线（`--session`）或离线 `.eprj3`（`--eprj3`）生成 `lceda-review-bundle/2` |
| **采集与导入** | `scripts/import-epro2.py` | 离线导入未加密 `.epro2` V3 归档并转成审查包（Python 3.9+） |
| **采集与导入** | `scripts/enet-review.mjs` | 仅有 JLCEDA `.enet` 网表时的原理图初审 |
| **机械与工程审计** | `scripts/audit-bundle.mjs` | Stage 1 确定性机械预检、五态门控、嘉立创三档 DFM、输出 `markers/` |
| **机械与工程审计** | `scripts/check-client.mjs` | 同版 V3 离线文件与桌面采集焊盘/角度/面别交叉复核 |
| **机械与工程审计** | `scripts/pin-evidence.mjs` | 从客户端按 UUID 提取独立符号库并重算多页静态网表（`--evidence`） |
| **机械与工程审计** | `scripts/datasheet-pins.py` | 从原厂 PDF 按页码/列范围提取带 SHA-256 追溯的引脚表 |
| **机械与工程审计** | `scripts/engineering.mjs` | 三方网表比对、电源路径与热预算、模拟估算、替代件初筛、改版差异 |
| **机械与工程审计** | `scripts/board-checks.mjs` | 被调用模块：差分分支路径、同层直线铜边最小间距、LED 支路检查 |
| **机械与工程审计** | `scripts/physical.mjs` | 被调用模块：实心铺铜采样投影、叠层与阻抗求解输入导出 |
| **报告与可视化** | `scripts/design-review.mjs` | 汇总工程复核、物理检查、手册差异与机械结果并生成报告包 |
| **报告与可视化** | `scripts/review-html.mjs` | 被调用模块：渲染单文件本地交互式 HTML 板图与勾选导出界面 |
| **SMT 与方向** | `scripts/audit-smt.mjs` | 按板核对 UTF-8/UTF-16LE BOM 与 CPL 的位号、数量、料号、面别、坐标与角度 |
| **SMT 与方向** | `scripts/review-placement.mjs` | 图像标记比对、预览与工程确认分级、带人工凭据导出旋转库 |

## 5. Deep References Index

- 工程复核、多页/PDF/阻抗/交互式报告速查：[references/engineering.md](references/engineering.md) · [English](references/engineering.en.md)
- SMT 送厂文件核对：[references/smt.md](references/smt.md)
- 官方零度依据与人工确认凭据规则：[references/placement.md](references/placement.md)
- 核心器件 Datasheet 逐脚清单与计算公式：[references/datasheet-pin-checklist.md](references/datasheet-pin-checklist.md)
- Layout / SI / PI / Thermal / 嘉立创 DFM 基线：[references/layout-si-pi-dfm-jlc.md](references/layout-si-pi-dfm-jlc.md)
- 报告模板：[references/report-template.md](references/report-template.md) · 合成参数示例：[references/review.example.json](references/review.example.json)

## 6. Rationalization Table & Red Flags

| 常见偷懒借口 | 真实后果与硬性要求 |
| :--- | :--- |
| “软件 DRC 没红叉，看眼截图就行” | 默认 DRC 查不出引脚接错、TAB 接错、未打开图页与网表脱节。必须走完整四阶段。 |
| “冷门芯片没 Datasheet，按常规经验先给过” | 引脚/耐压/EPAD 猜错即烧板。无原厂手册一律保持 `UNVERIFIED` 并判定 `BLOCKED`。 |
| “多 PCB 工程只审了第一块板，写全工程通过” | 其余板卡可能存在致命 DRC 或飞线。必须逐板隔离采集与审计。 |
| “普通 SMT 预览看着没问题，顺手把偏移写入旋转库” | 预览不等同工厂工程确认。必须具备同版清单、原始审计与人工确认凭据。 |
| “用补充报告或示例阻抗参数覆盖主报告阻塞” | 缺失数据必须显式保持 `BLOCKED` / `UNVERIFIED`，不得伪造官方求解结果。 |

**红旗警报（出现任意一条立即 STOP 修正）**：
- 存在 `BLOCKER` / `UNVERIFIED` 核心器件 / 未审查 PCB 却给出 `PASS`
- 把缺少证据描述成“已证实电路故障”，或把几何估算等同于阻抗/时延/3D 干涉放行
- 把项目内嵌符号当作外部独立库证据，或代签人工确认凭据
- 审板期间擅自修改原工程、关闭用户 GUI 窗口，或未经允许上传私板 HTML/JSON 报告
