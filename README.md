<div align="center">

# lceda-pro-skills

[English](README.en.md) · [工程速查](lceda-pcb-review/references/engineering.md) · [更新日志](CHANGELOG.md)

**嘉立创 EDA 专业版（JLCEDA Pro / EasyEDA Pro V4.1+）生产级 AI Agent Skills**

*Unified 4-stage schematic/PCB/SMT/PDF review CLI, interactive HTML reports & safe transactional desktop editing for Antigravity, Codex & Claude Code*

[![CI](https://github.com/Yvainekuozyx-la/lceda-pro-skills/actions/workflows/test.yml/badge.svg)](https://github.com/Yvainekuozyx-la/lceda-pro-skills/actions/workflows/test.yml)
[![JLCEDA Pro](https://img.shields.io/badge/JLCEDA_Pro-%3E%3D_4.1.94_(Full_4.1.118%2B)-2563EB)](#环境要求与安装)
[![Tests](https://img.shields.io/badge/Tests-97%2F97_Passing-16A34A)](#运行测试)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D_18-339933?logo=node.js&logoColor=white)](#环境要求与安装)
[![Python](https://img.shields.io/badge/Python-%3E%3D_3.9-3776AB?logo=python&logoColor=white)](#环境要求与安装)
[![License: MIT](https://img.shields.io/badge/License-MIT-F59E0B)](LICENSE)

![Interactive PCB Review Report (Synthetic Demo)](docs/images/demo-report.png)

</div>

---

## 10 秒零安装体验（无需打开嘉立创客户端）

仓库内置了 100% 合成脱敏的 `DemoPowerMcu` 演示板卡（含故意埋入的 `4 mil` 超限过孔、`8 mil` 经济档过孔与偏远去耦电容），一行命令即可生成完整机械审计报告、画布标定文件和**可交互式 HTML 复核板图**：

```bash
git clone https://github.com/Yvainekuozyx-la/lceda-pro-skills.git
cd lceda-pro-skills
npm run demo
```

生成产物位于 `demo-output/result/`：
- `report/01-DemoBoard/index.html`（直接用浏览器打开即可点击定位焊盘/走线、筛选状态、勾选复核进度并导出 JSON）
- `audit/mechanical-audit.md`（Stage 1 确定性审计摘要）
- `audit/markers/01-DemoBoard.json`（按目标 UUID 绑定的画布标定文件）
- `summary.json`（整板汇总结果，存在 `P0` / `BLOCKER` 时严格保持 `BLOCKED`）

---

## 解决什么痛点？

| 常见 AI 裸操作风险 | 本套 Skill 的工程护栏 |
| :--- | :--- |
| 随手调用 `session close` 直接销毁用户 GUI 窗口、丢失未保存稿件 | 严格白名单，仅允许关闭 `origin === "cli"` 会话，绝不触碰用户手动打开的窗口 |
| Windows PowerShell 5.1 直接捕获 `lceda-pro` 输出为空 | 底层用 Node `spawnSync` 捕获 stdout，彻底规避重定向空输出 |
| 改图出错半途中断，画布残留脏走线/脏过孔 | `--tx-pcb` 包裹 PCB 命令组事务，脚本抛错或未返回 `{ok:true, verified:true}` 均自动回滚 |
| 缺飞线 / 未跑完 DRC / 缺手册 / 缺 SMT 校准时仍误判“可以投板” | 五态证据交叉防伪门控：实查文件、UUID、`pcbCount`、DRC 自洽性与飞线分页完整性 |
| 靠经验猜芯片引脚或拿内嵌符号当外部证据，导致烧板 | 四方核对（原厂 PDF 引脚表 + 独立客户端符号库 + 多页静态复算 + SCH/PCB 网表），缺依据一律 `UNVERIFIED` / `BLOCKER` |
| 十几个脚本入口分散、手工配 JSON 门槛高 | `review.mjs` 统一编排总入口 + `init-spec` / `init-smt-rules` 脚手架自动生成 |

---

## 核心能力全景

### 1. `lceda-pcb-review`（四阶段深度审板 SOP）
- **统一总入口（`scripts/review.mjs`）**：一条命令串联 `采集/导入 → 机械审计 → SMT 核对 → 交互式 HTML 报告`，支持在线桌面会话（`--session`）、离线工程目录（`--eprj3`）、V3 归档（`--epro2`）、仅原理图网表（`--enet`）及已有审查包（`--bundle`）。
- **零手敲脚手架**：`init-spec` 自动从审查包生成带核心 IC 与引脚骨架的 `spec.json`；`init-smt-rules` 生成 `rules.json` 骨架（默认留空 `exclude` 和 `calibration.source`，绝不自动放行）。
- **双源采集与客户端交叉校验**：
  - 在线模式通过 `DMT_Board.getAllBoardsInfo()` 建立多板与所属原理图映射，逐页/逐板隔离采集并追踪逐器件封装焊盘失败数；
  - 离线模式解析 `.eprj3` / `.esch2` / `.epcb2` / `.epro2` V3 增量日志（严格区分 `||""` / `|||` 与截断行 `||`），支持封装内焊盘与底层镜像变换，`check-client.mjs` 交叉对照离线包与桌面采集。
- **独立符号库与 PDF 引脚证据**：`pin-evidence.mjs` 按来源 UUID 从客户端读取独立符号库并重算多页跨页静态连通性（支持镜像、直角旋转、多单元符号合并）；`datasheet-pins.py` 按指定 PDF 页码与列范围提取带 SHA-256 追溯的引脚表。
- **物理与工程复核**：`engineering.mjs` / `physical.mjs` / `board-checks.mjs` 覆盖三方网表差异、电源路径与 LDO 热预算、MOS 工况与体二极管风险、参数降额、LED 独立串联支路、差分对多组端点分支与同层直线最小铜边间距、换流环路与回流过孔距、实心铺铜投影、叠层与阻抗输入导出（官方阻抗求解仍需在厂方工具中单独确认）。
- **嘉立创 DFM 三档基线**：内置 2 / 4 / 6 层公开能力 / 经济档 / 推荐裕量三档阈值（`0.15/0.25 mm` 过孔归为经济档 `P1` 而非无法制造的 `P0`），8 层及以上与未知叠层诚实标为 `UNVERIFIED`。
- **SMT BOM/CPL 核对与方向确认**：`audit-smt.mjs` 兼容 UTF-8 / 带 BOM UTF-16LE、逗号/分号/制表符分列、合并位号与升序范围（如 `R1-R5`）；`review-placement.mjs` 分开管理普通预览与工程确认，只有同版人工确认凭据与完整清单齐全才允许导出下一版旋转库。
- **本地交互式 HTML 报告**：`design-review.mjs` + `review-html.mjs` 生成单文件 SVG 板图、筛选定位、勾选进度导出与 `--previous` 改版差异比对（含私板工程数据的报告仅供本地使用）。

### 2. `lceda-online-edit`（在线读图、批注与安全改图）
- **保护用户 GUI 窗口**：`close` 严格白名单，仅允许关闭 `origin === "cli"` 会话并防止重复 `sessionId` 歧义。
- **改前快照与焦点防漂移**：落盘 `lceda-online-snapshot/1` 基线并输出 `baselineComplete`；关键异步步骤前后持续检测 `__assertStillActive()` 并回报 `focusRestore`。
- **PCB 原子事务与一致性屏障**：`--tx-pcb` 脚本须回读断言后返回 `{ ok: true, verified: true }`，抛错或缺失标志均自动回滚；支持 SCH `waitForAllDocsConsistent()`。
- **应用层静态护栏 & 画布标定**：公开 `invokeCode()` 无绕过参数，拦截下单 API、动态属性/Unicode 转义/解构/反射绕过与未授权破坏性 API；`mark`/`unmark` 按 `documentUuid` 实时解析最新 `tabId`。

---

## 环境要求与安装

- **Node.js**：`>= 18`（零外部 npm 依赖，使用内置 `node:test`）
- **Python**：`>= 3.9`（`.epro2` 离线导入；使用 `datasheet-pins.py` 提取 PDF 时需安装 `pymupdf`）
- **嘉立创 EDA 专业版桌面客户端**（仅在线采集/事务编辑需要）：基础 API `>= 4.1.94`，完整能力 `>= 4.1.118`

### 安装到 Agent（一键同步）

```bash
git clone https://github.com/Yvainekuozyx-la/lceda-pro-skills.git
cd lceda-pro-skills
# 默认同步至 ~/.agents/skills/（Antigravity / Codex 通用）
npm run sync
# 如使用 Claude Code 等自定义目录：
node scripts/sync-skills.mjs --target ~/.claude/skills
```

> **Antigravity 提示**：更新 Skill 后可在空白新对话中输入 `/lceda` 确认已加载新版简介（已打开的旧对话不会热重载）。

### 自然语言触发示例
- *“检查我当前打开的嘉立创 EDA 工程，列出全部板卡和原理图页，不要改图、不要关窗口。”*
- *“用 `review.mjs` 对这个 `.eprj3` / `.epro2` 工程做四阶段深度审板，并生成交互式 HTML 报告。”*
- *“帮我比对这批准备发嘉立创贴片的 BOM 和 CPL 坐标文件，先生成待确认的 rules 脚手架。”*
- *“改图前先做快照，再把要改的走线放进 `--tx-pcb` 事务执行并回读验证。”*

---

## 常用命令速查

```bash
# 统一审板入口
node lceda-pcb-review/scripts/review.mjs run --session <sessionId> --out <freshDir>
node lceda-pcb-review/scripts/review.mjs run --eprj3 <projectDir> --out <freshDir>
node lceda-pcb-review/scripts/review.mjs run --epro2 <archive.epro2> --out <freshDir>
node lceda-pcb-review/scripts/review.mjs run --enet <board.enet> --out <freshDir>

# 自动生成配置脚手架
node lceda-pcb-review/scripts/review.mjs init-spec --bundle <bundleDir> --out spec.json
node lceda-pcb-review/scripts/review.mjs init-smt-rules --bundle <bundleDir> --out rules.json

# 10 秒合成演示
npm run demo

# 在线桌面体检、会话列表与画布标定
node lceda-online-edit/scripts/lceda-ctl.mjs doctor
node lceda-online-edit/scripts/lceda-ctl.mjs sessions
node lceda-online-edit/scripts/lceda-ctl.mjs mark --session <id> --file <audit>/markers/<board>.json
node lceda-online-edit/scripts/lceda-ctl.mjs unmark --session <id>
```

进阶用法（`check-client.mjs`、`pin-evidence.mjs`、`datasheet-pins.py`、`review-placement.mjs` 等）详见 [lceda-pcb-review/references/engineering.md](lceda-pcb-review/references/engineering.md)。

---

## 目录结构

```text
lceda-pro-skills/
├── .github/workflows/test.yml       # Windows + Ubuntu 自动 CI
├── docs/images/demo-report.png      # 合成演示交互式 HTML 报告预览图
├── package.json                     # npm test / demo / sync 快捷脚本
├── scripts/sync-skills.mjs          # 跨平台一键同步至 ~/.agents/skills/
├── lceda-online-edit/
│   ├── SKILL.md
│   ├── references/cli-and-api-cheatsheet.md
│   ├── scripts/lceda-ctl.mjs
│   └── test/lceda-ctl.test.mjs
└── lceda-pcb-review/
    ├── SKILL.md
    ├── references/
    │   ├── datasheet-pin-checklist.md
    │   ├── engineering.md / engineering.en.md
    │   ├── layout-si-pi-dfm-jlc.md
    │   ├── placement.md / smt.md
    │   ├── report-template.md
    │   └── review.example.json
    ├── scripts/
    │   ├── review.mjs               # 统一编排总入口 (run / init-spec / init-smt-rules / demo)
    │   ├── extract-bundle.mjs / import-epro2.py / enet-review.mjs
    │   ├── audit-bundle.mjs / check-client.mjs / pin-evidence.mjs / datasheet-pins.py
    │   ├── engineering.mjs / board-checks.mjs / physical.mjs
    │   ├── design-review.mjs / review-html.mjs
    │   └── audit-smt.mjs / review-placement.mjs
    └── test/
        ├── review-cli.test.mjs
        ├── review-pipeline.test.mjs
        ├── smt.test.mjs
        ├── engineering.test.mjs
        ├── design-review.test.mjs
        └── import_epro2_test.py
```

---

## 运行测试

```bash
npm test
```

等价于串行执行 `npm run test:node`（6 个 Node.js 测试套件）与 `npm run test:py`（Python 单元测试）。

---

## 验证状态矩阵

| 验证维度 | 状态 | 说明 |
| :--- | :---: | :--- |
| 单元测试与对抗回归（Node 93 + Python 4） | **✅ 已实测通过（97/97）** | 覆盖统一入口 `review.mjs`、脚手架与合成 Demo、SMT 编码/位号/角度/预览门控、独立符号与多页复算、铺铜与阻抗导出、静态护栏绕过、五态证据防伪、V3 `\|\|\|` 与截断行区分、路径穿越阻断 |
| 桌面客户端基础链路 & 事务回滚（`JLCEDA Pro 4.1.128`） | **✅ 已实测通过** | `HALF_OFFLINE` 会话验证 `doc`/`doctor`/`sessions`/`inspect`/`snapshot`/`mark`/`unmark`/`close --destroy`，以及 `--tx-pcb` 提交、抛错回滚与 `return false` 回滚 |
| 真实多板 V3 焊盘与带封装审板回放 | **✅ 已实测通过** | 3 块实板设计共 379 个焊盘与桌面采集最大单轴差 `0.05 mil`；8 页 `ESP32-S3` 归档与多器件板卡验证跨页重构、独立符号库四方核对、PDF 引脚表提取与交互式 HTML 报告 |
| SMT 负样本与官方预览回放 | **✅ 已实测通过** | 实测 `BOM/CPL` 制表符与 UTF-16LE 格式、9 类注入故障及官方预览 `90°` 旋转/`3.04 mm` 偏移拦截；确认成功入库路径当前仅用模拟凭据覆盖 |
| 真实 `ONLINE` 云端模式工程联调 | **⏳ 待进一步验证** | 当前真机实测均在 `HALF_OFFLINE` 模式下完成，待真实 `ONLINE` 云端工程复测 |
| 真实人工确认 SMT 订单正样本 & 官方网页阻抗求解 | **⏳ 待进一步验证** | 暂未接入脱敏的真实人工确认订单正样本；嘉立创网页阻抗计算器当前无法稳定自动化求解，阻抗结果须在厂方工具中人工核实 |

---

## License

[MIT](LICENSE)
