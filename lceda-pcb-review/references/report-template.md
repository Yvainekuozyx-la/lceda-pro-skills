# 硬件深度审板报告模板

> Stage 4 强制输出结构。严禁省略必填槽位；明确区分 **验证阻塞（`BLOCKER`）** 与 **已证实缺陷（`P0`/`P1`/`P2`）**，所有结论必须带证据锚点与置信度。

```markdown
# 嘉立创 EDA 原理图与 PCB 深度审板报告

## 1. 审计元数据与执行摘要

- **工程名称 / UUID**：`<Project Name>` / `<projectUuid>`
- **数据来源与运行模式**：`online-cli (ONLINE / HALF_OFFLINE / OFFLINE)` / `eprj3-offline`
- **客户端与工具版本**：JLCEDA Pro `<editorVersion>` | 审查包 Schema `lceda-review-bundle/2` | `runId: <runId>`
- **时间戳**：采集 `<extractedAt>` | 审计 `<auditedAt>`
- **审查范围**：`full`（整板投产评估）/ `sch-only`（仅原理图阶段，不作整板放行）
- **工艺规则基线**：`<profileName>`（`<copperLayers>` 层，来源与适用条件：`<板厚/铜厚/核验日期>`）
- **覆盖文档清单**：
  - 原理图 UUID / 页数：`<loaded>/<total>` 页（`<未加载页清单或无>`）
  - 纳入审计的 PCB 清单：`<Board Name (pcbUuid)>`（`<未纳入板卡清单或无>`）
- **各项证据完整性矩阵**：

| 证据项 | 状态（`COMPLETE`/`PARTIAL`/`FAILED`/`NOT_RUN`/`NOT_APPLICABLE`） | 实测摘要 / 失败原因 |
| :--- | :--- | :--- |
| 原理图全页加载 | | |
| 原理图网表 | | |
| 原理图 DRC | | |
| PCB 网表（按板列出） | | |
| PCB 详细 DRC（按板列出） | | |
| PCB 飞线（按板列出） | | |
| 封装级焊盘与几何 | | |
| 核心 IC 原厂 Datasheet | | |
| SMT 送厂文件（按板和装配版本） | | BOM/CPL 来源、记录数、排除项、报告路径 |
| 贴片方向复核 | | 已核实数/应核实数、预览证据、未确认位号 |

- **风险汇总**：`BLOCKER 阻塞`: `<nb>` | `P0 已证实致命`: `<n0>` | `P1 高危隐患`: `<n1>` | `P2 优化建议`: `<n2>` | `INFO 待确认`: `<n3>`
- **最终投板结论**：**`BLOCKED（暂缓投板）`** / **`CONDITIONAL（有条件放行）`** / **`PASS（建议放行）`**
- **放行解锁条件**（非 `PASS` 时必填）：
  1. `<具体阻塞或 P0 项关闭标准>`

---

## 2. 问题清单（严格区分验证阻塞与已证实缺陷）

> 每条问题必须包含：**ID / 等级 / 类别 / 目标板卡 / 置信度（`HIGH`/`MEDIUM`/`LOW`）/ 证据锚点 / 机理与依据 / 改法 / 验证方式**。

### BLOCKER — 验证阻塞（证据缺失、数据/DRC 不完整、核心 IC 缺原厂 Datasheet）

#### [BLK-01] <阻塞项描述>
- **类别 / 范围**：`COMPLETENESS` / `PCB_DRC` / `DATASHEET_MISSING` | 目标：`<Whole Project / Board Name (uuid)>`
- **置信度**：`HIGH`
- **证据锚点**：`<meta.json / pcb-drc.json / 具体字段>`
- **阻断原因**：<为什么该缺失导致无法签发投板结论（注意：不把缺失证据冒充已证实电路故障）>
- **解锁动作**：<补齐数据、重跑 DRC 或提供原厂手册的具体步骤>

### P0 — 已证实致命缺陷（确认会导致电路不工作、烧毁、同步错位或超选定工艺制造极限）

#### [P0-01] <已证实问题描述>
- **类别 / 目标板**：`<category>` | `<Board Name (uuid)>`
- **置信度**：`HIGH`
- **证据锚点**：位号 `<Ref>` / 引脚 `<Pin#>` / 网络 `<Net>` / 坐标 `(x, y) mil` / 来源 `<file>`
- **机理与定量依据**：<原厂 Datasheet 版本+页码/表格号，或量化公式计算，或 DRC 实测条目>
- **修改方案**：<精确到器件、网络、阻容值或坐标/规则的改法>
- **验证方式**：<修改后如何复测闭环，并记录与原证据的整改对照>

### P1 — 高危隐患（功能不稳定、SI/PI/热风险、超经济工艺需选配/加价、单端疑似拼写待确认）
...

### P2 — 工程优化建议（低于内部推荐裕量、命名与可维护性、丝印与布局优化）
...

### INFO — 提示与待人工确认项
...

---

### SMT 专项（不适用时注明原因）

| 板/版本/位号 | BOM/CPL 记录号 | 料号与装配状态 | 面别、位置残差 mm、角度残差 ° | 零度依据与预览 | 状态与处理 |
| --- | --- | --- | --- | --- | --- |
| | | | | | |

附逐位号 checklist。逐项写明截图视角、手册页、预览方向、校准来源、观察和人工确认状态。

补充板版本、预览类型、原厂包装页与送料方向、中心偏差 px、标记象限、人工确认及入库结果。

## 3. 核心 IC 原厂 Datasheet 逐脚核对矩阵（Stage 2）

### 器件：`<Ref>` — `<Device / MPN>`（LCSC: `<Cxxxxx>`，封装: `<Footprint>`）
- **原厂 Datasheet 来源**：`<手册文件名、版本号/Rev、页码与引脚表编号；若缺失明确写“缺失原厂 Datasheet — 全脚保持 UNVERIFIED”>`

| Pin# | Pin Name (Datasheet) | Pin Name (SCH) | Connected Net | Spec Requirement | 实测连接判断 | Status |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | ... | ... | ... | ... | ... | `PASS` / `FAIL` / `RISK` / `UNVERIFIED` |

---

## 4. Layout / SI / PI / Thermal / 嘉立创 DFM 检查汇总（Stage 3，按板列示）

### 板卡：`<Board Name>`（UUID: `<pcbUuid>`）

| 审查域 | 实测关键指标（`pcb-geometry`/`stackup`/`rules` + 截图） | 状态 | 关联问题 ID |
| :--- | :--- | :--- | :--- |
| 叠层与铜层结构 | | | |
| PI 电源与封装焊盘去耦 | | | |
| SI 高速、差分与回流 | | | |
| 嘉立创 DFM（制造/经济/推荐三层） | | | |
| SMT 与机械结构 DFA | | | |

---

## 5. 未覆盖范围声明与整改交接

- **未覆盖规则 / 未覆盖图元声明**：明确列出本次未检查的项目（如未跑仿真、未检 3D 外壳装配、离线未运行客户端 DRC、封装内非 Pad 铜皮 FILL 未包含在焊盘列表等）。
- **已验证项与未验证项对照**：严格区分实测结果与未核实项。
- **目标核验式画布标定文件**：`<auditDir>/markers/<board-key>.json`（附带 `projectUuid` / `documentUuid` / `runId`，防画错画布）及 `<auditDir>/markers/<board-key>-detail.json`（问题 ID 映射）。
- **整改回归对照**：整改完成后重新执行 `extract-bundle.mjs` 与 `audit-bundle.mjs`，对照本报告 `runId` 逐条销项。
```
